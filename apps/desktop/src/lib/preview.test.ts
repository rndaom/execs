import { describe, expect, it } from "vitest";
import {
  previewConfirmed,
  previewCreating,
  previewDeadlockConfirmed,
  previewDeadlockHudTask,
  previewDeadlockInstalls,
  previewDeadlockLocked,
  previewDeadlockModsTask,
  previewDeadlockTab,
  previewFirstRunKind,
  previewGame,
  previewInstalls,
  previewLibrary,
  previewLocked,
  previewSettingsTab,
  previewStateFromSearch,
} from "./preview";

describe("preview query", () => {
  it("reads known preview states", () => {
    expect(previewStateFromSearch("?preview=many")).toBe("many");
    expect(previewStateFromSearch("preview=locked")).toBe("locked");
    expect(previewStateFromSearch("?preview=library")).toBe("library");
    expect(previewStateFromSearch("?preview=saved")).toBe("saved");
    expect(previewStateFromSearch("?preview=absorb")).toBe("absorb");
    expect(previewStateFromSearch("?preview=switch")).toBe("switch");
    expect(previewStateFromSearch("?preview=import")).toBe("import");
    expect(previewStateFromSearch("?preview=first-existing")).toBe("first-existing");
    expect(previewStateFromSearch("?preview=first-unused")).toBe("first-unused");
    expect(previewStateFromSearch("?preview=first-unused-locked")).toBe("first-unused-locked");
    expect(previewStateFromSearch("?preview=create")).toBe("create");
    expect(previewStateFromSearch("?preview=settings-comfig")).toBe("settings-comfig");
    expect(previewStateFromSearch("?preview=settings-binds")).toBe("settings-binds");
    expect(previewStateFromSearch("?preview=settings-gameplay")).toBe("settings-gameplay");
    expect(previewStateFromSearch("?preview=settings-hud")).toBe("settings-hud");
    expect(previewStateFromSearch("?preview=settings-hud-installed")).toBe(
      "settings-hud-installed",
    );
    expect(previewStateFromSearch("?preview=settings-crosshair")).toBe("settings-crosshair");
    expect(previewStateFromSearch("?preview=settings-viewmodels")).toBe("settings-viewmodels");
    expect(previewStateFromSearch("?preview=settings-files")).toBe("settings-files");
    expect(previewStateFromSearch("?preview=settings-launch")).toBe("settings-launch");
    expect(previewStateFromSearch("?preview=settings-locked")).toBe("settings-locked");
    expect(previewStateFromSearch("?preview=settings-app-failure")).toBe("settings-app-failure");
    expect(previewStateFromSearch("?preview=update-available")).toBe("update-available");
    expect(previewStateFromSearch("?preview=update-installing")).toBe("update-installing");
    expect(previewStateFromSearch("")).toBeNull();
    expect(previewStateFromSearch("?preview=nope")).toBeNull();
  });

  it("maps finder, lock, and library fixtures", () => {
    expect(previewInstalls("empty")).toEqual([]);
    expect(previewInstalls("many")).toHaveLength(2);
    expect(previewConfirmed("one")).toBeNull();
    expect(previewConfirmed("confirmed")?.path).toContain("Team Fortress 2");
    expect(previewConfirmed("library")?.path).toContain("Team Fortress 2");
    expect(previewLocked("locked")).toBe(true);
    expect(previewLocked("confirmed")).toBe(false);
    expect(previewLibrary("empty")).toBeNull();
    expect(previewLibrary("confirmed")?.initialized).toBe(false);
    expect(previewLibrary("library")).toMatchObject({
      initialized: true,
      usable: true,
      rootMismatch: false,
      profiles: [],
    });
    expect(previewConfirmed("saved")?.path).toContain("Team Fortress 2");
    expect(previewLibrary("saved")).toMatchObject({
      initialized: true,
      usable: true,
      profiles: [{ name: "Main" }],
    });
    expect(previewLibrary("saved")?.activeProfileId).toBe("preview-1");
    expect(previewConfirmed("absorb")?.path).toContain("Team Fortress 2");
    expect(previewLibrary("absorb")?.activeProfileId).toBe("preview-1");
    expect(previewLibrary("switch")?.profiles).toHaveLength(2);
    expect(previewLibrary("switch")?.profiles[1].name).toBe("Alt");
    expect(previewConfirmed("import")?.path).toContain("Team Fortress 2");
    expect(previewLibrary("import")).toMatchObject({
      initialized: true,
      usable: true,
      profiles: [{ name: "Main" }, { name: "Imported" }],
    });
    expect(previewLibrary("import")?.activeProfileId).toBe("preview-1");
    expect(previewConfirmed("first-existing")?.path).toContain("Team Fortress 2");
    expect(previewLibrary("first-existing")?.profiles).toEqual([]);
    expect(previewFirstRunKind("first-existing")).toBe("existing");
    expect(previewFirstRunKind("confirmed")).toBe("existing");
    expect(previewFirstRunKind("library")).toBe("existing");
    expect(previewFirstRunKind("first-unused")).toBe("unused");
    expect(previewFirstRunKind("first-unused-locked")).toBe("unused");
    expect(previewLocked("first-unused-locked")).toBe(true);
    expect(previewLibrary("first-unused")?.profiles).toEqual([]);
    expect(previewCreating("create")).toBe(true);
    expect(previewLibrary("create")?.profiles[0].name).toBe("Main");
    expect(previewLibrary("create")?.activeProfileId).toBe("preview-1");
    expect(previewFirstRunKind("create")).toBeNull();
    expect(previewSettingsTab("settings-comfig")).toBe("comfig");
    expect(previewSettingsTab("settings-binds")).toBe("binds");
    expect(previewSettingsTab("settings-gameplay")).toBe("gameplay");
    expect(previewSettingsTab("settings-hud")).toBe("hud");
    expect(previewSettingsTab("settings-hud-installed")).toBe("hud");
    expect(previewSettingsTab("settings-hud-no-fit")).toBe("hud");
    expect(previewSettingsTab("settings-hud-few-fit")).toBe("hud");
    expect(previewSettingsTab("settings-crosshair")).toBe("crosshair");
    expect(previewSettingsTab("settings-viewmodels")).toBe("viewmodels");
    expect(previewSettingsTab("settings-files")).toBe("files");
    expect(previewSettingsTab("settings-launch")).toBe("launch");
    expect(previewSettingsTab("settings-locked")).toBe("comfig");
    expect(previewSettingsTab("settings-app-failure")).toBe("comfig");
    expect(previewConfirmed("settings-app-failure")?.path).toContain("Team Fortress 2");
    expect(previewLibrary("settings-app-failure")?.activeProfileId).toBe("preview-1");
    expect(previewSettingsTab("update-available")).toBe("comfig");
    expect(previewSettingsTab("update-installing")).toBe("comfig");
    expect(previewSettingsTab("saved")).toBeNull();
    expect(previewLibrary("settings-comfig")?.activeProfileId).toBe("preview-1");
    expect(previewLibrary("settings-hud")?.activeProfileId).toBe("preview-1");
    expect(previewLibrary("settings-hud-installed")?.activeProfileId).toBe("preview-1");
    expect(previewLibrary("settings-crosshair")?.activeProfileId).toBe("preview-1");
    expect(previewLibrary("settings-viewmodels")?.activeProfileId).toBe("preview-1");
    expect(previewLibrary("update-available")?.activeProfileId).toBe("preview-1");
    expect(previewLibrary("update-installing")?.activeProfileId).toBe("preview-1");
    expect(previewLocked("settings-locked")).toBe(true);
    expect(previewFirstRunKind("settings-comfig")).toBeNull();
  });

  it("provides saved profiles without an active selection for the library entry point", () => {
    expect(previewStateFromSearch("?preview=inactive-library")).toBe("inactive-library");
    expect(previewConfirmed("inactive-library")?.path).toContain("Team Fortress 2");
    expect(previewLibrary("inactive-library")).toMatchObject({
      initialized: true,
      usable: true,
      rootMismatch: false,
      activeProfileId: null,
      profiles: [{ name: "Main" }, { name: "Imported" }],
    });
    expect(previewFirstRunKind("inactive-library")).toBeNull();
    expect(previewSettingsTab("inactive-library")).toBeNull();
  });

  it("maps Deadlock preview states cleanly", () => {
    for (const name of [
      "deadlock-empty",
      "deadlock-one",
      "deadlock-ready",
      "deadlock-performance",
      "deadlock-hud",
      "deadlock-hud-mods",
      "deadlock-mods",
      "deadlock-browse",
      "deadlock-launch",
      "deadlock-files",
      "deadlock-gameinfo-mismatch",
      "deadlock-locked",
      "deadlock-missing",
      "deadlock-first-profile",
      "deadlock-no-active",
      "deadlock-choose-mods",
      "deadlock-quitting",
    ] as const) {
      expect(previewStateFromSearch(`?preview=${name}`)).toBe(name);
      expect(previewGame(name)).toBe("deadlock");
    }
    expect(previewGame("settings-comfig")).toBe("tf2");
    expect(previewDeadlockInstalls("deadlock-empty")).toEqual([]);
    expect(previewDeadlockInstalls("deadlock-one")).toHaveLength(1);
    expect(previewDeadlockInstalls("deadlock-ready")).toHaveLength(1);
    expect(previewDeadlockInstalls("deadlock-mods")).toHaveLength(1);
    expect(previewDeadlockInstalls("deadlock-browse")).toHaveLength(1);
    expect(previewDeadlockInstalls("deadlock-launch")).toHaveLength(1);
    expect(previewDeadlockInstalls("deadlock-files")).toHaveLength(1);
    expect(previewDeadlockInstalls("deadlock-gameinfo-mismatch")).toHaveLength(1);
    expect(previewDeadlockInstalls("deadlock-locked")).toHaveLength(1);
    expect(previewDeadlockInstalls("deadlock-missing")).toHaveLength(1);
    expect(previewDeadlockConfirmed("deadlock-empty")).toBeNull();
    expect(previewDeadlockConfirmed("deadlock-one")).toBeNull();
    expect(previewDeadlockConfirmed("deadlock-missing")).toBeNull();
    expect(previewDeadlockConfirmed("deadlock-ready")?.clientVersion).toBe("6895");
    expect(previewDeadlockConfirmed("deadlock-performance")?.clientVersion).toBe("6895");
    expect(previewDeadlockConfirmed("deadlock-mods")?.clientVersion).toBe("6895");
    expect(previewDeadlockConfirmed("deadlock-locked")?.path).toContain("Deadlock");
    expect(previewDeadlockLocked("deadlock-ready")).toBe(false);
    expect(previewDeadlockLocked("deadlock-locked")).toBe(true);
    expect(previewDeadlockLocked("deadlock-quitting")).toBe(true);
    for (const name of [
      "deadlock-first-profile",
      "deadlock-no-active",
      "deadlock-choose-mods",
      "deadlock-quitting",
    ] as const) {
      expect(previewDeadlockInstalls(name)).toHaveLength(1);
      expect(previewDeadlockConfirmed(name)?.clientVersion).toBe("6895");
    }
    expect(previewDeadlockTab("deadlock-choose-mods")).toBe("mods");
    expect(previewDeadlockModsTask("deadlock-choose-mods")).toBe("installed");
    expect(previewDeadlockTab("deadlock-ready")).toBe("performance");
    expect(previewDeadlockTab("deadlock-performance")).toBe("performance");
    expect(previewDeadlockTab("deadlock-hud")).toBe("hud");
    expect(previewDeadlockTab("deadlock-crosshair")).toBe("hud");
    expect(previewDeadlockTab("deadlock-hud-mods")).toBe("hud");
    expect(previewDeadlockHudTask("deadlock-hud")).toBe("hpbars");
    expect(previewDeadlockHudTask("deadlock-crosshair")).toBe("crosshair");
    expect(previewDeadlockHudTask("deadlock-hud-mods")).toBe("mods");
    expect(previewDeadlockTab("deadlock-browse")).toBe("mods");
    expect(previewDeadlockTab("deadlock-mods")).toBe("mods");
    expect(previewDeadlockTab("deadlock-files")).toBe("files");
    expect(previewDeadlockTab("deadlock-launch")).toBe("launch");
    expect(previewDeadlockModsTask("deadlock-browse")).toBe("browse");
    expect(previewDeadlockModsTask("deadlock-mods")).toBe("installed");
    expect(previewDeadlockModsTask("deadlock-gameinfo-mismatch")).toBe("setup");
  });
});
