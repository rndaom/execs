import { describe, expect, it } from "vitest";
import {
  COMFIG_MODULES,
  COMFIG_PRESETS,
  comfigModuleById,
  comfigPresetLabel,
  oldComfigPresetMessage,
} from "./comfig-catalog";
import {
  addonsFromFilePaths,
  canUseTransparentViewmodels,
  comfigUpdateAvailable,
  defaultComfigState,
  inferComfigState,
  setModuleLevel,
  toggleComfigAddon,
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
  it("toggles official addons", () => {
    expect(toggleComfigAddon([], "no-tutorial")).toEqual(["no-tutorial"]);
    expect(toggleComfigAddon(["no-tutorial"], "no-tutorial")).toEqual([]);
    expect(toggleComfigAddon(["no-tutorial"], "lowmem")).toEqual(["no-tutorial", "lowmem"]);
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
  it("has snapshot_buffer and texture_quality", () => {
    const ids = COMFIG_MODULES.map((module) => module.id);
    expect(ids).toContain("snapshot_buffer");
    expect(ids).toContain("texture_quality");
    expect(comfigModuleById("snapshot_buffer")?.levels).toContain("auto");
    expect(comfigModuleById("texture_quality")?.levels).toContain("high");
    // mastercomfig has no `voice` module and ignores it without a word.
    expect(ids).toContain("voice_chat");
    expect(ids).not.toContain("voice");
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
