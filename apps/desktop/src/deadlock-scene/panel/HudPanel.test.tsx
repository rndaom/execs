// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  DeadlockGameplayConfig,
  DeadlockHpBarConfig,
  DeadlockModConflict,
  DeadlockPerfConfig,
  DeadlockProfileDetail,
  DeadlockSceneState,
} from "../../lib/bridge";
import {
  DEADLOCK_HPBAR_PRESETS,
  EXECS_DEADLOCK_HPBARS_MOD_ID,
  HUD_SETTINGS,
  stockHpBarConfig,
} from "../../lib/deadlock-hpbars-ui";
import { HEALTH_BAR_TICKS_OFF } from "../../lib/deadlock-perf-ui";
import { createPreviewApi } from "../../lib/preview-bridge";
import { forgetCategoryMods } from "../../scene/useCategoryMods";
import { TestMods } from "../mods-test-helpers";
import { mountPanel } from "./fake-host";
import { HudPanel } from "./HudPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NAMES = "Name above health bars";
const NUMBERS = "Health numbers";

let panel: Awaited<ReturnType<typeof mountPanel>> | null = null;
afterEach(async () => {
  await panel?.close();
  panel = null;
  forgetCategoryMods();
});

async function open(
  update: Partial<DeadlockProfileDetail> = {},
  scene: DeadlockSceneState | null = null,
  blocked: string | null = null,
) {
  const api = createPreviewApi("deadlock-hud");
  const detail = await api.getDeadlockProfileDetail();
  if (!detail) throw new Error("expected a Deadlock profile");
  const search = vi.spyOn(api, "searchGameBananaMods");
  panel = await mountPanel(api, { ...detail, ...update }, HudPanel, { blocked }, scene);
  return { ...panel, detail, search };
}

const pack = (config: Partial<DeadlockHpBarConfig> = {}): DeadlockHpBarConfig => ({
  ...stockHpBarConfig(),
  enabled: true,
  ...config,
});
const off = {
  hpBars: stockHpBarConfig(),
  gameplay: { heroNameMode: 1, showHealthValue: false, showAllyHealthValue: true },
};
/** The line that leads to the mods. */
const openMods = (box: HTMLElement) =>
  act(async () => {
    box.querySelector<HTMLElement>('[data-setting="HUD mods"]')?.click();
    await new Promise((done) => setTimeout(done, 10));
  });
const pressed = (box: HTMLElement, setting: string) =>
  box.querySelector(`[data-setting="${setting}"] .panel-choice-value`)?.textContent;
async function packRecord(
  update: Partial<DeadlockProfileDetail["mods"][number]> = {},
): Promise<DeadlockProfileDetail["mods"][number]> {
  const api = createPreviewApi("deadlock-hud");
  const profile = (await api.getDeadlockProfileDetail())?.id ?? "";
  const detail = await api.setDeadlockHpBarsConfig(pack({ shape: "flat" }), profile);
  const mod = detail.mods.find(({ id }) => id === EXECS_DEADLOCK_HPBARS_MOD_ID);
  if (!mod) throw new Error("expected the pack");
  return { ...mod, packOutdated: false, clientMismatch: false, ...update };
}

describe("HP bars", () => {
  it("uses a preset with one click, as one change", async () => {
    const { click, changes, box } = await open({ hpBars: stockHpBarConfig() });
    expect(
      box.querySelector('[data-testid="hp-bar-presets"] [aria-pressed="true"]')?.textContent,
    ).toContain("Deadlock's own");
    await click("Minimal");
    const minimal = DEADLOCK_HPBAR_PRESETS.find(({ id }) => id === "minimal")?.config;
    expect(changes).toEqual([{ group: "hpBars", name: "Minimal", next: minimal }]);
    await click("Minimal");
    expect(changes).toHaveLength(1);
    await click("Deadlock's own", '[data-testid="hp-bar-presets"]');
    expect(changes[1]).toMatchObject({ group: "hpBars", next: { enabled: false } });
  });

  it("shows names and numbers of the game's own bars and changes them there", async () => {
    const { box, pick, changes } = await open(off);
    expect(pressed(box, NAMES)).toBe("Hero");
    expect(pressed(box, NUMBERS)).toBe("Hidden");
    await pick(NAMES, "Player");
    await pick(NUMBERS, "On hit");
    expect(changes.map(({ group }) => group)).toEqual(["gameplay", "gameplay"]);
    expect(changes[1].next as DeadlockGameplayConfig).toEqual({
      heroNameMode: 0,
      showHealthValue: true,
      showAllyHealthValue: true,
    });
  });

  it("changes the pack instead while it is on, and leaves the game's own settings alone", async () => {
    const { pick, changes } = await open({
      hpBars: pack({ shape: "flat", tickAmount: 500, widthPct: 120 }),
    });
    await pick(NAMES, "Hidden");
    await pick(NUMBERS, "Always");
    expect(changes.map(({ group }) => group)).toEqual(["hpBars", "hpBars"]);
    expect(changes[1].next).toMatchObject({
      shape: "flat",
      heroNameMode: "hidden",
      hpValueMode: "always",
      tickAmount: 500,
      widthPct: 120,
    });
  });

  it("turns the pack on with everything else as it was", async () => {
    const { color, changes, detail } = await open({
      ...off,
      performance: {
        preset: "stock",
        overrides: { healthBarTickAmount: HEALTH_BAR_TICKS_OFF },
      } as DeadlockPerfConfig,
    });
    expect(detail).toBeTruthy();
    await color("Enemy color", "#E85D04");
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      group: "hpBars",
      next: {
        ...stockHpBarConfig(),
        enabled: true,
        enemyColor: "#E85D04",
        heroNameMode: "hero",
        hpValueMode: "hidden",
        showAllyHpValue: true,
        tickAmount: 0,
      },
    });
  });

  it("keeps a distance between ticks that came from an imported config", async () => {
    const { color, changes } = await open({
      hpBars: stockHpBarConfig(),
      performance: {
        preset: "stock",
        overrides: { healthBarTickAmount: 500 },
      } as DeadlockPerfConfig,
    });
    await color("Enemy color", "#E85D04");
    expect(changes[0].next).toMatchObject({ tickAmount: 500 });
  });

  it("plays what a setting changes", async () => {
    const { color, pick, played } = await open({ hpBars: pack() });
    await color("Ally color", "#38B6FF");
    await pick(NUMBERS, "Always");
    await pick(NUMBERS, "On hit");
    expect(played).toEqual(["ally", "hit"]);
  });

  it("plays everything a bar does, until it is stopped", async () => {
    const { button, played } = await open({ hpBars: pack() });
    vi.useFakeTimers();
    const press = (name: string) => act(async () => button(name).click());
    const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    try {
      await press("Play the bars");
      expect(played).toEqual(["hit"]);
      await pass(1300);
      await press("Stop");
      await pass(5000);
      expect(played).toEqual(["hit", "burst"]);
      await press("Play the bars");
      for (let count = 0; count < 8; count += 1) await pass(1300);
      expect(played.slice(2)).toEqual([
        "hit",
        "burst",
        "shield",
        "heal",
        "critical",
        "ally",
        "neutral",
      ]);
      expect(button("Play the bars")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("changes colours one after another", async () => {
    const { color, changes } = await open({ hpBars: pack() });
    await color("Enemy color", "#E85D04");
    await color("Ally color", "#38B6FF");
    expect(changes.map(({ name }) => name)).toEqual(["Enemy color", "Ally color"]);
    expect(changes[1].next).toMatchObject({ enemyColor: "#E85D04", allyColor: "#38B6FF" });
  });

  it.each([{ packOutdated: true }, { clientMismatch: true }])(
    "builds an old pack again: %o",
    async (old) => {
      const { click, spies, box } = await open({
        hpBars: pack({ shape: "flat" }),
        mods: [await packRecord(old)],
        conflicts: [],
      });
      expect(box.querySelector('[data-testid="hp-bars-note-old"]')).not.toBeNull();
      await click("Repair");
      expect(spies.again).toHaveBeenCalledOnce();
    },
  );

  it("moves its bars above a mod that covers them", async () => {
    const own = await packRecord({ slot: 2 });
    const conflict: DeadlockModConflict = {
      winnerId: "qol-lock",
      winnerName: "QOL Lock",
      winnerSlot: 1,
      loserId: own.id,
      loserName: own.name,
      loserSlot: 2,
      sharedCount: 1,
      samplePaths: [],
    };
    const { click, spies } = await open({
      hpBars: pack({ shape: "flat" }),
      mods: [{ ...own, id: "qol-lock", name: "QOL Lock", slot: 1 }, own],
      conflicts: [conflict],
    });
    await click("Move above QOL Lock");
    expect(spies.change).toHaveBeenCalledWith({ order: [own.id, "qol-lock"] }, expect.any(String));
  });

  it("names the mods its bars replace", async () => {
    const own = await packRecord({ slot: 1 });
    const { box } = await open({
      hpBars: pack({ shape: "flat" }),
      mods: [own],
      conflicts: [
        {
          winnerId: own.id,
          winnerName: own.name,
          winnerSlot: 1,
          loserId: "qol-lock",
          loserName: "QOL Lock",
          loserSlot: 2,
          sharedCount: 1,
          samplePaths: [],
        },
      ],
    });
    const note = box.querySelector('[data-testid="hp-bars-note-covers"]');
    expect(note?.textContent).toContain("QOL Lock");
    expect(note?.querySelector("button")).toBeNull();
  });

  it("changes nothing while Deadlock runs", async () => {
    const { box, click, changes } = await open({ hpBars: pack() }, null, "Close Deadlock first.");
    await click("Minimal");
    expect(changes).toEqual([]);
    const lines = box.querySelectorAll<HTMLButtonElement>("button.panel-choice-line");
    expect(lines).toHaveLength(4);
    expect([...lines].every(({ disabled }) => disabled)).toBe(true);
  });

  it("has every setting the search knows", async () => {
    const { box } = await open({ hpBars: pack({ shape: "flat" }) });
    const there = [...box.querySelectorAll<HTMLElement>("[data-setting]")].map(
      ({ dataset }) => dataset.setting,
    );
    for (const { name } of HUD_SETTINGS)
      expect(there.filter((entry) => entry === name)).toEqual([name]);
  });

  it("says when the pack is off in Mods and turns it on", async () => {
    const { click, spies } = await open({
      hpBars: pack({ shape: "flat" }),
      mods: [await packRecord({ enabled: false })],
      conflicts: [],
    });
    await click("Turn on");
    expect(spies.change).toHaveBeenCalledWith(
      { switches: [{ id: EXECS_DEADLOCK_HPBARS_MOD_ID, enabled: true }] },
      expect.any(String),
    );
  });
});

describe("HUD mods", () => {
  it("lists installed HUD mods, then GameBanana's, once they are open", async () => {
    const mod = await packRecord({ id: "clean-hud", name: "Clean HUD" });
    const skin = { ...mod, id: "skin", name: "A skin" };
    const own = await packRecord();
    const scene: DeadlockSceneState = {
      available: true,
      heroes: [],
      places: [],
      mods: [
        {
          id: "clean-hud",
          name: "Clean HUD",
          enabled: true,
          touches: [{ kind: "hud", files: 1 }],
          shares: [],
        },
        {
          id: "skin",
          name: "A skin",
          enabled: true,
          touches: [
            { kind: "model", hero: "hero_haze", files: 1 },
            { kind: "hud", hero: "hero_haze", files: 4 },
          ],
          shares: [],
        },
        {
          id: own.id,
          name: own.name,
          enabled: true,
          touches: [{ kind: "hud", files: 1 }],
          shares: [],
        },
      ],
    };
    const { box, click, search, spies } = await open(
      { mods: [mod, skin, own], conflicts: [] },
      scene,
    );
    expect(search).not.toHaveBeenCalled();
    expect(pressed(box, "HUD mods")).toBe("1");
    await openMods(box);
    const rows = box.querySelectorAll('[data-testid="hud-mods"] li');
    expect([...rows].map((row) => row.getAttribute("data-setting"))).toEqual(["Clean HUD"]);
    expect(search.mock.calls[0]?.[2]).toBe(31713);
    expect(search.mock.calls[0]?.[7]).toBe("deadlock");
    expect(box.textContent).toContain("HUD++");
    expect(box.textContent).not.toContain("Shadow Haze Skin");

    await click("Character HUD");
    expect(search.mock.calls.at(-1)?.[2]).toBe(44745);
    expect(box.textContent).toContain("Minimal Hero Portraits");
    expect(box.textContent).not.toContain("High-Clarity Shop Icons");

    await click("Remove Clean HUD");
    expect(spies.remove).toHaveBeenCalledWith(mod);
    await click(
      box.querySelector('[data-testid="hud-mods"] .panel-row')?.textContent?.trim() ?? "",
      '[data-testid="hud-mods"]',
    );
    expect(spies.change).toHaveBeenCalledWith(
      { switches: [{ id: "clean-hud", enabled: false }] },
      "Clean HUD",
    );
  });

  it("tells the files of one listing apart", async () => {
    const files = await Promise.all(
      ["Big icons", "Small icons"].map((file) =>
        packRecord({ id: file, name: `Icon pack — ${file}`, author: "Someone" }),
      ),
    );
    const { box } = await open({ mods: files, conflicts: [] }, {
      available: true,
      heroes: [],
      places: [],
      mods: files.map(({ id, name }) => ({
        id,
        name,
        enabled: true,
        touches: [{ kind: "hud", files: 1 }],
        shares: [],
      })),
    } as DeadlockSceneState);
    await openMods(box);
    const rows = [...box.querySelectorAll('[data-testid="hud-mods"] li')];
    expect(rows.map((row) => row.getAttribute("data-setting"))).toEqual(["Icon pack", "Icon pack"]);
    expect(rows.map((row) => /(Big|Small) icons/.exec(row.textContent ?? "")?.[0])).toEqual([
      "Big icons",
      "Small icons",
    ]);
  });

  it("shows a mod's pictures and installs it", async () => {
    const { box, click, spies, settle } = await open({ mods: [], conflicts: [] });
    await openMods(box);
    await click("HUD++");
    expect(box.querySelector('[data-testid="scene-mod-pictures"]')).not.toBeNull();
    await click("Install");
    await settle();
    const file = box.querySelector<HTMLButtonElement>('[data-testid^="scene-file-"]');
    if (file) {
      await click(file.textContent?.trim() ?? "");
      await click("Install");
    }
    expect(spies.install).toHaveBeenCalledOnce();
    expect(box.querySelector('[data-testid="scene-mod-pictures"]')).toBeNull();
  });
});

it("takes the bars back when their pack is removed", async () => {
  const api = createPreviewApi("deadlock-hud");
  const profile = (await api.getDeadlockProfileDetail())?.id ?? "";
  const saved = await api.setDeadlockHpBarsConfig(pack({ shape: "flat" }), profile);
  expect(saved.mods.some(({ id }) => id === EXECS_DEADLOCK_HPBARS_MOD_ID)).toBe(true);
  const removed = await api.removeDeadlockMod(EXECS_DEADLOCK_HPBARS_MOD_ID, profile);
  expect(removed.hpBars.enabled).toBe(false);
});

it("ends where it began after two quick clicks on a mod", async () => {
  const id = "dl-mod-1";
  const still = <T,>(draft: T) => ({
    draft,
    unsaved: false,
    patch: () => {},
    replace: () => {},
    again: async () => true,
  });
  const test = await TestMods.open(
    ({ host }) => (
      <HudPanel
        host={{
          ...host,
          hpBars: still(host.detail.hpBars),
          gameplay: still(host.detail.gameplay),
          performance: still(host.detail.performance),
        }}
      />
    ),
    { [id]: [{ kind: "hud", files: 1 }] },
  );
  const find = () => test.detail.mods.find((mod) => mod.id === id);
  const { name, enabled } = find() ?? { name: "", enabled: false };
  const write = test.api.setDeadlockMods.bind(test.api);
  vi.spyOn(test.api, "setDeadlockMods").mockImplementation(async (change, profile) => {
    await new Promise((done) => setTimeout(done, 60));
    return write(change, profile);
  });
  await openMods(test.box);
  await act(async () => test.button(name, test.box).click());
  await test.settle(10);
  await act(async () => test.button(name, test.box).click());
  await test.settle(200);
  expect(find()?.enabled).toBe(enabled);
  await test.close();
});
