// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeadlockHitsoundConfig } from "../../lib/bridge";
import { createPreviewApi } from "../../lib/preview-bridge";
import { DeadlockSoundsPane } from "./DeadlockSoundsPane";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
let root: Root;

beforeEach(() => {
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
});

async function flushUi() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
}

describe("DeadlockSoundsPane", () => {
  it("selects presets, imports custom audio, switches slots, trims, and saves hitsounds", async () => {
    const api = createPreviewApi("deadlock-sounds");
    const detail = await api.getDeadlockProfileDetail();
    expect(detail).not.toBeNull();
    if (!detail) return;

    let savedConfig: DeadlockHitsoundConfig | null = null;
    const saveSpy = vi.fn(async (config: DeadlockHitsoundConfig) => {
      savedConfig = config;
    });
    const dirtySpy = vi.fn();

    await act(async () =>
      root.render(
        <DeadlockSoundsPane
          api={api}
          detail={detail}
          active
          running={false}
          busy={false}
          onSaveHitsounds={saveSpy}
          onDirtyChange={dirtySpy}
        />,
      ),
    );
    await flushUi();

    // Initially Stock: save button disabled.
    const saveBtn = () =>
      box.querySelector('[data-testid="deadlock-sounds-save"]') as HTMLButtonElement;
    expect(saveBtn().disabled).toBe(true);

    // Choose Crisp tick preset for Body hit.
    const crispBtn = box.querySelector(
      '[data-testid="deadlock-sounds-preset-crisp-tick"]',
    ) as HTMLButtonElement;
    await act(async () => crispBtn.click());
    await flushUi();

    expect(dirtySpy).toHaveBeenLastCalledWith(true);
    expect(saveBtn().disabled).toBe(false);
    expect(box.querySelector('[data-testid="waveform-range"]')).not.toBeNull();

    // Switch to Headshot tab and import a custom audio file via dialog.
    const headTab = box.querySelector("#deadlock-sounds-tab-headshot") as HTMLButtonElement;
    await act(async () => headTab.click());
    await flushUi();

    const pickBtn = box.querySelector(
      '[data-testid="deadlock-sounds-pick-file"]',
    ) as HTMLButtonElement;
    await act(async () => pickBtn.click());
    await flushUi();

    expect(box.textContent).toContain("Custom clip: custom-ding.wav");

    // Save sounds and verify payload has Body preset + Headshot custom + Kill stock.
    await act(async () => saveBtn().click());
    await flushUi();

    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(savedConfig).toEqual({
      body: {
        source: { kind: "preset", id: "crisp-tick" },
        trimStartMs: 0,
        gainDb: 0,
        pitchPct: 100,
      },
      headshot: {
        source: { kind: "custom", sha256: "a".repeat(64), name: "custom-ding.wav" },
        trimStartMs: 0,
        gainDb: 0,
        pitchPct: 100,
      },
      kill: {
        source: { kind: "stock" },
        trimStartMs: 0,
        gainDb: 0,
        pitchPct: 100,
      },
    });
  });

  it("blocks saving while Deadlock is running but still allows selecting presets", async () => {
    const api = createPreviewApi("deadlock-sounds");
    const detail = await api.getDeadlockProfileDetail();
    expect(detail).not.toBeNull();
    if (!detail) return;

    await act(async () =>
      root.render(
        <DeadlockSoundsPane
          api={api}
          detail={detail}
          active
          running
          busy={false}
          onSaveHitsounds={vi.fn(async () => {})}
        />,
      ),
    );
    await flushUi();

    const crispBtn = box.querySelector(
      '[data-testid="deadlock-sounds-preset-crisp-tick"]',
    ) as HTMLButtonElement;
    await act(async () => crispBtn.click());
    await flushUi();

    const saveBtn = box.querySelector('[data-testid="deadlock-sounds-save"]') as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    expect(saveBtn.textContent).toContain("Close Deadlock to save");
  });
});
