import { describe, expect, it } from "vitest";
import {
  CAMERA_KEYS,
  cameraOf,
  cloneDeadlockGameplayConfig,
  countManagedGameplayFields,
  DEADLOCK_GAMEPLAY_DEFAULTS,
  DEADLOCK_GAMEPLAY_KEYS,
  effectiveGameplayValue,
  emptyDeadlockGameplayConfig,
  formatGameplayFloat,
  gameplayChange,
  HP_BAR_KEYS,
  PAGE_KEYS,
  parseBoundedFloat,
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

  it("copies and counts only what is set", () => {
    const config = { mouseSensitivity: 1.5, speedometerEnabled: true, cameraFov: undefined };
    expect(countManagedGameplayFields(emptyDeadlockGameplayConfig())).toBe(0);
    expect(countManagedGameplayFields(config)).toBe(2);
    expect(Object.keys(cloneDeadlockGameplayConfig(config)).sort()).toEqual([
      "mouseSensitivity",
      "speedometerEnabled",
    ]);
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

describe("where the settings are", () => {
  it("has each in one place", () => {
    const placed = [...PAGE_KEYS, ...CAMERA_KEYS, ...HP_BAR_KEYS];
    expect([...placed].sort()).toEqual([...DEADLOCK_GAMEPLAY_KEYS].sort());
  });

  it("names a change after its setting", () => {
    expect(gameplayChange({}, { autoFire: true })).toBe("Auto-fire");
    expect(gameplayChange({ autoFire: true, invertY: true }, {})).toBe("Gameplay changes");
  });

  it("gives the scene the camera of the game", () => {
    expect(
      cameraOf({}, { preset: "stock", overrides: { aspectRatio: 2.35 } }, { cameraFov: 100 }),
    ).toEqual({ fov: 100, aspect: 2.35 });
  });
});
