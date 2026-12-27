// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeadlockSceneTouch } from "../lib/bridge";
import { TestMods } from "./mods-test-helpers";

const SKIN: DeadlockSceneTouch[] = [{ kind: "model", hero: "hero_haze", files: 3 }];
const HAZE_SKIN = "dl-gb-900003-9000031";

let test: TestMods;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.clear();
});
afterEach(async () => {
  await test.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const off = (id: string) => (host: TestMods["host"]) =>
  host.mods.change({ switches: [{ id, enabled: false }] }, id);
const install =
  (hero?: string) =>
  ({ mods }: TestMods["host"]) =>
    mods.install({ id: 900_003, section: "mod", name: "Haze skin" }, [9_000_031], hero);

describe("the profile's mods", () => {
  it("shows a change at once, saves it in one call and takes it back in one", async () => {
    test = await TestMods.open();
    const save = vi.spyOn(test.api, "setDeadlockMods");
    const switches = [{ id: "dl-mod-3", enabled: true }];
    const order = ["dl-mod-2", "dl-mod-1", "dl-mod-3"];
    await test.run(({ mods }) => mods.change({ switches, order }, "Both"));
    expect(save.mock.calls).toEqual([[{ switches, order }, test.detail.id]]);
    expect(test.on).toEqual(order);
    expect(test.undo.label).toBe("Both");
    await test.takeBack();
    expect(save).toHaveBeenCalledTimes(2);
    expect(test.order).toEqual(["dl-mod-1", "dl-mod-2", "dl-mod-3"]);
    expect(test.on).toEqual(["dl-mod-1", "dl-mod-2"]);
  });

  it("puts everything back when it can't be saved", async () => {
    test = await TestMods.open();
    vi.spyOn(test.api, "setDeadlockMods").mockRejectedValue(new Error("no"));
    await test.run(off("dl-mod-1"));
    expect(test.host.mods.list[0].enabled).toBe(true);
    expect(test.undo.label).toBeNull();
  });

  it("switches a mod on again after another one was installed", async () => {
    test = await TestMods.open();
    await test.run(off("dl-mod-1"));
    await test.run(install(), 600);
    await test.takeBack();
    expect(test.order).not.toContain(HAZE_SKIN);
    await test.takeBack();
    expect(test.on).toEqual(["dl-mod-1", "dl-mod-2"]);
  });

  it("keeps a mod installed since in its place when an older change goes back", async () => {
    test = await TestMods.open();
    await test.run(off("dl-mod-1"));
    await test.api.installDeadlockGameBananaMod(900_003, 9_000_031, "mod", test.detail.id);
    await test.run(({ write }) => write(async () => {}));
    await test.takeBack();
    expect(test.on).toEqual(["dl-mod-1", "dl-mod-2", HAZE_SKIN]);
    expect(test.gone).toEqual([]);
  });

  it("asks before it removes a mod, and forgets the steps that were only about it", async () => {
    test = await TestMods.open();
    const remove = vi.spyOn(test.api, "removeDeadlockMod");
    await test.run(off("dl-mod-1"));
    await test.run(({ mods }) => mods.remove(mods.list[0]));
    expect(remove).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="scene-remove-confirm"]')?.textContent).toContain(
      "HUD++",
    );
    await test.press("Remove mod");
    expect(remove).toHaveBeenCalledWith("dl-mod-1", test.detail.id);
    expect(test.order).toEqual(["dl-mod-2", "dl-mod-3"]);
    expect(test.undo.label).toBeNull();
  });

  it("says so when the mod of a step was taken away by something else", async () => {
    test = await TestMods.open();
    await test.run(off("dl-mod-1"));
    await test.run(({ write, api }) =>
      write(() => api.removeDeadlockMod("dl-mod-1", test.detail.id) as never),
    );
    await test.takeBack();
    expect(test.gone).toEqual(["dl-mod-1: It was removed since."]);
  });

  it("installs a skin in the place of the hero's old one, as one step", async () => {
    test = await TestMods.open(undefined, { "dl-mod-1": SKIN, [HAZE_SKIN]: SKIN });
    await test.run(install("hero_haze"), 600);
    expect(test.on).toEqual(["dl-mod-2", HAZE_SKIN]);
    expect(test.undo.label).toBe("Haze skin");
    await test.takeBack();
    expect(test.order).toEqual(["dl-mod-1", "dl-mod-2", "dl-mod-3"]);
    expect(test.on).toEqual(["dl-mod-1", "dl-mod-2"]);
  });

  describe("beside mods the player put into Deadlock's folder", () => {
    /** The next write finds a mod in the game's folder first, and the profile takes it in. */
    async function openWithFound(): Promise<() => string> {
      test = await TestMods.open();
      const { api } = test;

      const importFile = api.importDeadlockModDialog.bind(api);
      const add = () => importFile(test.detail.id);
      const get = api.installDeadlockGameBananaMod.bind(api);
      const read = api.getDeadlockProfileDetail.bind(api);
      let found = "";
      const find = async () => {
        if (found) return;
        const had = new Set(test.order);
        await add();
        found = (await read())?.mods.find(({ id }) => !had.has(id))?.id ?? "";
      };
      vi.spyOn(api, "importDeadlockModDialog").mockImplementation(async () => {
        await find();
        return add();
      });
      vi.spyOn(api, "installDeadlockGameBananaMod").mockImplementation(async (...args) => {
        await find();
        return get(...args);
      });
      vi.spyOn(api, "getDeadlockProfileDetail").mockImplementation(async (...args) => {
        const detail = await read(...args);
        return (
          detail && {
            ...detail,
            mods: detail.mods.map((mod) =>
              mod.id === found ? { ...mod, source: { kind: "external" as const } } : mod,
            ),
          }
        );
      });
      return () => found;
    }

    it("takes back only the skin it installed", async () => {
      const found = await openWithFound();
      await test.run(install(), 600);
      expect(test.order).toEqual(expect.arrayContaining([found(), HAZE_SKIN]));
      expect(test.undo.label).toBe("Haze skin");
      await test.takeBack();
      expect(test.order).toContain(found());
      expect(test.order).not.toContain(HAZE_SKIN);
    });

    it("takes back only the file it imported", async () => {
      const found = await openWithFound();
      await test.run(({ mods }) => mods.importFile(), 100);
      expect(test.order).toHaveLength(5);
      expect(test.undo.label).not.toBe("2 mods");
      await test.takeBack();
      expect(test.order).toHaveLength(4);
      expect(test.order).toContain(found());
    });
  });

  it("leaves a mod alone that another install brought meanwhile", async () => {
    test = await TestMods.open();
    const get = test.api.installDeadlockGameBananaMod.bind(test.api);
    vi.spyOn(test.api, "installDeadlockGameBananaMod").mockImplementation(async (...args) => {
      await test.api.importDeadlockModDialog(test.detail.id);
      return get(...args);
    });
    await test.run(install(), 600);
    expect(test.order).toHaveLength(5);
    await test.takeBack();
    expect(test.order).toHaveLength(4);
    expect(test.order).not.toContain(HAZE_SKIN);
  });

  it("claims nothing in a profile that was switched to meanwhile", async () => {
    test = await TestMods.open();
    const read = test.api.getDeadlockProfileDetail.bind(test.api);
    const get = test.api.installDeadlockGameBananaMod.bind(test.api);
    vi.spyOn(test.api, "installDeadlockGameBananaMod").mockImplementation(async (...args) => {
      vi.spyOn(test.api, "getDeadlockProfileDetail").mockImplementation(async (...of) => {
        const detail = await read(...of);
        return detail && { ...detail, id: "another" };
      });
      return get(...args);
    });
    await test.run(install(), 600);
    expect(test.order).toContain(HAZE_SKIN);
    expect(test.undo.label).toBeFalsy();
  });

  it("removes a mod only from the profile it was asked in", async () => {
    test = await TestMods.open();
    const read = test.api.getDeadlockProfileDetail.bind(test.api);
    const remove = vi.spyOn(test.api, "removeDeadlockMod");
    const asked = test.detail.id;
    await test.run(({ mods }) => mods.remove(mods.list[0]));
    vi.spyOn(test.api, "getDeadlockProfileDetail").mockImplementation(async (...of) => {
      const detail = await read(...of);
      return detail && { ...detail, id: "another" };
    });
    await test.run(({ write }) => write(async () => ({}) as never));
    expect(test.detail.id).toBe("another");
    await test.press("Remove mod");
    expect(remove).toHaveBeenCalledWith("dl-mod-1", asked);
  });
});
