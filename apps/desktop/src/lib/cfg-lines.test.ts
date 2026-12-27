import { describe, expect, it } from "vitest";
import { allCfgLines, cfgLines, unsetCvars, withoutLines } from "./cfg-lines";
import { defaultGameplay, parseCvarMap, serializeGameplay } from "./gameplay-ui";

describe("lines of the managed cfg", () => {
  it("knows which cvars of a scope have one", () => {
    const lines = cfgLines("VIEWMODEL_FOV 70 // mine\nsensitivity 2\n", "viewmodels");
    expect(lines).toEqual({ viewmodel_fov: true });
    expect(unsetCvars(lines, "viewmodels")).not.toContain("viewmodel_fov");
    expect(unsetCvars(allCfgLines("sounds"), "sounds")).toEqual([]);
  });

  it("leaves lines out unless the value would be another one without them", () => {
    const text = serializeGameplay({
      ...defaultGameplay(),
      viewmodel_fov: 60,
      cl_crosshair_file: "",
    });
    const without = (inherited: Record<string, string>) =>
      parseCvarMap(withoutLines(text, ["viewmodel_fov", "cl_crosshair_file"], () => inherited));
    expect(without({ viewmodel_fov: "60" })).not.toHaveProperty("viewmodel_fov");
    expect(without({ viewmodel_fov: "60" })).not.toHaveProperty("cl_crosshair_file");
    expect(without({ viewmodel_fov: "60" })).toHaveProperty("cl_crosshair_scale");
    // TF2 saved the value tried in between.
    expect(without({ viewmodel_fov: "90" }).viewmodel_fov).toBe("60");
  });
});
