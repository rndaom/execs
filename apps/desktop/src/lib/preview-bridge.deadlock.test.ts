import { afterEach, describe, expect, it, vi } from "vitest";
import { createPreviewApi } from "./preview-bridge";

describe("Deadlock preview", () => {
  afterEach(() => vi.useRealTimers());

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

  it("starts without profiles, or without an active one", async () => {
    const first = await createPreviewApi("deadlock-first-profile").getDeadlockLibrary();
    expect(first).toMatchObject({ activeProfileId: null, profiles: [] });
    const inactive = await createPreviewApi("deadlock-no-active").getDeadlockLibrary();
    expect(inactive.activeProfileId).toBeNull();
    expect(inactive.profiles).toHaveLength(2);
  });

  it("offers a download with several mods and installs the chosen one", async () => {
    const api = createPreviewApi("deadlock-choose-mods");
    const outcome = await api.importDeadlockModDialog();
    if (outcome?.kind !== "chooseVpks") throw new Error("Expected a choice");
    const chosen = outcome.entries[1];
    const detail = await api.confirmDeadlockStagedMod(outcome.stagingId, [chosen.archivePath]);
    const names = detail.mods.map((mod) => mod.name);
    expect(names).toContain(chosen.title);
    expect(names).not.toContain(outcome.entries[0].title);
  });

  it("unlocks once Deadlock quits", async () => {
    vi.useFakeTimers();
    const api = createPreviewApi("deadlock-quitting");
    const onRunning = vi.fn();
    await api.onDeadlockRunning(onRunning);
    await expect(api.getDeadlockWriteLock()).resolves.toEqual({ running: true });
    vi.advanceTimersByTime(5_000);
    expect(onRunning).toHaveBeenCalledWith(false);
    await expect(api.getDeadlockWriteLock()).resolves.toEqual({ running: false });
    await expect(api.renameDeadlockProfile("dl-main", "Renamed")).resolves.toBeTruthy();
  });

  it("shows saved gameplay and binds as the live values", async () => {
    const api = createPreviewApi("deadlock-gameplay");
    const gameplay = await api.setDeadlockGameplayConfig({ cameraFov: 85 });
    expect(gameplay.gameplayStatus.live).toMatchObject({ cameraFov: 85, mouseSensitivity: 1.25 });
    const { bindsStatus } = await api.setDeadlockBindsConfig({
      actions: { AbilityMelee: { key: "Q" } },
      altCastMode: 1,
      consoleBinds: { F9: "disconnect" },
    });
    expect(bindsStatus.live).toMatchObject({
      actions: { AbilityMelee: { key: "Q" }, Ability1: { key: "1" } },
      altCastMode: 1,
      consoleBinds: { F7: "toggleconsole", F9: "disconnect" },
    });
  });
});
