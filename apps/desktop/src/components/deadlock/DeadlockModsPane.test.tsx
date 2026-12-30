// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { modView, TestMods } from "../../deadlock-scene/mods-test-helpers";
import type { DeadlockPanelHost } from "../../deadlock-scene/panel/host";
import type {
  DeadlockGameinfo,
  DeadlockInstall,
  DeadlockLibrary,
  DeadlockProfileDetail,
  DeadlockSceneTouch,
} from "../../lib/bridge";
import { settleChecks } from "../../lib/checks";
import type { DeadlockModsTask } from "../../lib/deadlock-ui";
import { DeadlockModsPane } from "./DeadlockModsPane";

const TOUCHES: Record<string, DeadlockSceneTouch[]> = {
  "dl-mod-1": [{ kind: "hud", files: 24 }],
  "dl-mod-2": [{ kind: "hud", files: 14 }],
  "dl-mod-3": [{ kind: "sound", hero: "hero_haze", files: 18 }],
};
const INSTALL = {
  path: "/games/Deadlock",
  clientVersion: "6895",
} as unknown as DeadlockInstall;

let test: TestMods;
const spies = {
  onTaskChange: vi.fn<(task: DeadlockModsTask) => void>(),
  onHero: vi.fn(),
  onResetGameinfo: vi.fn(async () => {}),
  onOpenGameinfo: vi.fn(),
  onChangeInstall: vi.fn(),
  onSetupImported: vi.fn(),
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.clear();
});
afterEach(async () => {
  await test.close();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const open = async (
  change: (detail: DeadlockProfileDetail) => DeadlockProfileDetail = (detail) => detail,
  task: DeadlockModsTask = "installed",
) => {
  const Shown = ({ host }: { host: DeadlockPanelHost }) => {
    const detail = change(host.detail);
    return (
      <DeadlockModsPane
        host={{ ...host, detail, mods: { ...host.mods, list: detail.mods } }}
        active
        install={INSTALL}
        library={{ activeProfileId: detail.id } as unknown as DeadlockLibrary}
        task={task}
        {...spies}
      />
    );
  };
  test = await TestMods.open(Shown, TOUCHES);
};
const find = (id: string) => test.box.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const gameinfo = (more: Partial<DeadlockGameinfo>) => (detail: DeadlockProfileDetail) =>
  ({
    ...detail,
    gameinfo: { ...detail.gameinfo, ...more },
  }) as DeadlockProfileDetail;

describe("the Mods page", () => {
  it("groups the mods by hero and by what they change", async () => {
    await open();
    const list = find("deadlock-mods-list");
    expect([...(list?.querySelectorAll("h2") ?? [])].map((title) => title.textContent)).toEqual([
      "Haze",
      "HUD",
    ]);
    expect(list?.textContent).toContain("Made for Deadlock build 6400");
    await test.press("Find mods for Haze", test.box);
    expect(spies.onHero).toHaveBeenCalledWith("hero_haze");
  });

  it("switches a mod with one click, which Undo takes back", async () => {
    await open();
    const save = vi.spyOn(test.api, "setDeadlockMods");
    const toggle = find("deadlock-mods-list")?.querySelector<HTMLElement>('[role="switch"]');
    await act(async () => toggle?.click());
    await test.settle();
    expect(save).toHaveBeenCalledWith(
      { switches: [{ id: "dl-mod-3", enabled: true }], order: null },
      test.detail.id,
    );
    expect(test.on).toContain("dl-mod-3");
    await test.takeBack();
    expect(test.on).not.toContain("dl-mod-3");
  });

  it("leads to the mods with the same files, also once they are settled", async () => {
    await open();
    const line = () => find("deadlock-mod-clashes");
    expect(line()?.textContent).toBe("1 pair. Choose which wins");
    const key = `clash:${test.detail.id}:dl-mod-1>dl-mod-2`;
    await act(async () => settleChecks(key));
    expect(line()?.textContent).toBe("1 pair. Choose again");
    await test.press("Choose again", test.box);
    expect(line()?.textContent).toBe("1 pair. Choose which wins");
  });

  it("searches once there are many mods", async () => {
    await open();
    expect(test.box.querySelector('[placeholder="Search your mods"]')).toBeNull();
    await test.close();
    await open((detail) => ({
      ...detail,
      mods: [...detail.mods, ...["a", "b", "c", "d", "e"].map((id) => modView(id))],
    }));
    const input = test.box.querySelector<HTMLInputElement>('[placeholder="Search your mods"]');
    const type = (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
          input,
          value,
        );
        input?.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await type("haze");
    expect(find("deadlock-mods-list")?.textContent).toContain("Classic Footsteps");
    expect(find("deadlock-mods-list")?.textContent).not.toContain("HUD++");
    await type("nobody");
    expect(find("deadlock-mods-list")?.textContent).toContain('Nothing found for "nobody".');
  });

  const gameinfoQuestion = () =>
    document.querySelector<HTMLElement>('[data-testid="deadlock-gameinfo-confirm"]');

  it("asks before Deadlock's own gameinfo.gi takes the place of the player's", async () => {
    await open(gameinfo({ state: "yours" }));
    await test.press("Use Deadlock's own", test.box);
    expect(gameinfoQuestion()?.textContent).toMatch(/ lost\./);
    await test.press("Cancel", gameinfoQuestion() as HTMLElement);
    expect(gameinfoQuestion()).toBeNull();
    expect(spies.onResetGameinfo).not.toHaveBeenCalled();
    await test.press("Use Deadlock's own", test.box);
    await test.press("Use Deadlock's own", gameinfoQuestion() as HTMLElement);
    expect(spies.onResetGameinfo).toHaveBeenCalledOnce();
  });

  it("offers no way back while the file is Deadlock's own", async () => {
    await open(gameinfo({ state: "game" }));
    expect(find("deadlock-reset-gameinfo")).toBeNull();
  });

  it("leads to GameBanana when there are no mods", async () => {
    await open((detail) => ({ ...detail, mods: [] }));
    expect(find("deadlock-mods-empty")).not.toBeNull();
    await test.press("Browse mods", test.box);
    expect(spies.onTaskChange).toHaveBeenCalledWith("browse");
  });

  it("installs from Browse and marks what is there", async () => {
    await open(undefined, "browse");
    await test.settle(400);
    expect(find("mods-gb-installed-900001")).not.toBeNull();
    await act(async () => find("mods-gb-install-900003")?.click());
    await test.settle(50);
    for (const id of [9_000_031, 9_000_032])
      await act(async () =>
        document.querySelector<HTMLElement>(`[data-testid="scene-file-${id}"]`)?.click(),
      );
    await test.press("Install 2 files");
    await test.settle(1000);
    expect(test.order.slice(-2)).toEqual(["dl-gb-900003-9000031", "dl-gb-900003-9000032"]);
    expect(find("mods-gb-installed-900003")).not.toBeNull();
  });
});
