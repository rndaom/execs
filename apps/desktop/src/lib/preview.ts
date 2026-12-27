import type { DeadlockInstall, FirstRunKind, ProfileLibrary, Tf2Install } from "./bridge";
import type { DeadlockHudTask, DeadlockModsTask, DeadlockTab } from "./deadlock-ui";
import type { GameId } from "./game";
import {
  emptyLibrary,
  previewImportedLibrary,
  previewSavedLibrary,
  previewSwitchLibrary,
} from "./library-ui";
import type { SettingsTab } from "./settings-ui";
import { type AppUpdateInfo, type AppUpdateProgress, PREVIEW_UPDATE_VERSION } from "./updater-ui";

export const PREVIEW_STATES = [
  "empty",
  "one",
  "many",
  "confirmed",
  "locked",
  "library",
  "inactive-library",
  "saved",
  "absorb",
  "switch",
  "import",
  "profile-import-huds",
  "folder-repair",
  "first-existing",
  "first-unused",
  "first-unused-locked",
  "create",
  "home",
  "settings-comfig",
  "settings-comfig-vanilla",
  "welcome",
  "settings-inventory",
  "settings-binds",
  "settings-gameplay",
  "settings-hud",
  "settings-hud-browser",
  "settings-hud-installed",
  "settings-hud-no-fit",
  "settings-hud-few-fit",
  "hud-ownership",
  "settings-crosshair",
  "settings-viewmodels",
  "settings-sounds",
  "settings-mods",
  "settings-files",
  "settings-launch",
  "settings-locked",
  "settings-app-failure",
  "update-available",
  "update-installing",
  "release-notes",
  "tf2-missing",
  "library-move",
  "tidy-up",
  "deadlock-empty",
  "deadlock-one",
  "deadlock-ready",
  "deadlock-performance",
  "deadlock-binds",
  "deadlock-gameplay",
  "deadlock-hud",
  "deadlock-crosshair",
  "deadlock-hud-mods",
  "deadlock-sounds",
  "deadlock-mods",
  "deadlock-browse",
  "deadlock-import",
  "deadlock-launch",
  "deadlock-files",
  "deadlock-gameinfo-mismatch",
  "deadlock-locked",
  "deadlock-missing",
  "deadlock-first-profile",
  "deadlock-no-active",
  "deadlock-choose-mods",
  "deadlock-quitting",
] as const;

export type PreviewState = (typeof PREVIEW_STATES)[number];

const ONE: Tf2Install = {
  path: "/home/user/.local/share/Steam/steamapps/common/Team Fortress 2",
};

const DEADLOCK_ONE: DeadlockInstall = {
  path: "/home/user/.local/share/Steam/steamapps/common/Deadlock",
  clientVersion: "6895",
};

const MANY: Tf2Install[] = [
  ONE,
  { path: "/mnt/games/SteamLibrary/steamapps/common/Team Fortress 2" },
];

const READY: PreviewState[] = [
  "folder-repair",
  "confirmed",
  "locked",
  "library",
  "inactive-library",
  "saved",
  "absorb",
  "switch",
  "import",
  "profile-import-huds",
  "first-existing",
  "first-unused",
  "first-unused-locked",
  "create",
  "home",
  "settings-comfig",
  "settings-comfig-vanilla",
  "welcome",
  "settings-inventory",
  "settings-binds",
  "settings-gameplay",
  "settings-hud",
  "settings-hud-browser",
  "settings-hud-installed",
  "settings-hud-no-fit",
  "settings-hud-few-fit",
  "hud-ownership",
  "settings-crosshair",
  "settings-viewmodels",
  "settings-sounds",
  "settings-mods",
  "settings-files",
  "settings-launch",
  "settings-locked",
  "settings-app-failure",
  "update-available",
  "update-installing",
  "release-notes",
  "library-move",
  "tidy-up",
];

export function previewStateFromSearch(search: string): PreviewState | null {
  const value = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get(
    "preview",
  );
  return PREVIEW_STATES.find((state) => state === value) ?? null;
}

/** A TF2 folder saved on a drive that is not connected in the missing-drive preview. */
export const PREVIEW_MISSING_ROOT = "/mnt/games/SteamLibrary/steamapps/common/Team Fortress 2";
export const PREVIEW_DEADLOCK_MISSING_ROOT = "/mnt/games/SteamLibrary/steamapps/common/Deadlock";

export function previewGame(state: PreviewState): GameId {
  switch (state) {
    case "deadlock-empty":
    case "deadlock-one":
    case "deadlock-ready":
    case "deadlock-performance":
    case "deadlock-binds":
    case "deadlock-gameplay":
    case "deadlock-hud":
    case "deadlock-crosshair":
    case "deadlock-hud-mods":
    case "deadlock-sounds":
    case "deadlock-mods":
    case "deadlock-browse":
    case "deadlock-import":
    case "deadlock-launch":
    case "deadlock-files":
    case "deadlock-gameinfo-mismatch":
    case "deadlock-locked":
    case "deadlock-missing":
    case "deadlock-first-profile":
    case "deadlock-no-active":
    case "deadlock-choose-mods":
    case "deadlock-quitting":
      return "deadlock";
    default:
      return "tf2";
  }
}

export function previewDeadlockInstalls(state: PreviewState): DeadlockInstall[] {
  if (
    state === "deadlock-one" ||
    state === "deadlock-ready" ||
    state === "deadlock-performance" ||
    state === "deadlock-binds" ||
    state === "deadlock-gameplay" ||
    state === "deadlock-hud" ||
    state === "deadlock-crosshair" ||
    state === "deadlock-hud-mods" ||
    state === "deadlock-sounds" ||
    state === "deadlock-mods" ||
    state === "deadlock-browse" ||
    state === "deadlock-import" ||
    state === "deadlock-launch" ||
    state === "deadlock-files" ||
    state === "deadlock-gameinfo-mismatch" ||
    state === "deadlock-locked" ||
    state === "deadlock-missing" ||
    state === "deadlock-first-profile" ||
    state === "deadlock-no-active" ||
    state === "deadlock-choose-mods" ||
    state === "deadlock-quitting"
  ) {
    return [DEADLOCK_ONE];
  }
  return [];
}

export function previewDeadlockConfirmed(state: PreviewState): DeadlockInstall | null {
  return state === "deadlock-ready" ||
    state === "deadlock-performance" ||
    state === "deadlock-binds" ||
    state === "deadlock-gameplay" ||
    state === "deadlock-hud" ||
    state === "deadlock-crosshair" ||
    state === "deadlock-hud-mods" ||
    state === "deadlock-sounds" ||
    state === "deadlock-mods" ||
    state === "deadlock-browse" ||
    state === "deadlock-import" ||
    state === "deadlock-launch" ||
    state === "deadlock-files" ||
    state === "deadlock-gameinfo-mismatch" ||
    state === "deadlock-locked" ||
    state === "deadlock-first-profile" ||
    state === "deadlock-no-active" ||
    state === "deadlock-choose-mods" ||
    state === "deadlock-quitting"
    ? DEADLOCK_ONE
    : null;
}

export function previewDeadlockTab(state: PreviewState): DeadlockTab {
  switch (state) {
    case "deadlock-binds":
      return "binds";
    case "deadlock-gameplay":
      return "gameplay";
    case "deadlock-hud":
    case "deadlock-crosshair":
    case "deadlock-hud-mods":
      return "hud";
    case "deadlock-sounds":
      return "sounds";
    case "deadlock-mods":
    case "deadlock-browse":
    case "deadlock-import":
    case "deadlock-gameinfo-mismatch":
    case "deadlock-locked":
    case "deadlock-choose-mods":
      return "mods";
    case "deadlock-launch":
      return "launch";
    case "deadlock-files":
      return "files";
    default:
      return "performance";
  }
}

export function previewDeadlockHudTask(state: PreviewState): DeadlockHudTask {
  if (state === "deadlock-hud-mods") return "mods";
  if (state === "deadlock-crosshair") return "crosshair";
  return "hpbars";
}

export function previewDeadlockModsTask(state: PreviewState): DeadlockModsTask {
  switch (state) {
    case "deadlock-mods":
    case "deadlock-locked":
    case "deadlock-choose-mods":
      return "installed";
    case "deadlock-import":
      return "import";
    case "deadlock-gameinfo-mismatch":
      return "setup";
    default:
      return "browse";
  }
}

export function previewDeadlockLocked(state: PreviewState): boolean {
  return state === "deadlock-locked" || state === "deadlock-quitting";
}

export function previewInstalls(state: PreviewState): Tf2Install[] {
  if (state === "many") {
    return MANY;
  }
  if (state === "one" || state === "tf2-missing" || READY.includes(state)) {
    return [ONE];
  }
  return [];
}

export function previewConfirmed(state: PreviewState): Tf2Install | null {
  return READY.includes(state) ? ONE : null;
}

export function previewLocked(state: PreviewState): boolean {
  return state === "locked" || state === "first-unused-locked" || state === "settings-locked";
}

export function previewFirstRunKind(state: PreviewState): FirstRunKind | null {
  if (state === "first-unused" || state === "first-unused-locked") {
    return "unused";
  }
  if (
    state === "first-existing" ||
    state === "confirmed" ||
    state === "library" ||
    state === "locked"
  ) {
    return "existing";
  }
  return null;
}

export function previewFirstRunReasons(state: PreviewState): string[] {
  if (previewFirstRunKind(state) === "existing") {
    return ["Found autoexec.cfg", "Found packs in custom"];
  }
  return [];
}

export function previewLibrary(state: PreviewState): ProfileLibrary | null {
  if (state === "library-move") {
    return {
      ...emptyLibrary(ONE.path, true),
      usable: false,
      rootMismatch: true,
      tf2Root: PREVIEW_MISSING_ROOT,
    };
  }
  if (state === "inactive-library") {
    return { ...previewImportedLibrary(ONE.path), activeProfileId: null };
  }
  if (state === "folder-repair") {
    const library = previewSavedLibrary(ONE.path);
    return {
      ...library,
      profiles: library.profiles.map((profile, index) =>
        index === 0 ? { ...profile, unsafeCustomFolders: ["materials", "resource"] } : profile,
      ),
    };
  }
  if (state === "switch") {
    return previewSwitchLibrary(ONE.path);
  }
  if (state === "import") {
    return previewImportedLibrary(ONE.path);
  }
  if (
    state === "saved" ||
    state === "tidy-up" ||
    state === "profile-import-huds" ||
    state === "absorb" ||
    state === "create" ||
    previewSettingsTab(state) !== null
  ) {
    return previewSavedLibrary(ONE.path);
  }
  if (
    state === "library" ||
    state === "first-existing" ||
    state === "first-unused" ||
    state === "first-unused-locked"
  ) {
    return emptyLibrary(ONE.path, true);
  }
  if (state === "confirmed" || state === "locked") {
    return emptyLibrary(ONE.path, false);
  }
  return null;
}

export function previewCreating(state: PreviewState): boolean {
  return state === "create";
}

/** `?preview=welcome` opens the first-run welcome tour over a saved profile. */
export function previewWelcome(state: PreviewState): boolean {
  return state === "welcome";
}

/** States whose sample profile does not use mastercomfig. */
export function previewVanillaLayer(state: PreviewState): boolean {
  return state === "settings-comfig-vanilla" || state === "welcome";
}

export function previewSettingsTab(state: PreviewState): SettingsTab | null {
  switch (state) {
    case "home":
      return "home";
    case "settings-inventory":
      return "inventory";
    case "settings-comfig":
    case "settings-comfig-vanilla":
    case "welcome":
    case "folder-repair":
    case "profile-import-huds":
    case "settings-locked":
    case "settings-app-failure":
      return "comfig";
    case "settings-binds":
      return "binds";
    case "settings-gameplay":
      return "gameplay";
    case "settings-hud":
    case "settings-hud-browser":
    case "settings-hud-installed":
    case "settings-hud-no-fit":
    case "settings-hud-few-fit":
    case "hud-ownership":
      return "hud";
    case "settings-crosshair":
      return "crosshair";
    case "settings-viewmodels":
      return "viewmodels";
    case "settings-sounds":
      return "sounds";
    case "settings-mods":
      return "mods";
    case "settings-files":
      return "files";
    case "settings-launch":
      return "launch";
    case "update-available":
    case "update-installing":
    case "release-notes":
      return "comfig";
    default:
      return null;
  }
}

export function previewUpdate(state: PreviewState): AppUpdateInfo | null {
  if (state === "update-available" || state === "update-installing") {
    return { version: PREVIEW_UPDATE_VERSION, notes: null };
  }
  return null;
}

export function previewUpdateProgress(state: PreviewState): AppUpdateProgress | null {
  return state === "update-installing" ? "downloading" : null;
}
