import { describe, expect, it } from "vitest";
import { createPreviewApi } from "./preview-bridge";

describe("moving the preview profile to and from mastercomfig", () => {
  it("moves the cfgs, follows their execs and takes it back", async () => {
    const api = createPreviewApi("home");
    const before = await api.getActiveProfileDetail();
    const left = await api.leaveComfig();
    expect(left.detail.layer).toBe("vanilla");
    expect(left.restorePoint.label).toBe("Before leaving mastercomfig");
    expect(left.detail.files.map((file) => file.path)).toContain("tf/cfg/autoexec.cfg");
    expect((await api.readProfileFile("tf/cfg/autoexec.cfg")).text).toContain("exec execs_binds ");
    expect((await api.getComfigState())?.supportedLoader).toBe(false);
    await expect(api.leaveComfig()).rejects.toThrow("doesn't use mastercomfig");

    expect(await api.undoComfigMove(left)).toEqual(before);
  });

  it("refuses Undo once a cfg changed, but not after another preset", async () => {
    const api = createPreviewApi("settings-comfig-vanilla");
    const first = await api.moveToComfig("high");
    expect(first.detail.layer).toBe("comfig");
    expect((await api.getComfigState())?.preset).toBe("high");
    await api.setComfigPreset("ultra");
    expect((await api.undoComfigMove(first)).layer).toBe("vanilla");

    const again = await api.moveToComfig("low");
    await api.writeManagedCfg(
      "tf/cfg/overrides/execs_binds.cfg",
      "bind w +back\n",
      again.detail.id,
    );
    const { points } = await api.listRestorePoints();
    expect(points.map((point) => [point.id, point.automatic])).toEqual([
      [again.restorePoint.id, true],
    ]);
    await expect(api.undoComfigMove(again)).rejects.toMatchObject({ code: "ProfileChanged" });
  });
});
