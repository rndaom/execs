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
  gameplayChange,
  HP_BAR_KEYS,
  PAGE_KEYS,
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
});
