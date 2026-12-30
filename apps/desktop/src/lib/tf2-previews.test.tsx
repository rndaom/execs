import { describe, expect, it } from "vitest";
import {
  CASUAL_ADDON_PREVIEWS,
  COMFIG_MODULE_PREVIEWS,
  COMFIG_PRESET_PREVIEWS,
} from "./tf2-previews";

describe("tf2-previews catalog", () => {
  it("registers real capture assets for Comfig, Combat feedback and Casual addons", () => {
    expect(Object.keys(COMFIG_PRESET_PREVIEWS)).toEqual(["ultra", "high", "medium", "low"]);
    expect(Object.keys(COMFIG_MODULE_PREVIEWS)).toContain("shadows");
    expect(Object.keys(COMFIG_MODULE_PREVIEWS)).toContain("phong");
    expect(Object.keys(COMFIG_MODULE_PREVIEWS)).toContain("water");
    expect(Object.keys(CASUAL_ADDON_PREVIEWS)).toHaveLength(4);
  });
});
