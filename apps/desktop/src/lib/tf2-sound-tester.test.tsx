// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { Tf2PitchTester } from "../components/Tf2PitchTester";
import { WaveformTrimEditor } from "../components/ui/WaveformTrimEditor";
import { type SlotDraft, slotChange } from "./hitsound-ui";
import { createPreviewApi } from "./preview-bridge";
import { rapidBurstScheduleMs, tf2DamagePitch } from "./tf2-sound-tester";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounts: Array<{ unmount: () => void; host: HTMLElement }> = [];

function mount(node: React.ReactNode) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  const entry = {
    host,
    unmount: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
  mounts.push(entry);
  return host;
}

afterEach(() => {
  while (mounts.length > 0) {
    mounts.pop()?.unmount();
  }
});

describe("tf2-sound-tester math", () => {
  it("interpolates damage to pitch following TF2's 10..150 damage curve", () => {
    // Common competitive setup: high chirp for chip damage, low thump for heavy hits.
    expect(tf2DamagePitch(10, 150, 50)).toEqual({ pitch: 150, playbackRate: 1.5 });
    expect(tf2DamagePitch(150, 150, 50)).toEqual({ pitch: 50, playbackRate: 0.5 });
    expect(tf2DamagePitch(80, 150, 50)).toEqual({ pitch: 100, playbackRate: 1.0 });
    // Clamps outside [10, 150]
    expect(tf2DamagePitch(1, 150, 50)).toEqual({ pitch: 150, playbackRate: 1.5 });
    expect(tf2DamagePitch(300, 150, 50)).toEqual({ pitch: 50, playbackRate: 0.5 });
  });

  it("simulates rapid burst hit suppression under repeat delay", () => {
    // 6 ticks at 75 ms spacing: 0, 75, 150, 225, 300, 375
    expect(rapidBurstScheduleMs(6, 75, 0)).toEqual([0, 75, 150, 225, 300, 375]);
    expect(rapidBurstScheduleMs(6, 75, 0.15)).toEqual([0, 150, 300]);
    expect(rapidBurstScheduleMs(6, 75, 0.25)).toEqual([0, 300]);
  });

  it("includes trim fields in slotChange only when trimmed", () => {
    const base: SlotDraft = {
      enabled: true,
      choice: { kind: "comfig", hash: "abc", name: "Quake" },
      volume: 80,
      boost: 6,
      trimStartMs: 0,
      trimEndMs: undefined,
      pitchMin: 100,
      pitchMax: 100,
    };
    expect(slotChange("hit", base, null)).toEqual({
      change: "install",
      pick: { kind: "comfig", hash: "abc", name: "Quake" },
      boost: 6,
    });
    expect(slotChange("hit", { ...base, trimStartMs: 40, trimEndMs: 260 }, null)).toEqual({
      change: "install",
      pick: { kind: "comfig", hash: "abc", name: "Quake" },
      boost: 6,
      trimStartMs: 40,
      trimEndMs: 260,
    });
  });
});

describe("Tf2PitchTester & shared WaveformTrimEditor", () => {
  it("renders damage presets with live pitch percentages and rapid burst readout", () => {
    const api = createPreviewApi("settings-sounds");
    const host = mount(
      <Tf2PitchTester
        api={api}
        kind="hit"
        pick={{ kind: "stock", stem: "hitsound" }}
        pitchMin={150}
        pitchMax={50}
        volumePercent={80}
        previewLevel={0.7}
        boostDb={0}
        repeatDelaySeconds={0.15}
        player={{ playing: null, playTest: () => {}, stop: () => {} }}
      />,
    );

    expect(host.textContent).toContain("Chip 15");
    expect(host.textContent).toContain("Shot 65");
    expect(host.textContent).toContain("Crit 150");
    const burst = host.querySelector('[data-testid="sounds-hit-test-burst"]');
    expect(burst?.textContent).toBe("Rapid burst 3/6");
    expect(burst?.getAttribute("title")).toBe("3 of 6 hits heard");
  });

  it("supports custom testIdPrefix and auto-trim on shared WaveformTrimEditor", () => {
    let latest: { trimStartMs: number; trimEndMs: number | undefined } | null = null;
    const host = mount(
      <WaveformTrimEditor
        waveform={{
          durationMs: 420,
          peaks: Array.from({ length: 64 }, () => 50),
          suggestedTrimStartMs: 60,
          suggestedTrimEndMs: 340,
        }}
        trimStartMs={0}
        trimEndMs={undefined}
        plain
        testIdPrefix="sounds-hit-waveform"
        onChange={(next) => {
          latest = next;
        }}
      />,
    );
    const autoBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="sounds-hit-waveform-auto-trim"]',
    );
    expect(autoBtn).not.toBeNull();
    act(() => {
      autoBtn?.click();
    });
    expect(latest).toEqual({ trimStartMs: 60, trimEndMs: 340 });
  });
});
