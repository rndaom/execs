import { describe, expect, it } from "vitest";
import {
  clearGameplayField,
  cloneDeadlockGameplayConfig,
  countManagedGameplayFields,
  DEADLOCK_GAMEPLAY_DEFAULTS,
  deadlockGameplayConfigsEqual,
  effectiveGameplayValue,
  emptyDeadlockGameplayConfig,
  formatGameplayFloat,
  parseBoundedFloat,
  setGameplayField,
} from "./deadlock-gameplay-ui";

describe("deadlock-gameplay-ui", () => {
  it("resolves effective values in override -> live -> default order", () => {
    const empty = emptyDeadlockGameplayConfig();
    const live = { cameraFov: 100, mouseSensitivity: 1.8 };
    const draft = { cameraFov: 105 };

    expect(effectiveGameplayValue(draft, live, "cameraFov")).toBe(105);
    expect(effectiveGameplayValue(draft, live, "mouseSensitivity")).toBe(1.8);
    expect(effectiveGameplayValue(empty, {}, "cameraFov")).toBe(
      DEADLOCK_GAMEPLAY_DEFAULTS.cameraFov,
    );
  });

  it("sets, clears, clones, counts, and compares overrides cleanly", () => {
    let cfg = emptyDeadlockGameplayConfig();
    expect(countManagedGameplayFields(cfg)).toBe(0);

    cfg = setGameplayField(cfg, "mouseSensitivity", 1.5);
    cfg = setGameplayField(cfg, "speedometerEnabled", true);
    expect(countManagedGameplayFields(cfg)).toBe(2);

    const cloned = cloneDeadlockGameplayConfig(cfg);
    expect(deadlockGameplayConfigsEqual(cfg, cloned)).toBe(true);

    const cleared = clearGameplayField(cfg, "mouseSensitivity");
    expect(countManagedGameplayFields(cleared)).toBe(1);
    expect(deadlockGameplayConfigsEqual(cfg, cleared)).toBe(false);
    expect(cleared.mouseSensitivity).toBeUndefined();
    expect(cleared.speedometerEnabled).toBe(true);
  });

  it("parses and clamps bounded float inputs", () => {
    expect(parseBoundedFloat("1.25", 0.05, 20)).toBe(1.25);
    expect(parseBoundedFloat("99", 0.05, 20)).toBe(20);
    expect(parseBoundedFloat("0", 0.05, 20)).toBe(0.05);
    expect(parseBoundedFloat("", 0.05, 20)).toBeNull();
    expect(parseBoundedFloat("abc", 0.05, 20)).toBeNull();
    expect(formatGameplayFloat(1.2500001)).toBe("1.25");
  });
});
