// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  DeadlockGameplayConfig,
  DeadlockHpBarConfig,
  DeadlockProfileDetail,
} from "../../lib/bridge";
import { stockDeadlockCrosshairConfig } from "../../lib/deadlock-crosshair-ui";
import { stockHpBarConfig } from "../../lib/deadlock-hpbars-ui";
import { perfChange, perfFromParts, perfParts, withPerfValue } from "../../lib/deadlock-perf-ui";
import { createPreviewApi } from "../../lib/preview-bridge";
import { TestUndo } from "../../scene/undo-test-helpers";
import { useConfigDraft } from "../useConfigDraft";
import { CrosshairPanel } from "./CrosshairPanel";
import { HudPanel } from "./HudPanel";
import type { DeadlockPanelHost } from "./host";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
});

const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(1500)));

/** A panel over the preview's profile, which it saves to and reads again. */
async function open(
  Shown: typeof HudPanel,
  own: {
    bars?: Partial<DeadlockHpBarConfig>;
    gameplay?: DeadlockGameplayConfig;
    ticks?: number;
  } = {},
) {
  const api = createPreviewApi("deadlock-hud");
  const profile = (await api.getDeadlockProfileDetail())?.id ?? "";
  await api.setDeadlockHpBarsConfig({ ...stockHpBarConfig(), ...own.bars }, profile);
  await api.setDeadlockCrosshairConfig(stockDeadlockCrosshairConfig(), profile);
  const before = await api.setDeadlockGameplayConfig(own.gameplay ?? {}, profile);
  if (own.ticks !== undefined)
    await api.setDeadlockPerfConfig(
      withPerfValue(before.performance, "healthBarTickAmount", own.ticks),
      profile,
    );
  const writes = [
    vi.spyOn(api, "setDeadlockHpBarsConfig"),
    vi.spyOn(api, "setDeadlockGameplayConfig"),
    vi.spyOn(api, "setDeadlockPerfConfig"),
  ];
  const first = await api.getDeadlockProfileDetail();
  if (!first) throw new Error("expected a Deadlock profile");
  const undo = new TestUndo();
  let now = first;
  function Home() {
    const [detail, setDetail] = useState<DeadlockProfileDetail>(first as DeadlockProfileDetail);
    const common = {
      profileId: detail.id,
      locked: false,
      save: async (action: () => Promise<DeadlockProfileDetail | null>) => {
        const next = await action();
        if (!next) return false;
        now = next;
        setDetail(next);
        return true;
      },
    };
    const host = {
      api,
      detail,
      scene: null,
      mods: { list: detail.mods },
      blocked: null,
      onPlay: () => {},
      onBack: () => {},
      hpBars: useConfigDraft({
        ...common,
        tab: "hud",
        seed: detail.hpBars,
        name: () => "HP bars",
        write: api.setDeadlockHpBarsConfig,
      }),
      crosshair: useConfigDraft({
        ...common,
        tab: "crosshair",
        seed: detail.crosshair,
        name: () => "crosshair",
        write: api.setDeadlockCrosshairConfig,
      }),
      gameplay: useConfigDraft({
        ...common,
        tab: "gameplay",
        seed: detail.gameplay,
        name: () => "gameplay",
        write: api.setDeadlockGameplayConfig,
      }),
      performance: useConfigDraft({
        ...common,
        tab: "comfig",
        seed: detail.performance,
        split: perfParts,
        join: perfFromParts,
        name: perfChange,
        write: api.setDeadlockPerfConfig,
      }),
    } as unknown as DeadlockPanelHost;
    return <Shown host={host} />;
  }
  await act(async () =>
    root.render(
      <undo.Provider>
        <Home />
      </undo.Provider>,
    ),
  );
  return {
    first,
    saved: () => now,
    written: () => writes.map(({ mock }) => mock.calls.length),
    click: async (name: string, within = "") => {
      const button = [...box.querySelectorAll<HTMLButtonElement>(`${within} button`)].find(
        (entry) => entry.textContent?.trim() === name || entry.getAttribute("aria-label") === name,
      );
      if (!button) throw new Error(`no button "${name}" ${within}`);
      await act(async () => button.click());
      await settle();
    },
    drag: async (setting: string, values: number[]) => {
      const input = box.querySelector<HTMLInputElement>(`[data-setting="${setting}"] input`);
      if (!input) throw new Error(`no slider "${setting}"`);
      const pointer = (type: string) =>
        act(async () => void input.dispatchEvent(new Event(type, { bubbles: true })));
      await pointer("pointerdown");
      for (const value of values)
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
            input,
            String(value),
          );
          input.dispatchEvent(new Event("input", { bubbles: true }));
        });
      await pointer("pointerup");
      await settle();
    },
    takeBack: async () => {
      await act(async () => void undo.press());
      await settle();
    },
  };
}

it("turns the bars off again when their first change is taken back", async () => {
  const { first, saved, click, takeBack } = await open(HudPanel);
  await click("Beveled");
  expect(saved().hpBars).toMatchObject({ enabled: true, shape: "beveled" });
  await takeBack();
  expect(saved().hpBars).toStrictEqual(first.hpBars);
  expect(saved().hpBars.enabled).toBe(false);
});

it("leaves the game's own names, numbers and ticks unset again", async () => {
  const { first, saved, click, takeBack } = await open(HudPanel);
  expect(first.gameplay).toStrictEqual({});
  await click("Hidden", '[data-setting="Name above health bars"]');
  await click("Hidden", '[data-setting="Health numbers"]');
  await click("500", '[data-setting="Health bar ticks"]');
  expect(saved().gameplay).toStrictEqual({ heroNameMode: 2, showHealthValue: false });
  expect(saved().performance.overrides.healthBarTickAmount).toBe(500);
  await takeBack();
  await takeBack();
  await takeBack();
  expect(saved().gameplay).toStrictEqual({});
  expect(saved().performance.overrides).toStrictEqual(first.performance.overrides);
  expect(saved().hpBars).toStrictEqual(first.hpBars);
});

it("gives the player's own names, numbers and ticks back in one step", async () => {
  const own = { heroNameMode: 1, showAllyHealthValue: true };
  const { first, saved, click, takeBack } = await open(HudPanel, { gameplay: own, ticks: 500 });
  expect(first.performance.overrides.healthBarTickAmount).toBe(500);
  await click("Minimal");
  await click("Player", '[data-setting="Name above health bars"]');
  expect(saved().hpBars).toMatchObject({ enabled: true, heroNameMode: "player" });
  // The game's own settings stay as the player left them.
  expect(saved().gameplay).toStrictEqual(own);
  expect(saved().performance).toStrictEqual(first.performance);
  await takeBack();
  await takeBack();
  expect(saved().hpBars).toStrictEqual(first.hpBars);
  expect(saved().gameplay).toStrictEqual(own);
  expect(saved().performance).toStrictEqual(first.performance);
});

it("keeps other names, numbers and ticks a profile has beside its bars", async () => {
  const own = { heroNameMode: 2, showHealthValue: false };
  const { saved, written, click } = await open(HudPanel, {
    bars: { enabled: true, shape: "flat", heroNameMode: "hero", tickAmount: 1000 },
    gameplay: own,
    ticks: 500,
  });
  const pressed = (setting: string) =>
    box.querySelector(`[data-setting="${setting}"] [aria-pressed="true"]`)?.textContent;
  await settle();
  // Opening the page only shows what the bars say.
  expect(written()).toEqual([0, 0, 0]);
  expect(pressed("Name above health bars")).toBe("Hero");
  expect(pressed("Health bar ticks")).toBe("1000");
  await click("Deadlock's own", '[data-testid="hp-bar-presets"]');
  expect(written()).toEqual([1, 0, 0]);
  expect(saved().gameplay).toStrictEqual(own);
  expect(saved().performance.overrides.healthBarTickAmount).toBe(500);
  expect(pressed("Name above health bars")).toBe("Hidden");
  expect(pressed("Health numbers")).toBe("Hidden");
  expect(pressed("Health bar ticks")).toBe("500");
});

it("turns the crosshair off again when its first change is taken back", async () => {
  const { first, saved, click, takeBack } = await open(CrosshairPanel);
  await click("Green dot");
  expect(saved().crosshair.enabled).toBe(true);
  await takeBack();
  expect(saved().crosshair).toStrictEqual(first.crosshair);
  expect(saved().crosshair.enabled).toBe(false);
});

// The first movement also turns the setting on.
it("takes the first drag on Deadlock's own crosshair back as one step", async () => {
  const { first, saved, drag, takeBack } = await open(CrosshairPanel);
  await drag("Line length", [20, 24, 28]);
  await takeBack();
  expect(saved().crosshair).toStrictEqual(first.crosshair);
});

it("takes the first drag on Deadlock's own bars back as one step", async () => {
  const { first, saved, drag, takeBack } = await open(HudPanel);
  await drag("Bar width", [110, 120, 130]);
  await takeBack();
  expect(saved().hpBars).toStrictEqual(first.hpBars);
});

it("takes a drag back as one step once the crosshair is on", async () => {
  const { saved, click, drag, takeBack } = await open(CrosshairPanel);
  await click("Static cross");
  const before = saved().crosshair;
  await drag("Line length", [20, 24, 28]);
  expect(saved().crosshair.pipHeight).toBe(28);
  await takeBack();
  expect(saved().crosshair).toStrictEqual(before);
});
