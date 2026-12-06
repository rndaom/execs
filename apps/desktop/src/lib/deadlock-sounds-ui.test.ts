import { describe, expect, it } from "vitest";
import {
  buildPreviewHitsoundWav,
  buildPreviewHitsoundWaveform,
  clampTrimRange,
  customHitsoundCount,
  deadlockHitsoundsSummary,
  emptyHitsoundConfig,
  formatDb,
  formatMs,
  hitsoundConfigsEqual,
} from "./deadlock-sounds-ui";

describe("deadlock-sounds-ui", () => {
  it("compares configs and formats summary cleanly", () => {
    const stock = emptyHitsoundConfig();
    expect(customHitsoundCount(stock)).toBe(0);
    expect(deadlockHitsoundsSummary(stock)).toBe("Stock Deadlock sounds");

    const edited = {
      ...stock,
      body: {
        source: { kind: "preset" as const, id: "crisp-tick" },
        trimStartMs: 0,
        gainDb: 3,
        pitchPct: 110,
      },
    };
    expect(hitsoundConfigsEqual(stock, edited)).toBe(false);
    expect(customHitsoundCount(edited)).toBe(1);
    expect(deadlockHitsoundsSummary(edited, "pak01_dir.vpk")).toBe("1 custom slot · pak01_dir.vpk");
    expect(formatDb(6)).toBe("+6 dB");
    expect(formatDb(-3)).toBe("-3 dB");
    expect(formatMs(140)).toBe("140 ms");
    expect(formatMs(1250)).toBe("1.25 s");
  });

  it("clamps trim bounds to at least 10 ms and clears end at full length", () => {
    expect(clampTrimRange(-10, 500, 200)).toEqual({ trimStartMs: 0, trimEndMs: undefined });
    expect(clampTrimRange(195, 200, 200)).toEqual({ trimStartMs: 190, trimEndMs: undefined });
    expect(clampTrimRange(20, 24, 200)).toEqual({ trimStartMs: 20, trimEndMs: 30 });
  });

  it("builds deterministic preview waveform and playable RIFF WAV", () => {
    const wave = buildPreviewHitsoundWaveform("preset:crisp-tick");
    expect(wave.peaks.length).toBe(120);
    const wav = buildPreviewHitsoundWav({
      source: { kind: "preset", id: "crisp-tick" },
      trimStartMs: 0,
      gainDb: 0,
      pitchPct: 100,
    });
    expect(wav.byteLength).toBeGreaterThan(44);
    const header = new TextDecoder().decode(new Uint8Array(wav, 0, 4));
    expect(header).toBe("RIFF");
  });
});
