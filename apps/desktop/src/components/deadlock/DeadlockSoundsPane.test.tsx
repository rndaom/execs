// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeadlockHitsoundConfig } from "../../lib/bridge";
import { emptyHitsoundConfig } from "../../lib/deadlock-sounds-ui";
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
    await new Promise((r) => setTimeout(r, 25));
  });
}

describe("DeadlockSoundsPane", () => {
  it("opens on GameBanana sound mods by default with section switcher hidden", async () => {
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
          running={false}
          busy={false}
          onSaveHitsounds={vi.fn(async () => {})}
        />,
      ),
    );
    await flushUi();

    expect(box.querySelector('[data-testid="mods-gb-section-mod"]')).toBeNull();
    expect(box.textContent).toContain("Heavy Melee Impact Overhaul");
    expect(box.textContent).toContain("Seven Storm Cloud Thunder Ultimate");
    expect(box.querySelector('[data-testid="deadlock-sounds-save"]')).toBeNull();
  });

  it("imports a comfig.app clip and a local file across the 7 cues and saves custom sounds", async () => {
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

    // Switch to Custom audio view.
    await act(async () => {
      box.querySelector<HTMLButtonElement>("#deadlock-sounds-view-custom")?.click();
    });
    await flushUi();

    // All 7 cue selectors exist and there are no synthetic presets.
    for (const kind of ["body", "headshot", "kill", "death", "heavyMelee", "parry", "soulOrb"]) {
      expect(box.querySelector(`[data-testid="deadlock-sounds-slot-${kind}"]`)).not.toBeNull();
    }
    expect(box.querySelector('[data-testid^="deadlock-sounds-preset-"]')).toBeNull();

    const saveBtn = () =>
      box.querySelector('[data-testid="deadlock-sounds-save"]') as HTMLButtonElement;
    expect(saveBtn().disabled).toBe(true);

    // Pick the first comfig.app clip for Body hit.
    const firstUse = box.querySelector<HTMLButtonElement>(
      '[data-testid^="deadlock-sounds-comfig-use-"]',
    );
    expect(firstUse).not.toBeNull();
    await act(async () => firstUse?.click());
    await flushUi();

    expect(dirtySpy).toHaveBeenLastCalledWith(true);
    expect(saveBtn().disabled).toBe(false);
    expect(box.querySelector('[data-testid="waveform-range"]')).not.toBeNull();

    // Switch to Heavy melee cue and import a local audio file via dialog.
    await act(async () => {
      box
        .querySelector<HTMLButtonElement>('[data-testid="deadlock-sounds-slot-heavyMelee"]')
        ?.click();
    });
    await flushUi();

    const pickBtn = box.querySelector(
      '[data-testid="deadlock-sounds-pick-file"]',
    ) as HTMLButtonElement;
    await act(async () => pickBtn.click());
    await flushUi();

    expect(box.textContent).toContain("Selected clip: custom-ding.wav");

    await act(async () => saveBtn().click());
    await flushUi();

    expect(saveSpy).toHaveBeenCalledTimes(1);
    const expected = emptyHitsoundConfig();
    expected.body = {
      source: {
        kind: "custom",
        sha256: "00".repeat(32),
        name: "Soft click",
      },
      trimStartMs: 0,
      gainDb: 0,
      pitchPct: 100,
    };
    expected.heavyMelee = {
      source: { kind: "custom", sha256: "a".repeat(64), name: "custom-ding.wav" },
      trimStartMs: 0,
      gainDb: 0,
      pitchPct: 100,
    };
    expect(savedConfig).toEqual(expected);
  });

  it("blocks saving while Deadlock is running while still allowing clip selection", async () => {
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
          initialView="custom"
          onSaveHitsounds={vi.fn(async () => {})}
        />,
      ),
    );
    await flushUi();

    const pickBtn = box.querySelector(
      '[data-testid="deadlock-sounds-pick-file"]',
    ) as HTMLButtonElement;
    await act(async () => pickBtn.click());
    await flushUi();

    const saveBtn = box.querySelector('[data-testid="deadlock-sounds-save"]') as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    expect(saveBtn.textContent).toContain("Close Deadlock to save");
  });
});
