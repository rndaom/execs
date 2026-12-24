import { describe, expect, it } from "vitest";
import { createPreviewApi } from "./preview-bridge";

describe("Deadlock preview", () => {
  it("refuses profile writes while Deadlock is running", async () => {
    const api = createPreviewApi("deadlock-locked");
    for (const write of [
      () => api.renameDeadlockProfile("dl-main", "Renamed"),
      () => api.adoptDeadlockLiveGameinfo(),
      () => api.setDeadlockLaunchOptions("-dx11", true),
      () => api.adoptDeadlockSteamLaunchOptions(),
    ]) {
      await expect(write()).rejects.toMatchObject({ code: "GameRunning" });
    }
    const detail = await api.getDeadlockProfileDetail();
    expect(detail).toMatchObject({ name: "Main", launchOptions: "-console -novid" });
  });
});
