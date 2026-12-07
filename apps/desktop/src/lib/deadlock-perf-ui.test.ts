import { describe, expect, it } from "vitest";
import type { DeadlockPerfConfig } from "./bridge";
import {
  DEADLOCK_FOV_PREVIEW_SRC,
  DEADLOCK_PREVIEW_SPECS,
  diffFromPresetCount,
  estimatedHorizontalFov,
  fovZoomScale,
  horizontalGainPct,
  isSettingOverridden,
  perfConfigsEqual,
  resolveDeadlockPerf,
  setPerfOverride,
  stockFrameWidthPct,
  tabOverrideCount,
} from "./deadlock-perf-ui";

describe("deadlock-perf-ui", () => {
  it("resolves Competitive and Competitive+ defaults and strips matching overrides", () => {
    const comp = resolveDeadlockPerf({ preset: "competitive", overrides: {} });
    expect(comp.shadowQuality).toBe(1);
    expect(comp.upscaling).toBe(0);
    expect(comp.fpsMax).toBe(1000);
    expect(comp.clothSimulation).toBe(true);

    const plus = resolveDeadlockPerf({ preset: "competitive_plus", overrides: {} });
    expect(plus.skipUnchangedEntityCallbacks).toBe(true);
    expect(plus.clothSimulation).toBe(false);
    expect(plus.cacheHudLayers).toBe(true);

    const modified = setPerfOverride(
      { preset: "competitive_plus", overrides: {} },
      "shadowQuality",
      2,
    );
    expect(isSettingOverridden(modified, "shadowQuality")).toBe(true);
    expect(diffFromPresetCount(modified)).toBe(1);

    const reset = setPerfOverride(modified, "shadowQuality", 1);
    expect(diffFromPresetCount(reset)).toBe(0);
    expect(perfConfigsEqual(reset, { preset: "competitive_plus", overrides: {} })).toBe(true);
  });

  it("computes FOV overlay frame width, zoom scale, horizontal gain, and horizontal FOV", () => {
    expect(stockFrameWidthPct(0)).toBeCloseTo(100, 1);
    expect(horizontalGainPct(0)).toBe(0);
    expect(estimatedHorizontalFov(0)).toBe(106);
    expect(fovZoomScale(0)).toBeCloseTo(2.6 / (16 / 9), 2);

    expect(stockFrameWidthPct(2.15)).toBeCloseTo(82.69, 1);
    expect(horizontalGainPct(2.15)).toBe(21);
    expect(estimatedHorizontalFov(2.15)).toBe(116);
    expect(estimatedHorizontalFov(2.6)).toBe(126);
    expect(fovZoomScale(2.15)).toBeCloseTo(2.6 / 2.15, 2);
    expect(fovZoomScale(2.6)).toBeCloseTo(1, 3);
  });

  it("counts overrides per sub-tab", () => {
    let cfg: DeadlockPerfConfig = { preset: "competitive_plus", overrides: {} };
    expect(tabOverrideCount(cfg, "overview")).toBe(0);
    expect(tabOverrideCount(cfg, "visuals")).toBe(0);
    expect(tabOverrideCount(cfg, "engine")).toBe(0);

    cfg = setPerfOverride(cfg, "aspectRatio", 2.15);
    cfg = setPerfOverride(cfg, "shadowQuality", 2);
    cfg = setPerfOverride(cfg, "clothSimulation", true);
    expect(tabOverrideCount(cfg, "overview")).toBe(1);
    expect(tabOverrideCount(cfg, "visuals")).toBe(1);
    expect(tabOverrideCount(cfg, "engine")).toBe(1);
  });

  it("wires real captured image and video assets with no pending placeholders", () => {
    expect(DEADLOCK_FOV_PREVIEW_SRC.length).toBeGreaterThan(0);
    const specs = Object.values(DEADLOCK_PREVIEW_SPECS);
    expect(specs.length).toBeGreaterThanOrEqual(7);
    for (const spec of specs) {
      expect(spec.media.kind).not.toBe("pending");
      if (spec.media.kind === "image" || spec.media.kind === "video") {
        expect(spec.media.beforeSrc.length).toBeGreaterThan(0);
        expect(spec.media.afterSrc.length).toBeGreaterThan(0);
      }
      if (spec.media.kind === "video") {
        expect(spec.media.posterBefore?.length ?? 0).toBeGreaterThan(0);
        expect(spec.media.posterAfter?.length ?? 0).toBeGreaterThan(0);
      }
    }
  });
});
