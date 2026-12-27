import { afterEach, describe, expect, it, vi } from "vitest";
import { createPreviewApi } from "./preview-bridge";

describe("Deadlock preview", () => {
  afterEach(() => vi.useRealTimers());

  it("refuses profile writes while Deadlock is running", async () => {
    const api = createPreviewApi("deadlock-locked");
    for (const write of [
      () => api.renameDeadlockProfile("dl-main", "Renamed"),
      () => api.repairDeadlockGameinfo("dl-main"),
      () => api.setDeadlockLaunchOptions("-dx11", true, "dl-main"),
      () => api.adoptDeadlockSteamLaunchOptions("dl-main"),
    ]) {
      await expect(write()).rejects.toMatchObject({ code: "GameRunning" });
    }
    const detail = await api.getDeadlockProfileDetail();
    expect(detail).toMatchObject({ name: "Main", launchOptions: "-console -novid" });
  });

  it("refuses a change made for a profile that is no longer active", async () => {
    const api = createPreviewApi("deadlock-ready");
    const { profiles } = await api.getDeadlockLibrary();
    const other = profiles.find(({ id }) => id !== "dl-main");
    if (!other) throw new Error("Expected a second profile");
    await api.switchDeadlockProfile(other.id);
    const before = await api.getDeadlockProfileDetail();
    const selection = {
      stagingId: "preview-staging",
      target: { kind: "activeProfile" as const },
      selectedModKeys: ["hud"],
      enabledModKeys: [],
      importCrosshair: false,
      importPerf: false,
      importGameplay: false,
      importBinds: false,
      selectedCfgPaths: [],
    };
    for (const write of [
      () => api.setDeadlockMods({ switches: [] }, "dl-main"),
      () => api.importDeadlockModDialog("dl-main"),
      () => api.saveDeadlockCfgFile("autoexec.cfg", "fps_max 1", "dl-main"),
      () => api.setDeadlockGameplayConfig({ cameraFov: 85 }, "dl-main"),
      () => api.applyDeadlockSetupImport(selection, "dl-main"),
      () => api.applyDeadlockSetupImport(selection, null),
    ]) {
      await expect(write()).rejects.toMatchObject({ code: "ProfileChanged" });
    }
    expect(await api.getDeadlockProfileDetail()).toEqual(before);
    const saved = await api.setDeadlockGameplayConfig({ cameraFov: 85 }, other.id);
    expect(saved.gameplay.cameraFov).toBe(85);
  });

  it("stops a mod download, but not an install that has begun to write", async () => {
    const api = createPreviewApi("deadlock-ready");
    const [big, small] = [900_005, 900_006];
    const before = await api.getDeadlockProfileDetail();
    const stages: string[] = [];
    let tooLate: Promise<unknown> | null = null;
    const stop = await api.onGameBananaInstallProgress(({ id, fileId, stage }) => {
      if (stages.at(-1) !== stage) stages.push(stage);
      const early = id === big && stage === "downloading";
      const late = id === small && stage === "installing";
      if (early) void api.cancelDeadlockDownload(id, fileId);
      if (late) tooLate = api.cancelDeadlockDownload(id, fileId).catch((error) => error.code);
    });
    const stopped = await api.installDeadlockGameBananaMod(big, big * 10 + 1, "mod", "dl-main");
    expect(stopped).toEqual({ kind: "cancelled" });
    expect(stages).toEqual(["downloading"]);
    expect(await api.getDeadlockProfileDetail()).toEqual(before);

    const done = await api.installDeadlockGameBananaMod(small, small * 10 + 1, "mod", "dl-main");
    if (done.kind !== "installed") throw new Error("Expected an install");
    expect(done.detail.mods).toHaveLength((before?.mods.length ?? 0) + 1);
    expect(stages).toEqual(["downloading", "installing"]);
    expect(await tooLate).toBe("DownloadFinished");
    stop();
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
    const outcome = await api.importDeadlockModDialog("dl-main");
    if (outcome?.kind !== "chooseVpks") throw new Error("Expected a choice");
    const chosen = outcome.entries[1];
    const detail = await api.confirmDeadlockStagedMod(
      outcome.stagingId,
      [chosen.archivePath],
      "dl-main",
    );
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
    const gameplay = await api.setDeadlockGameplayConfig({ cameraFov: 85 }, "dl-main");
    expect(gameplay.gameplayStatus.live).toMatchObject({ cameraFov: 85, mouseSensitivity: 1.25 });
    const { bindsStatus } = await api.setDeadlockBindsConfig(
      {
        actions: { AbilityMelee: { key: "Q" } },
        altCastMode: 1,
        consoleBinds: { F9: "disconnect" },
      },
      "dl-main",
    );
    expect(bindsStatus.live).toMatchObject({
      actions: { AbilityMelee: { key: "Q" }, Ability1: { key: "1" } },
      altCastMode: 1,
      consoleBinds: { F7: "toggleconsole", F9: "disconnect" },
    });
  });
});
