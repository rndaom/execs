import { describe, expect, it } from "vitest";
import {
  CASUAL_ADDON_PREVIEWS,
  COMFIG_MODULE_PREVIEWS,
  COMFIG_PRESET_PREVIEWS,
} from "./tf2-previews";
import { presetComparePair } from "./tf2-previews-math";

describe("tf2-previews catalog", () => {
  it("compares the preset in use with the one looked at", () => {
    expect(presetComparePair("medium", "high")).toEqual({ left: "medium", right: "high" });
    expect(presetComparePair("medium", "medium")).toEqual({ left: "ultra", right: "medium" });
    expect(presetComparePair("ultra", "ultra")).toEqual({ left: "low", right: "ultra" });
    // Without a picture of its own, the one in use can't be compared.
    expect(presetComparePair("stock", "stock")).toEqual({ left: "low", right: "ultra" });
    expect(presetComparePair("none", "low")).toEqual({ left: "ultra", right: "low" });
  });

  it("registers real capture assets for Comfig, Combat feedback and Casual addons", () => {
    expect(Object.keys(COMFIG_PRESET_PREVIEWS)).toEqual(["ultra", "high", "medium", "low"]);
    expect(Object.keys(COMFIG_MODULE_PREVIEWS)).toContain("shadows");
    expect(Object.keys(COMFIG_MODULE_PREVIEWS)).toContain("phong");
    expect(Object.keys(COMFIG_MODULE_PREVIEWS)).toContain("water");
    expect(Object.keys(CASUAL_ADDON_PREVIEWS)).toHaveLength(4);
  });
});
