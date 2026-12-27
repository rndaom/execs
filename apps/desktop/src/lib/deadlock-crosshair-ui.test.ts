import { describe, expect, it } from "vitest";
import {
  DEADLOCK_CROSSHAIR_PRESETS,
  deadlockCrosshairConfigsEqual,
  encodeDeadlockCrosshairCode,
  matchingCrosshairPresetId,
  parseDeadlockCrosshairInput,
} from "./deadlock-crosshair-ui";

describe("deadlock-crosshair-ui", () => {
  it("round-trips share codes cleanly and matches starter presets", () => {
    for (const preset of DEADLOCK_CROSSHAIR_PRESETS) {
      expect(matchingCrosshairPresetId(preset.config)).toBe(preset.id);
      if (preset.config.enabled) {
        const code = encodeDeadlockCrosshairCode(preset.config);
        expect(code.startsWith("DLX1:")).toBe(true);
        const parsed = parseDeadlockCrosshairInput(code);
        expect(parsed).not.toBeNull();
        if (parsed) {
          expect(deadlockCrosshairConfigsEqual(parsed, preset.config)).toBe(true);
        }
      }
    }
  });

  it("parses pasted citadel_hero_settings.lst blocks and console convars", () => {
    const kv3Snippet = `
      crosshair_pip_gap_static = "true"
      crosshair_pip_width = "3"
      crosshair_pip_height = "10"
      crosshair_pip_gap = "-2"
      crosshair_pip_opacity = "1"
      crosshair_dot_size = "0"
      crosshair_dot_opacity = "0"
      crosshair_color_r = "60"
      crosshair_color_g = "242"
      crosshair_color_b = "255"
    `;
    const parsedKv3 = parseDeadlockCrosshairInput(kv3Snippet);
    expect(parsedKv3).not.toBeNull();
    expect(parsedKv3?.pipGapStatic).toBe(true);
    expect(parsedKv3?.pipWidth).toBe(3);
    expect(parsedKv3?.pipHeight).toBe(10);
    expect(parsedKv3?.pipGap).toBe(-2);
    expect(parsedKv3?.pipOpacityPct).toBe(100);
    expect(parsedKv3?.dotSize).toBe(0);
    expect(parsedKv3?.color).toBe("#3CF2FF");

    const convarSnippet = `
      citadel_crosshair_pip_width 4
      citadel_crosshair_hit_marker_duration 0
      citadel_crosshair_color_r 0
      citadel_crosshair_color_g 255
      citadel_crosshair_color_b 156
    `;
    const parsedCvars = parseDeadlockCrosshairInput(convarSnippet);
    expect(parsedCvars?.pipWidth).toBe(4);
    expect(parsedCvars?.hitMarkerDurationMs).toBe(0);
    expect(parsedCvars?.color).toBe("#00FF9C");

    expect(parseDeadlockCrosshairInput("not a crosshair code")).toBeNull();
    expect(parseDeadlockCrosshairInput("DLX1:bad")).toBeNull();
  });
});
