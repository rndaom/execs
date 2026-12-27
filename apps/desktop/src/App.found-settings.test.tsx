// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import type { PreviewState } from "./lib/preview";
import { createPreviewApi } from "./lib/preview-bridge";
import { placeName, type SettingMatch, searchSettings } from "./lib/settings-search";

let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  window.matchMedia = vi
    .fn()
    .mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open(preview: PreviewState) {
  await act(async () => root.render(<App api={createPreviewApi(preview)} preview={preview} />));
  await act(async () => vi.dynamicImportSettled());
}

/** Every name the search has: each has at least one of these letters. */
const EVERY = [
  ...new Map(
    [..."abcdefghijklmnopqrstuvwxyz"]
      .flatMap((letter) => searchSettings(letter))
      .map((match) => [`${match.name}, ${match.place}`, match]),
  ).values(),
];

async function choose({ name, place }: SettingMatch) {
  await act(async () => box.querySelector<HTMLElement>('[data-testid="all-settings"]')?.click());
  const field = box.querySelector<HTMLInputElement>('.frame-list input[type="search"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, name);
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const match = [...box.querySelectorAll<HTMLElement>('[data-testid="settings-match"]')].find(
    (entry) => entry.textContent === `${name}${place ?? ""}`,
  );
  if (!match) throw new Error(`Missing ${name}`);
  await act(async () => match.click());
  await act(async () => vi.dynamicImportSettled());
}

/** The panel or page in sight, its open tab, and the names of the rows the keyboard is in. */
function reached() {
  const here = document.activeElement as HTMLElement;
  const place = [...box.querySelectorAll<HTMLElement>(".panel, .page")].find(
    (entry) => !entry.closest("[hidden]"),
  );
  const names: (string | undefined)[] = here.dataset.tab ? [here.textContent] : [];
  for (let at: HTMLElement | null = here; at; at = at.parentElement) {
    if (at.closest("[hidden]")) return { at: "hidden" };
    if (at.dataset.setting) names.push(at.dataset.setting);
  }
  return {
    at: place?.querySelector("h1")?.textContent,
    part: place?.querySelector<HTMLElement>('[data-tab][aria-pressed="true"]')?.dataset.tab,
    names,
  };
}
const find = (name: string) => {
  const match = EVERY.find((entry) => entry.name === name);
  if (!match) throw new Error(`Missing ${name}`);
  return match;
};
const focused = () => document.activeElement as HTMLElement;

describe("a setting found in All settings", () => {
  it("is shown on its tab with the keyboard on its row, for every name in the search", async () => {
    await open("settings-comfig");
    const wrong: string[] = [];
    for (const match of EVERY.filter(({ place }) => place)) {
      await choose(match);
      const { at, part, names = [] } = reached();
      const right =
        at === placeName(match.tab) &&
        (match.part === null || match.part === part) &&
        // A tab can have more to say about itself, such as "(draft)".
        names.some((name) => name === match.name || name?.startsWith(`${match.name} (`));
      if (!right) wrong.push(`${match.place}, ${match.name}: ${at}, ${part}, ${names}`);
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  it("opens its panel when this profile has no such setting", async () => {
    await open("settings-comfig-vanilla");
    for (const name of ["No footsteps", "Shadows", "Transparent"]) {
      const match = find(name);
      await choose(match);
      expect(reached().at).toBe(placeName(match.tab));
      expect(reached().names).not.toContain(name);
      expect(box.contains(focused())).toBe(true);
      expect(box.querySelector('[role="alert"]')).toBeNull();
    }
    await choose(find("HUD"));
    expect(reached().at).toBe("HUD");
  });

  it("gives the keyboard to the row itself while nothing in it can be used", async () => {
    await open("settings-locked");
    await choose(find("Preload on launch"));
    expect(focused().dataset.setting).toBe("Preload on launch");
  });

  it("is over once the player goes on", async () => {
    await open("settings-comfig");
    await choose(find("Shadows"));
    expect(reached().part).toBe("details");
    const graphics = () => box.querySelector<HTMLElement>('.frame-row [data-panel="graphics"]');
    await act(async () => graphics()?.click());
    await act(async () => graphics()?.click());
    expect(reached()).toMatchObject({ at: "Graphics", part: "quality", names: [] });
  });

  it("is not changed by the Enter that chose it, however long it is held", async () => {
    await open("settings-comfig");
    await choose(find("No footsteps"));
    const hold = (repeat: boolean) =>
      focused().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", repeat, bubbles: true, cancelable: true }),
      );
    expect(hold(true)).toBe(false);
    expect(hold(true)).toBe(false);
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter" }));
    expect(hold(false)).toBe(true);
    expect(hold(true)).toBe(true);
  });

  it("starts from the whole list again after a search there", async () => {
    await open("settings-comfig");
    await choose(find("Shadows"));
    const search = box.querySelector<HTMLInputElement>('.panel input[type="search"]');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        search,
        "water",
      );
      search?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(box.querySelector('.panel [data-setting="Shadows"]')).toBeNull();
    await choose(find("Shadows"));
    expect(reached().names).toContain("Shadows");
  });
});
