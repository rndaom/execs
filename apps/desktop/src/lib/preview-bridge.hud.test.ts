import { describe, expect, it } from "vitest";
import { createPreviewApi } from "./preview-bridge";

describe("the copies the preview keeps of a HUD", () => {
  const kept = async (api: ReturnType<typeof createPreviewApi>) =>
    (await api.getHudBackups()).backups.map((copy) => copy.id);

  it("leaves one copy of an edited HUD that can be downloaded, and none again when it was put back", async () => {
    const api = createPreviewApi("home");
    const before = await kept(api);
    await api.returnToStockHud();
    const after = await kept(api);
    expect(after).toEqual(["live/edited/m0rehud", ...before]);

    const { backups } = await api.getHudBackups();
    await api.installHudBackup(backups[0].id, backups[0].revision);
    await api.returnToStockHud();
    expect(await kept(api)).toEqual(after);
  });

  it("keeps the saved files too when options were set", async () => {
    const api = createPreviewApi("home");
    const detail = await api.getActiveProfileDetail();
    await api.applyHudOptions({ crosshair: "true" }, detail?.id ?? "", "m0rehud");
    await api.returnToStockHud();
    const copies = (await kept(api)).filter((id) => id.endsWith("m0rehud"));
    expect(copies.sort()).toEqual(["library/preview/m0rehud", "live/edited/m0rehud"]);

    const copy = await api.getReplacedHud();
    if (copy.kind !== "copy") throw new Error(copy.kind);
    expect(copy.id).toBe("live/edited/m0rehud");
    expect(copy.was.optionFiles?.id).toBe("library/preview/m0rehud");
    const back = await api.installHudBackup(copy.id, copy.revision, copy.was);
    expect(back.hud).toMatchObject({ id: "m0rehud", options: { crosshair: "true" } });
    expect(await api.getReplacedHud()).toEqual({ kind: "stock" });
  });

  it("names the HUD the last change replaced", async () => {
    const api = createPreviewApi("home");
    await expect(api.getReplacedHud()).rejects.toMatchObject({ code: "ReplacedHudUnknown" });
    await api.returnToStockHud();
    const edited = await api.getReplacedHud();
    expect(edited).toMatchObject({ id: "live/edited/m0rehud", was: { optionFiles: null } });
    // This one can be downloaded again as it is.
    await api.installHud("7hud");
    expect(await api.getReplacedHud()).toEqual({ kind: "stock" });
    await api.returnToStockHud();
    expect(await api.getReplacedHud()).toEqual({ kind: "download", id: "7hud" });
  });
});
