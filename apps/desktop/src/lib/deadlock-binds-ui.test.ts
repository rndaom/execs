import { describe, expect, it } from "vitest";
import {
  cloneDeadlockBindsConfig,
  countManagedDeadlockBinds,
  DEADLOCK_BIND_ACTIONS,
  deadlockBindsConfigsEqual,
  effectiveActionBind,
  emptyDeadlockBindsConfig,
  findDeadlockActionConflicts,
  formatDeadlockKeyChord,
  hasQuickCastPressAndHoldConflict,
  toDeadlockKeyName,
  validateDeadlockConsoleCommand,
} from "./deadlock-binds-ui";

describe("deadlock-binds-ui", () => {
  it("resolves effective binds in override -> live -> default order", () => {
    const ability1 = DEADLOCK_BIND_ACTIONS.find((a) => a.id === "Ability1");
    if (!ability1) throw new Error("missing Ability1 action definition");
    const live = { actions: { Ability1: { key: "Q" } }, consoleBinds: {} };
    const draft = { actions: { Ability1: { key: "E", key2: "MOUSE5" } }, consoleBinds: {} };

    expect(effectiveActionBind(ability1, draft, live)).toEqual({ key: "E", key2: "MOUSE5" });
    expect(effectiveActionBind(ability1, emptyDeadlockBindsConfig(), live)).toEqual({ key: "Q" });
    expect(
      effectiveActionBind(ability1, emptyDeadlockBindsConfig(), emptyDeadlockBindsConfig()),
    ).toEqual({ key: "1" });
  });

  it("formats chords, detects same-context conflicts, and flags Press & Hold + Quick Cast", () => {
    expect(formatDeadlockKeyChord("1", "ALT")).toBe("Alt + 1");
    expect(formatDeadlockKeyChord("MOUSE4")).toBe("Mouse 4");
    expect(formatDeadlockKeyChord("NONE")).toBe("Not bound");
    expect(toDeadlockKeyName("rshift")).toBe("SHIFT");
    expect(toDeadlockKeyName("mouse5")).toBe("MOUSE5");

    const conflicts = findDeadlockActionConflicts(
      "Ability1",
      "R",
      undefined,
      emptyDeadlockBindsConfig(),
      emptyDeadlockBindsConfig(),
    );
    expect(conflicts.map((c) => c.id)).toContain("Reload");
    // Shop-only context should not conflict with gameplay bindings
    expect(conflicts.map((c) => c.id)).not.toContain("ShopBrowseBuilds");

    expect(
      hasQuickCastPressAndHoldConflict(
        { actions: {}, consoleBinds: {}, altCastMode: 0, abilityQuickCast1: 3 },
        emptyDeadlockBindsConfig(),
      ),
    ).toBe(true);
    expect(
      hasQuickCastPressAndHoldConflict(
        { actions: {}, consoleBinds: {}, altCastMode: 2, abilityQuickCast1: 3 },
        emptyDeadlockBindsConfig(),
      ),
    ).toBe(false);
  });

  it("counts, clones, compares configs and validates console commands", () => {
    const cfg = {
      actions: { Ability1: { key: "Q" } },
      abilityQuickCast1: 3,
      consoleBinds: { F8: "disconnect" },
    };
    expect(countManagedDeadlockBinds(cfg)).toBe(3);
    expect(deadlockBindsConfigsEqual(cfg, cloneDeadlockBindsConfig(cfg))).toBe(true);
    expect(validateDeadlockConsoleCommand("disconnect").problem).toBeNull();
    expect(validateDeadlockConsoleCommand("").problem).not.toBeNull();
    expect(validateDeadlockConsoleCommand("echo a\necho b").problem).not.toBeNull();
  });
});
