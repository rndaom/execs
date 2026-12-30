// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SoundWave, silenceTrim } from "../sounds/SoundWave";
import { type SlotDraft, slotChange } from "./hitsound-ui";
import { tf2DamagePitch } from "./tf2-sound-tester";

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

describe("SoundWave", () => {
  const waveform = {
    durationMs: 420,
    peaks: Array.from({ length: 64 }, () => 50),
    suggestedTrimStartMs: 60,
    suggestedTrimEndMs: 340,
  };

  it("offers to trim silence only while there is some", () => {
    expect(silenceTrim(waveform, {})).toEqual({ trimStartMs: 60, trimEndMs: 340 });
    expect(silenceTrim(waveform, { trimStartMs: 60, trimEndMs: 340 })).toBeNull();
    expect(silenceTrim(null, {})).toBeNull();
  });

  it("moves an end with the arrow keys", () => {
    const onTrim = vi.fn();
    const host = mount(
      <SoundWave waveform={waveform} playing={false} testId="wave" onTrim={onTrim} />,
    );
    const press = (edge: string, key: string) =>
      act(() => {
        host
          .querySelector(`[data-testid="wave-${edge}"]`)
          ?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
    press("start", "ArrowRight");
    expect(onTrim).toHaveBeenLastCalledWith({ trimStartMs: 5, trimEndMs: undefined });
    press("end", "ArrowLeft");
    expect(onTrim).toHaveBeenLastCalledWith({ trimStartMs: 0, trimEndMs: 415 });
  });
});
