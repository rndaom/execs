import { describe, expect, it } from "vitest";
import {
  COMFIG_MODULES,
  COMFIG_PRESETS,
  comfigLevelName,
  comfigPresetLabel,
  comfigPresetLevel,
  oldComfigPresetMessage,
} from "./comfig-catalog";
import {
  addonsFromFilePaths,
  canUseTransparentViewmodels,
  comfigReleaseView,
  comfigUpdateAvailable,
  defaultComfigState,
  inferComfigState,
  setModuleLevel,
} from "./comfig-ui";

describe("comfig module overrides", () => {
  it("offers only a newer stable release as an update", () => {
    expect(comfigUpdateAvailable("9.99.9", "9.100.1")).toBe(true);
    expect(comfigUpdateAvailable("9.100.1", "9.100.1")).toBe(false);
    expect(comfigUpdateAvailable("9.101.0", "9.100.1")).toBe(false);
    expect(comfigUpdateAvailable("custom", "9.100.1")).toBe(false);
  });
  it("clears a module override when the level is empty", () => {
    expect(setModuleLevel({ texture_quality: "high" }, "texture_quality", "")).toEqual({});
    expect(setModuleLevel({}, "shadows", "off")).toEqual({ shadows: "off" });
  });
});

describe("comfig addons", () => {
  it("allows the transparent addon only in a Comfig profile", () => {
    expect(canUseTransparentViewmodels("comfig")).toBe(true);
    expect(canUseTransparentViewmodels("vanilla")).toBe(false);
    expect(canUseTransparentViewmodels(null)).toBe(false);
  });

  it("reads addon stems from manifest paths", () => {
    expect(
      addonsFromFilePaths([
        "tf/custom/mastercomfig-base.vpk",
        "tf/custom/mastercomfig-addon-no-tutorial.vpk",
        "tf/custom/other.vpk",
      ]),
    ).toEqual(["no-tutorial"]);
  });

  it("starts from an empty default state", () => {
    expect(defaultComfigState()).toEqual({
      preset: "medium",
      modules: {},
      addons: [],
    });
    expect(
      inferComfigState({
        id: "p1",
        name: "Main",
        launchOptions: "",
        layer: "comfig",
        files: [
          {
            path: "tf/custom/mastercomfig-addon-flat-mouse.vpk",
            sha256: "a",
            storage: "exclusive",
          },
        ],
      }).addons,
    ).toEqual(["flat-mouse"]);
  });
});

describe("comfig catalog", () => {
  it("has the modules and levels mastercomfig knows", () => {
    const levels = (id: string) => COMFIG_MODULES.find((module) => module.id === id)?.levels;
    expect(levels("snapshot_buffer")).toContain("auto");
    expect(levels("texture_quality")).toContain("high");
    // mastercomfig has no `voice` module and ignores it without a word.
    expect(levels("voice_chat")).toBeDefined();
    expect(levels("voice")).toBeUndefined();
  });

  it("names each module once and gives it only levels it has", () => {
    expect(new Set(COMFIG_MODULES.map((module) => module.id)).size).toBe(COMFIG_MODULES.length);
    for (const preset of ["ultra", "high", "medium", "low"] as const) {
      for (const module of COMFIG_MODULES) {
        const level = comfigPresetLevel(preset, module.id);
        if (level !== null) expect(module.levels).toContain(level);
      }
      expect(comfigPresetLevel(preset, "shadows")).not.toBeNull();
    }
    expect(comfigPresetLevel("medium", "water")).toBe("medium");
    expect(comfigPresetLevel("medium", "fpscap")).toBeNull();
    expect(comfigPresetLevel("none", "water")).toBeNull();
  });

  it("writes levels the way they are read", () => {
    expect(comfigLevelName("very_low")).toBe("Very low");
    expect(comfigLevelName("msaa_4x")).toBe("MSAA 4x");
    expect(comfigLevelName("1.0Mbps")).toBe("1.0 Mbps");
    expect(comfigLevelName("144")).toBe("144");
  });
});

describe("comfigReleaseView", () => {
  const view = (update: Partial<Parameters<typeof comfigReleaseView>[0]>) =>
    comfigReleaseView({
      installed: "9.100.0",
      packagesInstalled: true,
      latest: "9.100.0",
      error: null,
      ...update,
    });
  it("offers an action only when there is something to get", () => {
    expect(view({})).toEqual({ status: "Up to date.", action: null });
    expect(view({ latest: "9.100.1" }).action?.label).toBe("Update to 9.100.1");
    expect(view({ latest: null }).action).toBeNull();
    expect(view({ latest: null, error: "Offline" })).toEqual({ status: "Offline", action: null });
    expect(view({ installed: null }).action?.label).toBe("Update to 9.100.0");
    expect(view({ packagesInstalled: false, latest: null }).action?.label).toBe("Install packages");
  });
});

describe("comfig preset catalog", () => {
  it("offers only current mastercomfig presets", () => {
    expect(COMFIG_PRESETS.map((preset) => preset.id)).toEqual([
      "ultra",
      "high",
      "medium",
      "low",
      "none",
    ]);
    expect(comfigPresetLabel("none")).toBe("Custom");
  });

  it("explains older saved preset values without offering them anew", () => {
    expect(comfigPresetLabel("medium_high")).toBe("Medium high");
    expect(oldComfigPresetMessage("medium_high")).toContain("no longer supports");
    expect(oldComfigPresetMessage("very_low")).toContain("Destitute");
    expect(oldComfigPresetMessage("medium")).toBeNull();
  });
});
