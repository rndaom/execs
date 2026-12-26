import { describe, expect, it } from "vitest";
import {
  classifyHpBarsOverlap,
  computeHpBarTicks,
  countHpBarGameinfoConvars,
  DEADLOCK_HPBAR_PRESETS,
  deadlockHpBarsSummary,
  EXECS_DEADLOCK_HPBARS_MOD_ID,
  hpBarApplyStatus,
  hpBarClipPath,
  hpBarConfigsEqual,
  matchingHpBarPresetId,
  moveModAbove,
  normalizeHexInput,
  stockHpBarConfig,
} from "./deadlock-hpbars-ui";

describe("deadlock-hpbars-ui", () => {
  it("normalizes valid 6-digit hex strings and rejects invalid values", () => {
    expect(normalizeHexInput("#ff3b4e")).toBe("#FF3B4E");
    expect(normalizeHexInput("4ea899")).toBe("#4EA899");
    expect(normalizeHexInput("#fff")).toBeNull();
    expect(normalizeHexInput("not-a-hex")).toBeNull();
  });

  it("matches starter presets and treats all disabled configs as equal Stock", () => {
    const stock = stockHpBarConfig();
    expect(matchingHpBarPresetId(stock)).toBe("stock");
    expect(
      hpBarConfigsEqual(stock, {
        ...stock,
        enabled: false,
        enemyColor: "#112233",
      }),
    ).toBe(true);

    const flatCleanPreset = DEADLOCK_HPBAR_PRESETS.find((p) => p.id === "flat-clean");
    if (!flatCleanPreset) throw new Error("expected flat-clean preset");
    const flatClean = flatCleanPreset.config;
    expect(matchingHpBarPresetId(flatClean)).toBe("flat-clean");
    expect(matchingHpBarPresetId({ ...flatClean, widthPct: 120 })).toBeNull();
    expect(deadlockHpBarsSummary(stock)).toBe("Stock");
    expect(deadlockHpBarsSummary(flatClean, "pak01_dir.vpk")).toBe(
      "Flat clean · 250 HP ticks · pak01_dir.vpk",
    );
  });

  it("keeps the jcStani style flat and tick-free", () => {
    const preset = DEADLOCK_HPBAR_PRESETS.find((p) => p.id === "jcstani");
    expect(preset?.config).toMatchObject({
      shape: "flat",
      flatFill: true,
      tickStyle: "hidden",
      borderPx: 0,
      hpValueMode: "always",
    });
  });

  it("counts emitted gameinfo.gi ConVars accurately and describes what apply writes", () => {
    const stock = stockHpBarConfig();
    expect(countHpBarGameinfoConvars(stock)).toBe(0);
    expect(hpBarApplyStatus(stock, stock)).toBe("Using stock Deadlock health bars.");

    const beveled = {
      ...stock,
      enabled: true,
      shape: "beveled" as const,
      tickAmount: 500,
      damageTrailSpeed: "fast" as const,
    };
    expect(countHpBarGameinfoConvars(beveled)).toBe(5);
    expect(countHpBarGameinfoConvars({ ...stock, enabled: true, hpValueMode: "hidden" })).toBe(2);
    expect(hpBarApplyStatus(beveled, stock)).toContain("styles + shape masks");
    expect(hpBarApplyStatus(beveled, stock)).toContain("5 gameinfo.gi ConVars");
    expect(hpBarApplyStatus(stock, beveled)).toContain("restores Valve defaults");
  });

  it("computes tick marks for early vs late HP pools and clip-paths for vector shapes", () => {
    expect(computeHpBarTicks(900, 250, "full")).toHaveLength(3);
    const lateTicks = computeHpBarTicks(3200, 250, "stock");
    expect(lateTicks).toHaveLength(12);
    expect(lateTicks.filter((t) => t.major)).toHaveLength(3);
    expect(computeHpBarTicks(900, 0, "full")).toHaveLength(0);
    expect(computeHpBarTicks(900, 250, "hidden")).toHaveLength(0);

    expect(hpBarClipPath("beveled")).toContain("polygon(");
    expect(hpBarClipPath("slanted")).toContain("polygon(");
    expect(hpBarClipPath("flat")).toBeUndefined();
    expect(hpBarClipPath("rounded")).toBeUndefined();
  });

  it("classifies winning vs hidden HP bar overlaps and computes one-click reorder", () => {
    expect(classifyHpBarsOverlap([])).toBeNull();

    const winning = classifyHpBarsOverlap([
      {
        winnerId: EXECS_DEADLOCK_HPBARS_MOD_ID,
        winnerName: "execs HP Bars",
        winnerSlot: 1,
        loserId: "qol-lock",
        loserName: "QOL Lock",
        loserSlot: 2,
        sharedCount: 1,
        samplePaths: ["panorama/styles/unit_status_v2.vcss_c"],
      },
    ]);
    expect(winning).toEqual({
      kind: "overriding",
      loserNames: ["QOL Lock"],
      hpBarsSlot: 1,
    });

    const hidden = classifyHpBarsOverlap([
      {
        winnerId: "qol-lock",
        winnerName: "QOL Lock",
        winnerSlot: 1,
        loserId: EXECS_DEADLOCK_HPBARS_MOD_ID,
        loserName: "execs HP Bars",
        loserSlot: 3,
        sharedCount: 1,
        samplePaths: ["panorama/styles/unit_status_v2.vcss_c"],
      },
    ]);
    expect(hidden).toEqual({
      kind: "hidden",
      winnerId: "qol-lock",
      winnerName: "QOL Lock",
      winnerSlot: 1,
      hpBarsSlot: 3,
    });

    expect(
      moveModAbove(
        ["qol-lock", "other-mod", EXECS_DEADLOCK_HPBARS_MOD_ID],
        EXECS_DEADLOCK_HPBARS_MOD_ID,
        "qol-lock",
      ),
    ).toEqual([EXECS_DEADLOCK_HPBARS_MOD_ID, "qol-lock", "other-mod"]);
  });
});
