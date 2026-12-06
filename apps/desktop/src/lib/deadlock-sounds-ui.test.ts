import { describe, expect, it } from "vitest";
import {
  buildPreviewHitsoundWav,
  buildPreviewHitsoundWaveform,
  clampTrimRange,
  cloneHitsoundConfig,
  customHitsoundCount,
  DEADLOCK_HITSOUND_SLOTS,
  deadlockHitsoundsSummary,
  emptyHitsoundConfig,
  formatDb,
  formatMs,
  hitsoundConfigsEqual,
} from "./deadlock-sounds-ui";

describe("deadlock-sounds-ui", () => {
  it("covers all 7 shared Deadlock cues and formats summaries cleanly", () => {
    expect(DEADLOCK_HITSOUND_SLOTS.map((slot) => slot.kind)).toEqual([
      "body",
      "headshot",
      "kill",
      "death",
      "heavyMelee",
      "parry",
      "soulOrb",
    ]);

    const stock = emptyHitsoundConfig();
    expect(customHitsoundCount(stock)).toBe(0);
    expect(deadlockHitsoundsSummary(stock)).toContain("Browse GameBanana sound mods");

    const edited = {
      ...cloneHitsoundConfig(stock),
      heavyMelee: {
        source: { kind: "custom" as const, sha256: "a".repeat(64), name: "heavy.wav" },
        trimStartMs: 0,
        gainDb: 3,
        pitchPct: 110,
      },
      parry: {
        source: { kind: "custom" as const, sha256: "b".repeat(64), name: "parry.wav" },
        trimStartMs: 10,
        trimEndMs: 140,
        gainDb: -2,
        pitchPct: 95,
      },
    };
    expect(hitsoundConfigsEqual(stock, edited)).toBe(false);
    expect(hitsoundConfigsEqual(edited, cloneHitsoundConfig(edited))).toBe(true);
    expect(customHitsoundCount(edited)).toBe(2);
    expect(deadlockHitsoundsSummary(edited, "pak01_dir.vpk")).toBe("2 custom cues · pak01_dir.vpk");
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
    const wave = buildPreviewHitsoundWaveform("custom:sample");
    expect(wave.peaks.length).toBe(120);
    const wav = buildPreviewHitsoundWav({
      source: { kind: "custom", sha256: "a".repeat(64), name: "sample.wav" },
      trimStartMs: 0,
      gainDb: 0,
      pitchPct: 100,
    });
    expect(wav.byteLength).toBeGreaterThan(44);
    const header = new TextDecoder().decode(new Uint8Array(wav, 0, 4));
    expect(header).toBe("RIFF");
    expect(
      buildPreviewHitsoundWav({
        source: { kind: "stock" },
        trimStartMs: 0,
        gainDb: 0,
        pitchPct: 100,
      }).byteLength,
    ).toBe(0);
  });
});
