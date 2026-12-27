// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GameBananaMod, ModRecord, SceneState } from "../lib/bridge";
import { GAMEBANANA_SEARCH_DEBOUNCE_MS } from "../lib/gamebanana-browser-ui";
import { PREVIEW_GAMEBANANA_RECORDS } from "../lib/mods-ui";
import { ModChoices } from "./ModChoices";
import type { Stage } from "./stage";
import { forgetCategoryMods } from "./useCategoryMods";

const online = (id: number, more: Partial<GameBananaMod> = {}): GameBananaMod => ({
  ...PREVIEW_GAMEBANANA_RECORDS[0],
  id,
  name: `Mod ${id}`,
  downloads: 12_345,
  likes: 340,
  ...more,
});
const record = (id: string): ModRecord => ({
  id,
  name: id,
  source: { kind: "local" },
  pack: `${id}.vpk`,
  files: 1,
  bytes: 1,
  installedAt: "2026-01-01T00:00:00Z",
});
const state: SceneState = {
  available: true,
  classes: [
    {
      id: "scout",
      category: 10,
      mods: ["bunny", "nail-bat"],
      weapons: [
        { item: 13, name: "Scattergun", slot: "primary", stock: true, category: 11, mods: [] },
      ],
    },
  ],
  mods: [
    {
      id: "bunny",
      name: "Bunny",
      enabled: true,
      manage: "switch",
      touches: [{ kind: "body", class: "scout", by: ["model"] }],
    },
    {
      id: "nail-bat",
      name: "Nail Bat",
      enabled: true,
      manage: null,
      touches: [{ kind: "body", class: "scout", by: ["model"] }],
    },
  ],
  places: [],
};

type Search = Parameters<ComponentProps<typeof ModChoices>["api"]["searchGameBananaMods"]>;
type Props = ComponentProps<typeof ModChoices>;
let search: ReturnType<typeof vi.fn<(...args: Search) => Promise<unknown>>>;
let props: Props;
let root: Root;
let box: HTMLDivElement;
let reach: (() => void) | null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(hit: (entries: { isIntersecting: boolean }[]) => void) {
        reach = () => hit([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {
        reach = null;
      }
    },
  );
  reach = null;
  localStorage.clear();
  forgetCategoryMods();
  search = vi.fn(async () => ({ records: [online(1), online(2)], complete: true }));
  props = {
    api: { searchGameBananaMods: search as never },
    stage: null,
    cls: "scout",
    state,
    weapon: null,
    records: [record("bunny")],
    shown: null,
    install: null,
    blocked: null,
    onPick: vi.fn(),
    onTry: vi.fn(),
    onRemove: vi.fn(),
    onShow: vi.fn(),
    onMore: vi.fn(),
  };
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const render = (change: Partial<Props> = {}) => {
  props = { ...props, ...change };
  return act(async () => root.render(<ModChoices {...props} />));
};
const button = (name: string) => {
  const match = [...box.querySelectorAll("button")].find((entry) => entry.textContent === name);
  if (!match) throw new Error(`No button named ${name}`);
  return match;
};
const click = (name: string) => act(async () => button(name).click());
const type = (text: string) =>
  act(async () => {
    const field = box.querySelector("input") as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(GAMEBANANA_SEARCH_DEBOUNCE_MS);
  });
const cards = () =>
  [...box.querySelectorAll('[data-testid="scene-web"] button')].map((card) => card.textContent);
const asked = () =>
  search.mock.calls.map(([query, sort, category, page]) => [query, sort, category, page]);

describe("GameBanana's mods", () => {
  it("shows the number each order goes by, and keeps the order for every list", async () => {
    await render();
    expect(cards()).toEqual(["Mod 112k downloads", "Mod 212k downloads"]);
    await click("Likes");
    expect(cards()).toEqual(["Mod 1340 likes", "Mod 2340 likes"]);
    await render({ weapon: state.classes[0].weapons[0] });
    expect(button("Likes").getAttribute("aria-pressed")).toBe("true");
    expect(asked()).toEqual([
      ["", "downloads", 10, 1],
      ["", "likes", 10, 1],
      ["", "likes", 11, 1],
    ]);
  });

  it("shows no number on a card that has none", async () => {
    const without: Partial<GameBananaMod> = online(2);
    delete without.downloads;
    delete without.likes;
    delete without.views;
    search.mockResolvedValue({
      records: [online(1, { downloads: null, likes: null, views: null }), without as GameBananaMod],
      complete: true,
    });
    await render();
    for (const order of ["Downloads", "Likes", "Views"]) {
      await click(order);
      expect(cards()).toEqual(["Mod 1", "Mod 2"]);
    }
  });

  it("asks once for each list, also when it is left before the answer", async () => {
    const answers: (() => void)[] = [];
    search.mockImplementation(
      (_query, sort) =>
        new Promise((resolve) => {
          answers.push(() => resolve({ records: [online(1, { name: sort })], complete: true }));
        }),
    );
    await render();
    await click("Likes");
    await click("Views");
    await click("Downloads");
    expect(search).toHaveBeenCalledTimes(3);
    await act(async () => {
      for (const answer of answers.reverse()) answer();
    });
    expect(cards()[0]).toContain("downloads");
    await click("Views");
    expect(cards()[0]).toContain("views");
    expect(search).toHaveBeenCalledTimes(3);
  });

  it("searches only here, once the typing stops", async () => {
    vi.useFakeTimers();
    await render();
    search.mockResolvedValue({ records: [], complete: true });
    await type("rainbow");
    expect(asked().at(-1)).toEqual(["rainbow", "downloads", 10, 1]);
    expect(box.textContent).toContain('Nothing found for "rainbow".');
    await type("a,b");
    expect(search).toHaveBeenCalledTimes(2);
    expect(box.textContent).toContain("Search terms cannot contain commas.");
    await type("");
    expect(cards()).toHaveLength(2);
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("loads on at the end, and offers the page that failed again", async () => {
    search.mockResolvedValueOnce({ records: [online(1)], complete: false });
    await render();
    search.mockRejectedValueOnce(new Error("offline"));
    await act(async () => reach?.());
    expect(box.textContent).toContain("GameBanana didn't answer.");
    expect(reach).toBeNull();
    search.mockResolvedValueOnce({ records: [online(1), online(2)], complete: true });
    await click("Try again");
    expect(cards()).toHaveLength(2);
    expect(asked().map(([, , , page]) => page)).toEqual([1, 2, 2]);
    expect(box.textContent).not.toContain("didn't answer");
  });
});

describe("installed mods", () => {
  it("asks for nothing of a mod that was just removed", async () => {
    const picture = vi.fn(async () => {
      throw new Error("nothing to draw");
    });
    await render({ stage: { picture } as unknown as Stage });
    expect(picture).toHaveBeenCalledWith(
      "scout",
      expect.objectContaining({ look: { kind: "mod", id: "bunny" } }),
      expect.anything(),
    );
    picture.mockClear();
    // The profile is saved; the scene's state still has the mod.
    await render({ records: [] });
    expect(JSON.stringify(picture.mock.calls)).not.toContain("bunny");
    expect(box.textContent).not.toContain("Bunny");
    // A pack without a record is still there.
    expect(box.textContent).toContain("Nail Bat");
  });
});
