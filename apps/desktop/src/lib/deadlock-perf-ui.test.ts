import { describe, expect, it } from "vitest";
import type { DeadlockPerfConfig } from "./bridge";
import {
  DEADLOCK_PREVIEW_SPECS,
  perfChange,
  perfChanged,
  perfFromParts,
  perfGiven,
  perfParts,
  perfValue,
  withoutPerfImport,
  withPerfImport,
  withPerfPreset,
  withPerfValue,
} from "./deadlock-perf-ui";

describe("deadlock-perf-ui", () => {
  it("wires real captured image and video assets with no pending placeholders", () => {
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

describe("the Graphics panel's values", () => {
  const config: DeadlockPerfConfig = {
    preset: "competitive",
    overrides: { shadowQuality: 3, aspectRatio: 2.15 },
    mods: {
      soundUpdateCap: false,
      particlePruning: "standard",
      brighterLighting: true,
      lowDetailMap: false,
    },
    extraConvars: { some_convar: "1" },
  };

  it("knows what the Competitive presets decide", () => {
    expect(perfGiven("competitive", "shadowQuality")).toBe(1);
    expect(perfGiven("competitive", "upscaling")).toBe(0);
    expect(perfGiven("competitive", "fpsMax")).toBe(1000);
    expect(perfGiven("competitive", "clothSimulation")).toBe(true);
    expect(perfGiven("competitive_plus", "clothSimulation")).toBe(false);
    expect(perfGiven("competitive_plus", "skipUnchangedEntityCallbacks")).toBe(true);
    expect(perfGiven("competitive_plus", "cacheHudLayers")).toBe(true);
  });

  it("takes the player's value, then the preset's, then the game's", () => {
    const live = { shadowQuality: 0, dlssPreset: 10 };
    expect(perfValue(config, live, "shadowQuality")).toBe(3);
    expect(perfValue({ ...config, overrides: {} }, live, "shadowQuality")).toBe(1);
    expect(perfValue({ preset: "stock", overrides: {} }, live, "shadowQuality")).toBe(0);
    expect(perfValue(config, live, "dlssPreset")).toBe(10);
    expect(perfGiven("stock", "clothSimulation")).toBe(true);
    expect(perfGiven("stock", "shadowQuality")).toBeNull();
  });

  it("keeps a value only where it says something the preset doesn't", () => {
    expect(withPerfValue(config, "shadowQuality", 1).overrides).toEqual({ aspectRatio: 2.15 });
    expect(withPerfValue(config, "shadowQuality", null).overrides).toEqual({ aspectRatio: 2.15 });
    const own: DeadlockPerfConfig = { preset: "stock", overrides: {} };
    expect(withPerfValue(own, "upscaling", 0).overrides).toEqual({ upscaling: 0 });
  });

  it("leaves the settings of other panels alone when the preset changes", () => {
    expect(perfChanged(config)).toEqual(["shadowQuality"]);
    expect(withPerfPreset(config, "stock")).toEqual({
      ...config,
      preset: "stock",
      overrides: { aspectRatio: 2.15 },
    });
  });

  it("adds an import to what is there", () => {
    expect(withPerfImport(config, { fogQuality: 1 }, { other_convar: "2" })).toMatchObject({
      overrides: { shadowQuality: 3, aspectRatio: 2.15, fogQuality: 1 },
      extraConvars: { some_convar: "1", other_convar: "2" },
    });
  });

  it("takes only an import back", () => {
    const patch = { shadowQuality: 0, fogQuality: 1 };
    const extra = { some_convar: "2", other_convar: "2" };
    const later = withPerfValue(withPerfImport(config, patch, extra), "antialiasing", 1);
    expect(withoutPerfImport(later, config, patch, extra)).toEqual({
      ...config,
      overrides: { ...config.overrides, antialiasing: 1 },
    });
  });

  it("leaves what was changed again after an import", () => {
    const patch = { shadowQuality: 0, fogQuality: 1 };
    const extra = { Some_Convar: "2", Other_Convar: "2" };
    const imported = withPerfImport(config, patch, extra);
    const later = {
      ...withPerfValue(imported, "shadowQuality", 2),
      extraConvars: { ...imported.extraConvars, other_convar: "3" },
    };
    expect(withoutPerfImport(later, config, patch, extra)).toEqual({
      ...config,
      overrides: { ...config.overrides, shadowQuality: 2 },
      extraConvars: { some_convar: "1", other_convar: "3" },
    });
  });

  it("knows a ConVar in capitals as the same one", () => {
    const own = { ...config, extraConvars: { Some_Convar: "1" } };
    expect(withPerfImport(own, {}, { some_convar: "2" }).extraConvars).toEqual({
      some_convar: "2",
    });
  });

  it("splits into parts and back, and names a change after its part", () => {
    expect(perfFromParts(perfParts(config))).toEqual(config);
    expect(perfChange(config, withPerfValue(config, "shadowQuality", 0))).toBe("Shadows");
    expect(perfChange(config, { ...config, extraConvars: {} })).toBe("some_convar");
    expect(perfChange(config, { ...config, preset: "stock" })).toBe("graphics preset");
    expect(perfChange(config, { ...config, overrides: {} })).toBe("graphics changes");
  });
});
