// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../../lib/api";
import type { DeadlockSceneTouch } from "../../lib/bridge";
import { forgetCategoryMods } from "../../scene/useCategoryMods";
import { TestMods } from "../mods-test-helpers";
import { HeroPanel } from "./HeroPanel";

const on = (kind: DeadlockSceneTouch["kind"], hero: string | undefined, files = 1) => ({
  kind,
  hero,
  files,
});
const TOUCHES: Record<string, DeadlockSceneTouch[]> = {
  "dl-mod-1": [on("model", "hero_haze", 3), on("texture", "hero_haze", 8)],
  "dl-mod-2": [on("portrait", "hero_haze", 4)],
  "dl-mod-3": [on("model", "hero_haze", 3), on("sound", "hero_haze", 12)],
};

let test: TestMods;
let search: ReturnType<typeof vi.fn<Api["searchGameBananaMods"]>>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.clear();
  forgetCategoryMods();
});
afterEach(async () => {
  await test.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const open = async (touches = TOUCHES, listed?: string) => {
  test = await TestMods.open(HeroPanel, touches, async (api) => {
    const page =
      listed &&
      (await api.searchGameBananaMods(
        listed,
        "downloads",
        null,
        1,
        false,
        false,
        "mod",
        "deadlock",
      ));
    search = vi.spyOn(api, "searchGameBananaMods") as unknown as typeof search;
    if (page) search.mockResolvedValue(page);
  });
};
const rows = (id = "hero-mods") =>
  [...test.box.querySelectorAll<HTMLElement>(`[data-testid="${id}"] > li`)].map((row) => ({
    name: row.querySelector("b")?.textContent,
    note: row.querySelector("small")?.textContent ?? null,
    on: row.querySelector("[aria-pressed]")?.getAttribute("aria-pressed") === "true",
  }));
const point = async (name: string, here: boolean) => {
  const row = test.button(name, test.box);
  await act(async () => {
    if (here) row.focus();
    else row.blur();
  });
};

describe("a hero's panel", () => {
  it("lists the game's own and the mods that change the hero", async () => {
    await open();
    expect(test.box.querySelector("h1, h2")?.textContent).toContain("Haze");
    expect(rows()).toEqual([
      { name: "Deadlock's own", note: null, on: false },
      { name: "Clean Minimap Icons", note: "Only portraits", on: true },
      { name: "HUD++", note: null, on: true },
      { name: "Classic Footsteps", note: "Sounds too", on: false },
    ]);
  });

  it("changes skins with one click and leaves the portraits on", async () => {
    await open();
    const save = vi.spyOn(test.api, "setDeadlockMods");
    await test.press("Classic Footsteps", test.box);
    expect(save).toHaveBeenCalledTimes(1);
    expect(test.on).toEqual(["dl-mod-2", "dl-mod-3"]);
    expect(test.undo.label).toBe("Classic Footsteps");
    await test.press("Deadlock's own", test.box);
    expect(test.on).toEqual([]);
    expect(rows()[0].on).toBe(true);
    await test.takeBack();
    await test.takeBack();
    expect(test.on).toEqual(["dl-mod-1", "dl-mod-2"]);
  });

  it("tries a skin on while it is pointed at", async () => {
    await open();
    await point("Classic Footsteps", true);
    expect(test.onTry).toHaveBeenLastCalledWith({
      kind: "with",
      on: ["dl-mod-3"],
      off: ["dl-mod-1"],
    });
    await point("Classic Footsteps", false);
    expect(test.onTry).toHaveBeenLastCalledWith(null);
    // Portraits aren't part of the scene.
    await point("Clean Minimap Icons", true);
    expect(test.onTry).toHaveBeenLastCalledWith(null);
  });

  it("offers GameBanana's skins for exactly this hero", async () => {
    await open();
    await test.settle(400);
    const [query, , category, , , , section, game] = search.mock.calls.at(-1) ?? [];
    expect([query, category, section, game]).toEqual(["", 33311, "mod", "deadlock"]);
  });

  it("finds a hero's sounds by name", async () => {
    await open();
    await test.press("Sounds");
    expect(rows()).toEqual([
      { name: "Deadlock's own", note: null, on: true },
      { name: "Classic Footsteps", note: "Changes the look too", on: false },
    ]);
    await test.settle(400);
    const [query, , category, , , , section, game] = search.mock.calls.at(-1) ?? [];
    expect([query, category ?? null, section, game]).toEqual(["Haze", null, "sound", "deadlock"]);
  });

  it("changes nothing while Deadlock runs", async () => {
    test = await TestMods.open((props) => {
      props.test.blocked = "Close Deadlock to change this.";
      return <HeroPanel host={{ ...props.host, blocked: props.test.blocked }} />;
    }, TOUCHES);
    const save = vi.spyOn(test.api, "setDeadlockMods");
    await test.press("Classic Footsteps", test.box);
    expect(save).not.toHaveBeenCalled();
  });

  it("tells an empty list, an empty search and no answer apart", async () => {
    await open();
    const nothing = {
      records: [],
      total: { kind: "exact", count: 0 },
      perPage: 20,
      complete: true,
    };
    search.mockResolvedValue(nothing as never);
    await test.press("Sounds", test.box);
    expect(test.box.textContent).toContain("Nothing here yet.");
    const type = async (value: string) => {
      const input = test.box.querySelector<HTMLInputElement>(".panel-find input");
      await act(async () => {
        const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value") ?? {};
        set?.call(input, value);
        input?.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await test.settle(400);
    };
    await type("zap");
    expect(test.box.textContent).toContain('Nothing found for "zap".');
    search.mockRejectedValue(new Error("offline"));
    await type("zip");
    expect(test.box.textContent).toContain("GameBanana didn't answer.");
    expect(test.box.textContent).not.toContain("Nothing");
  });

  it("stops a download and leaves everything as it was", async () => {
    await open(TOUCHES, "Shadow Haze Skin");
    await test.settle(100);
    const cancel = vi.spyOn(test.api, "cancelDeadlockDownload");
    const other = vi.spyOn(test.api, "cancelGameBananaDownload");
    const order = test.order;
    const press = (id: string) =>
      act(async () => test.box.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.click());
    await act(async () =>
      test.box.querySelector<HTMLElement>('[data-testid="scene-web"] button')?.click(),
    );
    await press("scene-get");
    await test.settle();
    await press("scene-file-9000031");
    await press("scene-get-several");
    await test.settle(100);
    expect(test.box.textContent).not.toContain("No picture");
    await press("scene-cancel");
    expect(cancel).toHaveBeenCalledWith(900_003, 9_000_031, "mod");
    expect(other).not.toHaveBeenCalled();
    await test.settle(600);
    expect(test.box.querySelector('[data-testid="scene-get"]')?.textContent).toBe("Install");
    expect(test.box.textContent).toContain("No picture");
    expect(test.box.querySelector(".scene-shot-note")).toBeNull();
    expect(test.order).toEqual(order);
    expect(test.undo.label).toBeNull();
  });
});
