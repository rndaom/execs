import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AppPreferences,
  AppSettingsPayload,
  ClearReport,
  StorageReport,
} from "./app-settings-ui";
import { editorPathFits, editorTextBytes, FILES_EDITOR_MAX_FILE_BYTES } from "./files-limits";
import type { GameId } from "./game";
import type { InstallHealth } from "./health-ui";
import type { InventoryCraftRequest, InventoryCraftResult } from "./inventory-crafting";
import type { RestorePoint, RestorePointList } from "./restore-points-ui";
import type { ProfileComparison } from "./switch-compare-ui";
import type { UninstallInfo } from "./uninstall-ui";

export type InventoryItem = {
  id: string;
  definition: number;
  position: number;
  quality: number;
  level: number;
  customName: string | null;
  rawPosition?: number | null;
  quantity?: number | null;
  flags?: number | null;
  origin?: number | null;
  customDescription?: string | null;
  inUse?: boolean | null;
  style?: number | null;
  originalId?: string | null;
  containsEquippedState?: boolean | null;
  equippedState?: unknown;
  containsEquippedStateV2?: boolean | null;
  interiorItem?: unknown;
  rawItem?: unknown;
};
export type InventoryDefinition = {
  name: string;
  kind: string;
  classes: string[];
  icon: string | null;
};
export type InventorySnapshot = {
  steamId: string;
  personaName?: string | null;
  avatar?: string | null;
  capacity: number;
  items: InventoryItem[];
  definitions: Record<string, InventoryDefinition>;
  itemDescriptions?: Record<
    string,
    InventoryDefinition & {
      details: string[];
      targetIcon?: string | null;
      patternIcon?: string | null;
    }
  >;
  qualityColors?: Record<string, string>;
  warning: string | null;
  craftingEligibility?: Record<
    string,
    {
      craftable: boolean | null;
      tradable: boolean | null;
      customized: boolean | null;
      deletable?: boolean | null;
      reason?: string | null;
    }
  >;
  craftingRevision?: string | null;
  cacheVersion?: string | null;
  pendingOperation?: {
    operationId: string;
    kind: "layout" | "craft" | "delete";
    message: string;
  } | null;
};
export type InventoryCapabilities = {
  organizer: "live" | "simulation" | "unavailable";
  crafting: "live" | "simulation" | "unavailable";
  deletion?: "live" | "simulation" | "unavailable";
  reason: string | null;
};
export type InventoryLayoutRequest = {
  steamId: string;
  baseline: InventorySnapshot;
  moves: { id: string; from: number; to: number }[];
  protectedIds: string[];
};
export type InventoryOperationResult = {
  operationId: string;
  kind: "layout" | "craft" | "delete";
  status: "simulated" | "confirmed" | "partial" | "unknown" | "refused";
  snapshot: InventorySnapshot | null;
  message: string;
};
export type InventoryPrepareRequest = {
  kind: "layout" | "craft" | "delete";
  steamId: string;
  baseline: InventorySnapshot;
  moves?: { id: string; from: number; to: number }[];
  recipe?: string;
  inputIds?: string[];
  itemId?: string;
  protectedIds: string[];
};
export type InventoryPreparedOperation = {
  token: string;
  kind: InventoryPrepareRequest["kind"];
  steamId: string;
  expiresAt: number;
  summary: string;
};
export type InventoryExecutedOperation = InventoryOperationResult & {
  consumedIds: string[];
  acquiredIds: string[];
  deletedIds: string[];
};
export function prepareInventoryOperation(
  request: InventoryPrepareRequest,
): Promise<InventoryPreparedOperation> {
  return call("prepare_inventory_operation", { request });
}
export function executeInventoryOperation(token: string): Promise<InventoryExecutedOperation> {
  return call("execute_inventory_operation", { token });
}
export function reconcileInventoryOperation(steamId: string): Promise<InventoryExecutedOperation> {
  return call("reconcile_inventory_operation", { steamId });
}
export function getInventoryCapabilities(): Promise<InventoryCapabilities> {
  return call("get_inventory_capabilities");
}
export function applyInventoryLayout(
  request: InventoryLayoutRequest,
): Promise<InventoryOperationResult> {
  return call("apply_inventory_layout", { request });
}
export function craftInventory(request: InventoryCraftRequest): Promise<InventoryCraftResult> {
  return call("craft_inventory", { request });
}
export function getInventory(): Promise<InventorySnapshot> {
  return call("get_inventory");
}
export function getInventoryIcons(
  paths: string[],
): Promise<Record<string, { width: number; height: number; rgba: number[] }>> {
  return call("get_inventory_icons", { paths });
}

/** Valve's description of one item in the player's public Steam inventory. */
export type SteamItemLine = { text: string; color: string | null; user: boolean };
export type SteamItem = {
  image: string;
  name: string;
  marketName: string | null;
  nameColor: string | null;
  typeLine: string;
  lines: SteamItemLine[];
  originalName: string | null;
};
export type SteamItems = {
  status: "ready" | "private" | "busy" | "unavailable";
  message: string | null;
  items: Record<string, SteamItem>;
};
export function getInventorySteamItems(
  steamId: string,
  assetIds: string[],
  refresh: boolean,
): Promise<SteamItems> {
  return call("get_inventory_steam_items", { steamId, assetIds, refresh });
}
/** Valve's rendered PNG for an item image name at 192 or 360 pixels. */
export function getInventorySteamImage(image: string, size: 192 | 360): Promise<ArrayBuffer> {
  return call<ArrayBuffer>("get_inventory_steam_image", { image, size });
}

export type Tf2Install = {
  path: string;
};

export type DeadlockInstall = {
  path: string;
  clientVersion?: string | null;
};

export type WriteLock = {
  running: boolean;
};

export type LifecycleStatus = {
  launchWaitExpired?: boolean;
  deadlockLaunchWaitExpired?: boolean;
  launchingTf2: boolean;
  launchingDeadlock: boolean;
  steamVerification: boolean;
  installingUpdate: boolean;
};

export type ProfileSummary = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  unsafeCustomFolders?: string[];
};

export type ProfileLibrary = {
  initialized: boolean;
  usable: boolean;
  rootMismatch: boolean;
  tf2Root: string | null;
  confirmedRoot: string | null;
  activeProfileId: string | null;
  /** The profile whose files a cut-off switch was removing, until the retry finishes. */
  interruptedProfileId?: string | null;
  /** Durable target awaiting a retry after an interrupted live switch. */
  pendingSwitchProfileId?: string | null;
  profiles: ProfileSummary[];
};

/** What the tidy-up after an update changed; see `execs-core` `tidy_up.rs`. */
export type TidyReport = {
  soundCachesRemoved: string[];
  hudBackupsDeleted: string[];
  hudBackupsMoved: string[];
  hudBackupsKept: number;
  valveCfgsDropped: { profile: string; count: number }[];
  valveCfgsMissing: number;
  managedFilesUpgraded: {
    profile: string;
    kind: "preloadHook" | "bindKeyNames" | "cheatTracers";
  }[];
  downloadsRemoved: string[];
  freedBytes: number;
  movedBytes: number;
  skipped: string[];
};

/** The once-per-version tidy-up; null when it already ran or has to wait. */
export async function runAutomaticTidyUp(): Promise<TidyReport | null> {
  return call<TidyReport | null>("run_automatic_tidy_up");
}

/** App settings → Storage: run the tidy-up checks again. */
export async function tidyUpAgain(): Promise<TidyReport> {
  return call<TidyReport>("tidy_up_again");
}

/** Saved profiles that belong to another TF2 folder, and whether they can move here. */
export type LibraryMoveReview = {
  libraryRoot: string;
  profileCount: number;
  /** Why the move is refused, in words for the player; null when it can run. */
  blockedReason: string | null;
};

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** Fallback code for a backend that still rejects with a bare string. */
export const UNKNOWN_ERROR_CODE = "Unknown";

/**
 * A rejected command. The Rust side returns `{code, message}`; older commands
 * (and the Tauri plugins) still reject with a bare string, so both shapes are
 * accepted and `code` falls back to `Unknown`.
 */
export class BridgeError extends Error {
  readonly code: string;

  constructor(message: string, code: string = UNKNOWN_ERROR_CODE) {
    super(message);
    this.name = "BridgeError";
    this.code = code;
  }
}

/** Structured parse of whatever a rejected `invoke` handed back. */
export function parseInvokeError(error: unknown): { code: string; message: string } {
  if (error instanceof BridgeError) {
    return { code: error.code, message: error.message };
  }
  if (typeof error === "string") {
    return { code: UNKNOWN_ERROR_CODE, message: error };
  }
  if (error && typeof error === "object") {
    const record = error as { code?: unknown; message?: unknown };
    const message = typeof record.message === "string" ? record.message : null;
    const code = typeof record.code === "string" ? record.code : UNKNOWN_ERROR_CODE;
    if (message !== null) {
      return { code, message };
    }
  }
  return { code: UNKNOWN_ERROR_CODE, message: "Something went wrong." };
}

export function invokeErrorMessage(error: unknown): string {
  return parseInvokeError(error).message;
}

/**
 * The one command wrapper. Every exported function below goes through this, so
 * no command can ship an unwrapped raw-string rejection, and there is exactly
 * one place where a structured backend error becomes a `BridgeError`.
 */
async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (error) {
    const { code, message } = parseInvokeError(error);
    throw new BridgeError(message, code);
  }
}

export async function setBindMouseCapture(enabled: boolean, sequence: number): Promise<void> {
  return call<void>("set_bind_mouse_capture", { enabled, sequence });
}

export async function scanTf2Installs(): Promise<Tf2Install[]> {
  return call<Tf2Install[]>("scan_tf2_installs");
}

export async function browseTf2Root(): Promise<Tf2Install | null> {
  return call<Tf2Install | null>("browse_tf2_root");
}

export async function confirmTf2Root(path: string): Promise<Tf2Install> {
  return call<Tf2Install>("confirm_tf2_root", { path });
}

export async function getTf2Root(): Promise<Tf2Install | null> {
  return call<Tf2Install | null>("get_tf2_root");
}

/** The saved TF2 folder when it no longer holds TF2, such as a disconnected drive. */
export async function getMissingTf2Root(): Promise<string | null> {
  return call<string | null>("get_missing_tf2_root");
}

export async function getTf2WriteLock(): Promise<WriteLock> {
  return call<WriteLock>("tf2_write_lock");
}

export async function getLifecycleStatus(): Promise<LifecycleStatus> {
  return call<LifecycleStatus>("get_lifecycle_status");
}

export async function onTf2Running(handler: (running: boolean) => void): Promise<UnlistenFn> {
  return listen<boolean>("tf2-running", (event) => {
    handler(event.payload);
  });
}

/** The backend process poller failed, so the UI must fail closed until it recovers. */
export async function onTf2LockUnavailable(handler: () => void): Promise<UnlistenFn> {
  return listen("tf2-lock-unavailable", handler);
}

export async function scanDeadlockInstalls(): Promise<DeadlockInstall[]> {
  return call<DeadlockInstall[]>("scan_deadlock_installs");
}

export async function browseDeadlockRoot(): Promise<DeadlockInstall | null> {
  return call<DeadlockInstall | null>("browse_deadlock_root");
}

export async function confirmDeadlockRoot(path: string): Promise<DeadlockInstall> {
  return call<DeadlockInstall>("confirm_deadlock_root", { path });
}

export async function getDeadlockRoot(): Promise<DeadlockInstall | null> {
  return call<DeadlockInstall | null>("get_deadlock_root");
}

/** The saved Deadlock folder when it no longer holds Deadlock, such as a disconnected drive. */
export async function getMissingDeadlockRoot(): Promise<string | null> {
  return call<string | null>("get_missing_deadlock_root");
}

export async function getDeadlockWriteLock(): Promise<WriteLock> {
  return call<WriteLock>("deadlock_write_lock");
}

export async function onDeadlockRunning(handler: (running: boolean) => void): Promise<UnlistenFn> {
  return listen<boolean>("deadlock-running", (event) => {
    handler(event.payload);
  });
}

export async function onDeadlockLockUnavailable(handler: () => void): Promise<UnlistenFn> {
  return listen("deadlock-lock-unavailable", handler);
}

export async function launchDeadlock(): Promise<void> {
  return call<void>("launch_deadlock");
}

/** Release a pending launch after the user has cancelled it in Steam. */
export async function cancelDeadlockLaunch(): Promise<boolean> {
  return call<boolean>("cancel_deadlock_launch");
}

export async function getProfileLibrary(): Promise<ProfileLibrary> {
  return call<ProfileLibrary>("get_profile_library");
}

export async function initProfileLibrary(): Promise<ProfileLibrary> {
  return call<ProfileLibrary>("init_profile_library");
}

/** Personal settings that can be copied from the active profile to others. */
export type SettingsCopyScope = "binds" | "gameplay" | "sounds";

export type SettingsCopyTarget = {
  id: string;
  name: string;
  /** False when the profile already has exactly these settings. */
  changes: boolean;
  /** Why this profile cannot take the copy, such as an unreadable file. */
  problem?: string | null;
};

export async function reviewSettingsCopy(scope: SettingsCopyScope): Promise<SettingsCopyTarget[]> {
  return call<SettingsCopyTarget[]>("review_settings_copy", { scope });
}

/** Copy the active profile's saved settings for one pane; returns the changed ids. */
export async function copySettingsToProfiles(
  scope: SettingsCopyScope,
  targets: string[],
): Promise<string[]> {
  return call<string[]>("copy_settings_to_profiles", { scope, targets });
}

export async function reviewLibraryMove(): Promise<LibraryMoveReview | null> {
  return call<LibraryMoveReview | null>("review_library_move");
}

/** Point every saved profile at the confirmed TF2 folder after TF2 moved. */
export async function moveLibraryToInstall(): Promise<ProfileLibrary> {
  return call<ProfileLibrary>("move_library_to_install");
}

export async function saveCurrentAs(name: string): Promise<ProfileLibrary> {
  return call<ProfileLibrary>("save_current_as", { name });
}

/** Changes only the display name; files, records and active tracking stay put. */
export async function renameProfile(id: string, name: string): Promise<ProfileLibrary> {
  return call<ProfileLibrary>("rename_profile", { id, name });
}

/** Copies a saved profile into a new inactive one; TF2 is not touched. */
export async function duplicateProfile(id: string, name: string): Promise<ProfileLibrary> {
  return call<ProfileLibrary>("duplicate_profile", { id, name });
}

export function deleteProfile(id: string, keepInstalled: boolean): Promise<ProfileLibrary> {
  return call("delete_profile", { id, keepInstalled });
}

export function compareProfileSwitch(targetId: string): Promise<ProfileComparison> {
  return call("compare_profile_switch", { targetId });
}

export function getUninstallInfo(): Promise<UninstallInfo> {
  return call("get_uninstall_info");
}

export function uninstallExecs(deleteData: boolean): Promise<{ closing: boolean }> {
  return call("uninstall_execs", { deleteData });
}

export function listRestorePoints(): Promise<RestorePointList> {
  return call("list_restore_points");
}

export function createRestorePoint(profileId: string, label: string | null): Promise<RestorePoint> {
  return call("create_restore_point", { profileId, label });
}

export function deleteRestorePoint(id: string): Promise<RestorePointList> {
  return call("delete_restore_point", { id });
}

export function setRestorePointRetention(keep: number): Promise<RestorePointList> {
  return call("set_restore_point_retention", { keep });
}

export function compareRestorePoint(id: string): Promise<ProfileComparison> {
  return call("compare_restore_point", { id });
}

export function restoreRestorePoint(id: string, name: string): Promise<ProfileLibrary> {
  return call("restore_restore_point", { id, name });
}

export function getAppSettings(): Promise<AppSettingsPayload> {
  return call("get_app_settings");
}

export function setAppPreferences(preferences: AppPreferences): Promise<AppSettingsPayload> {
  return call("set_app_preferences", { preferences });
}

export function setActiveGame(game: GameId): Promise<AppSettingsPayload> {
  return call("set_active_game", { game });
}

export function getStorageUsage(): Promise<StorageReport> {
  return call("get_storage_usage");
}

export function clearDownloadCaches(): Promise<ClearReport> {
  return call("clear_download_caches");
}

/** The small pictures kept for custom packs, one answer per key. */
export function packPictures(keys: string[]): Promise<(string | null)[]> {
  return call("pack_pictures", { keys });
}

export function savePackPicture(key: string, picture: string): Promise<void> {
  return call("save_pack_picture", { key, picture });
}

export type HudBackup = {
  id: string;
  name: string;
  location: string;
  modifiedAt: number | null;
  bytes: number;
  files: number;
  revision: string;
};

export type HudBackupReport = { backups: HudBackup[]; unreadable: string[] };

export function getHudBackups(): Promise<HudBackupReport> {
  return call("get_hud_backups");
}

export function restoreHudBackup(id: string, revision: string): Promise<string | null> {
  return call("restore_hud_backup", { id, revision });
}

export function deleteHudBackup(id: string, revision: string): Promise<void> {
  return call("delete_hud_backup", { id, revision });
}

export type HudCopyRef = { id: string; revision: string };

/** What the profile said of a HUD that a folder from TF2 alone doesn't tell. */
export type HudCopyOrigin = { hud: HudRecord; optionFiles: HudCopyRef | null };

/** The HUD TF2 had before a change: its own, one the catalog brings back as it was, or a kept copy. */
export type ReplacedHud =
  | { kind: "stock" }
  | { kind: "download"; id: string }
  | ({ kind: "copy"; was: HudCopyOrigin } & HudCopyRef);

/**
 * Makes a kept copy the active profile's HUD, replacing the current one as an
 * install does. The copy itself stays until it is deleted. Library copies bring
 * their options back; for a folder from TF2 only `was` can. A copy that Tidy up
 * moved is found by its old id; one that is gone rejects with "HudCopyGone".
 */
export function installHudBackup(
  id: string,
  revision: string,
  was: HudCopyOrigin | null = null,
): Promise<ProfileDetail> {
  return call<ProfileDetail>("install_hud_backup", { id, revision, was });
}

/**
 * What was in TF2 before the last HUD change, with the player's edits. Rejects
 * with "ReplacedHudUnknown" when that can't be known or put back as it was.
 */
export function getReplacedHud(): Promise<ReplacedHud> {
  return call<ReplacedHud>("get_replaced_hud");
}

export type AbsorbDelta = {
  ownedChanged: string[];
  ownedMissing: string[];
  packsAdded: string[];
  packsRemoved: string[];
  /** Saved cfgs that went missing together. */
  cfgsMissing: string[];
  configCfg: boolean;
};

export type AbsorbOwnedResult = {
  packReview?: string;
  library: ProfileLibrary;
  delta: AbsorbDelta;
  configCfgAbsorbed: boolean;
  /** Keys whose bind TF2 changed in config.cfg; `null` means it removed the bind. */
  configBindChanges?: Record<string, string | null>;
  /** Packs rewritten from the library after an interrupted write. */
  repaired?: string[];
};

/** Update adopts the live packs, Keep leaves the profile alone, Restore puts
 * the removed packs back from the library. */
export type PackChoice = "update" | "keep" | "restore" | "captureKept";

export async function absorbOwned(): Promise<AbsorbOwnedResult> {
  return call<AbsorbOwnedResult>("absorb_owned");
}

export async function absorbPacks(choice: PackChoice): Promise<ProfileLibrary> {
  return call<ProfileLibrary>("absorb_packs", { choice });
}

export type PackAction = "add" | "remove" | "restore" | "keep";
export type PackDecision = { pack: string; choice: PackAction };
export type PackReviewRequest = {
  profileId: string;
  fingerprint: string;
  decisions: PackDecision[];
};

/** The profile after an answer, and the questions that are still open. */
export type PackChangesLeft = {
  library: ProfileLibrary;
  delta: AbsorbDelta;
  packReview?: string;
};

/** Applies the given answers; the packs without one stay open. */
export async function resolvePackChanges(request: PackReviewRequest): Promise<PackChangesLeft> {
  return call<PackChangesLeft>("resolve_pack_changes", { request });
}

/** Takes back a "keep", so the pack is asked about again. */
export async function reopenPackChange(profileId: string, pack: string): Promise<PackChangesLeft> {
  return call<PackChangesLeft>("reopen_pack_change", { profileId, pack });
}

export type SwitchStep = "closed" | "pack" | "remove" | "write" | "cloud" | "done";

export type SwitchProgress = {
  step: SwitchStep;
  detail: string | null;
};

export async function switchProfile(id: string): Promise<ProfileLibrary> {
  return call<ProfileLibrary>("switch_profile", { id });
}

export type RetiredCasualReview = {
  profileId: string;
  revision: string;
  addonsToRemove: string[];
  particleModsToRemove: string[];
  directAddonsKept: string[];
  profileParticleModsKept: string[];
};

export async function reviewRetiredCasualProfile(id: string): Promise<RetiredCasualReview> {
  return call<RetiredCasualReview>("review_retired_casual_profile", { id });
}

export async function clearRetiredCasualProfile(
  id: string,
  expectedRevision: string,
): Promise<ProfileLibrary> {
  return call<ProfileLibrary>("clear_retired_casual_profile", { id, expectedRevision });
}

export async function onSwitchProgress(
  handler: (progress: SwitchProgress) => void,
): Promise<UnlistenFn> {
  return listen<SwitchProgress>("profile-switch-progress", (event) => {
    handler(event.payload);
  });
}

export async function exportProfile(
  id: string,
  expectedReviewRevision: string,
): Promise<string | null> {
  return call<string | null>("export_profile", { id, expectedReviewRevision });
}

export type ProfileExportReview = {
  revision: string;
  credentialLocations: string[];
  customPacks: {
    path: string;
    fileCount: number;
    kind: "other" | "crosshairScripts" | "viewmodels";
  }[];
};

export async function inspectProfileExport(id: string): Promise<ProfileExportReview> {
  return call<ProfileExportReview>("inspect_profile_export", { id });
}

export type ProfileImportReview = {
  token: string;
  name: string;
  files: number;
  skippedFiles: number;
  creator: boolean;
  warnings: string[];
  notes: string[];
  /** Present on current native reviews; omitted by earlier saved fixtures. */
  huds?: string[];
  selectedHud?: string | null;
};

export async function importProfile(): Promise<ProfileImportReview | null> {
  return call<ProfileImportReview | null>("import_profile");
}

export async function confirmProfileImport(
  token: string,
  selectedHud?: string,
): Promise<ProfileLibrary> {
  return call<ProfileLibrary>("confirm_profile_import", { token, selectedHud });
}

export async function cancelProfileImport(token: string): Promise<void> {
  return call<void>("cancel_profile_import", { token });
}

export async function onProfileImportReading(handler: () => void): Promise<UnlistenFn> {
  return listen("profile-import-reading", handler);
}

export type CustomFolderRepair = { from: string; to: string };

export async function planCustomFolderRepair(id: string): Promise<CustomFolderRepair[]> {
  return call<CustomFolderRepair[]>("plan_custom_folder_repair", { id });
}

export async function repairCustomFolders(
  id: string,
  reviewed: CustomFolderRepair[],
): Promise<ProfileLibrary> {
  return call<ProfileLibrary>("repair_custom_folders", { id, reviewed });
}

export type FirstRunKind = "unused" | "existing";

export type FirstRunClass = {
  kind: FirstRunKind;
  reasons: string[];
};

export type ComfigPreset =
  "ultra" | "high" | "medium_high" | "medium" | "medium_low" | "low" | "very_low" | "none";

export type OfficialAddon =
  | "no-footsteps"
  | "no-pyroland"
  | "no-soundscapes"
  | "no-tutorial"
  | "lowmem"
  | "null-canceling-movement"
  | "flat-mouse"
  | "transparent-viewmodels";

export type WizardSpec = {
  name: string;
  preset: ComfigPreset;
  addons: OfficialAddon[];
};

/**
 * What a new profile's `tf/cfg/config.cfg` starts from (user decision,
 * `current` copies the active profile's `config.cfg` verbatim
 * (binds, audio, `con_enable`, advanced options and the "tutorial already
 * shown" flags); `fresh` is Valve's `config_default.cfg`.
 */
export type StartFrom = "current" | "fresh";

export async function classifyFirstRun(): Promise<FirstRunClass> {
  return call<FirstRunClass>("classify_first_run");
}

export async function applyUnusedWizard(spec: WizardSpec): Promise<ProfileLibrary> {
  return call<ProfileLibrary>("apply_unused_wizard", { spec });
}

/** Create a profile; without `switchAfter` it stays inactive and TF2 is untouched. */
export async function createFreshProfile(
  spec: WizardSpec,
  startFrom: StartFrom,
  switchAfter = true,
): Promise<ProfileLibrary> {
  return call<ProfileLibrary>("create_fresh_profile", { spec, startFrom, switchAfter });
}

export type CfgLayer = "comfig" | "vanilla";

export type ProfileFile = {
  path: string;
  sha256: string;
  storage: "exclusive" | "shared";
};

export type HudSource = "hudDb" | "local";

export type HudRecord = {
  id: string;
  hash?: string | null;
  source: HudSource;
  options: Record<string, string>;
  /** Digest of the files as execs last wrote them, to tell whether they were edited. */
  filesSha256?: string | null;
};

export type CrosshairRecord = {
  id: string;
  /** Accepted external pack changes mean the saved design/source is unverified. */
  sourceChanged?: boolean;
  sourceScriptsSha256?: string | null;
  inactive?: boolean;
  scale?: number;
  stock?: { file: string; scale: number };
  shape: string;
  assignments: Record<string, string>;
  /** Pack tint carried by `cl_crosshair_red/green/blue`; null/undefined = white. */
  color?: [number, number, number] | null;
  /** Installed non-builtin crosshairs: name -> "vtf" | "rgba". */
  library?: Record<string, string>;
  /** Serialized designer parameters for the "designed" entry. */
  design?: string | null;
};

export type CrosshairSourceStatus = {
  state: "none" | "current" | "changed" | "unverified" | "unavailable";
  reason?: string;
};

/** Where a pack in the profile came from. */
export type ModSource =
  { kind: "local" } | { kind: "external" } | { kind: "gamebanana"; id: number; url: string };

/** One pack the user brought into the active profile's `tf/custom`. */
export type ModRecord = {
  id: string;
  name: string;
  source: ModSource;
  /** The pack's file name under `tf/custom`. */
  pack: string;
  files: number;
  bytes: number;
  /** ISO timestamp of the install. */
  installedAt: string;
  /** Original mounted name when this pack is stored outside TF2's content roots. */
  inactivePack?: string;
};

export type ViewmodelSource = "compiled" | "imported" | "stockBuilt";

export type ViewmodelBuildRecipe = {
  schema: number;
  catalog: { patchVersion: string; catalogSha256: string };
  choices: { groupId: string; mode: "full" | "weapon" }[];
  sourceFingerprints: { id: string; sha256: string }[];
};

export type ViewmodelRecord = {
  id: string;
  sourceChanged?: boolean;
  source: ViewmodelSource;
  preload: boolean;
  options: Record<string, string>;
  buildRecipe?: ViewmodelBuildRecipe;
};

export type ViewmodelSourceCatalog = {
  /** Installed-source candidates; their retail behavior is not verified yet. */
  status: "provisional";
  catalog: { patchVersion: string; catalogSha256: string };
  /** Sorted canonical source IDs and digests, as in a stock-build recipe. */
  sourceFingerprints: { id: string; sha256: string }[];
  groups: {
    id: string;
    class: string;
    /** `slot` is the item's loadout slot for this group's class, when the schema names one. */
    items: { id: number; schemaName: string; itemClass?: string; slot?: string | null }[];
    animations: string[];
    /** Inspect animations are grouped separately from the weapon's ordinary actions. */
    inspect?: boolean;
    overlaps: string[];
    teamVariantsDiffer: boolean;
  }[];
  unresolvedItems: { class: string; itemId: number }[];
  /** Roles without an exact installed script mapping. */
  unresolvedRoleCount: number;
  /** Class-specific script candidates awaiting retail equip-path verification. */
  candidateRoleCount: number;
};

/** Bind Build to the exact provisional catalog and installed source bytes. */
export type ViewmodelBuildRequest = {
  catalog: ViewmodelSourceCatalog["catalog"];
  sourceFingerprints: ViewmodelSourceCatalog["sourceFingerprints"];
  choices: { groupId: string; mode: "full" | "weapon" }[];
  preload: boolean;
};

/**
 * How the app can fetch a HUD's files, derived from its hud-db `repo` host:
 * a pinned GitHub zip, a direct (Dropbox) archive, a GameBanana listing, a
 * forum thread that links an archive, or nothing mechanical at all. Pages
 * already found to have no usable file count as `none` until a refresh.
 */
export type HudInstallKind = "github" | "direct" | "gamebanana" | "thread" | "none";

export type HudCatalogEntry = {
  id: string;
  name: string;
  author: string;
  /** hud-db lists prior creators or maintainers here; not the active author. */
  contributors?: string[];
  repo: string;
  hash: string;
  github: boolean;
  install: HudInstallKind;
  flags: string[];
  banner: string | null;
  /** Full-size hud-db screenshot URLs (video links are filtered out). */
  screenshots: string[];
  /** Optional external album page (e.g. Imgur). */
  album: string | null;
  comfigUrl: string;
};

export type HudUiState = {
  installed: HudRecord | null;
  /** What the catalog calls it. */
  installedName?: string | null;
  inferred: boolean;
  schemaSupported: boolean;
  catalogHash: string | null;
  updateAvailable: boolean;
  /** The backend could not verify catalog-backed update state. */
  catalogUnavailable?: boolean;
};

export type HudOwnershipReview = {
  profileId: string;
  selectedHud: string | null;
  candidates: { folder: string; source: "profile" | "live"; files: number }[];
  fingerprint: string;
  reviewRequired: boolean;
  managedOptionFiles: string[];
  resetOptions: boolean;
};

export function getHudOwnership(profileId: string): Promise<HudOwnershipReview> {
  return call("get_hud_ownership", { profileId });
}

export function selectProfileHud(
  profileId: string,
  hudFolder: string,
  expectedFingerprint: string,
): Promise<ProfileDetail> {
  return call("select_profile_hud", { profileId, hudFolder, expectedFingerprint });
}

export type HudSchemaChoice = {
  label: string;
  value: string;
};

export type HudSchemaControl = {
  unavailableReason?: string;
  name: string;
  label: string;
  controlType: string;
  value: string;
  /** Left out when the control has none. */
  choices?: HudSchemaChoice[];
  minimum?: string;
  maximum?: string;
  /** The label a crosshair character shows in, whose font draws it. */
  shownIn?: { file: string; name: string };
};

export type HudSchemaSection = {
  name: string;
  controls: HudSchemaControl[];
};

export type HudSchemaView = {
  author: string;
  sections: HudSchemaSection[];
};

export type ProfileDetail = {
  id: string;
  name: string;
  launchOptions: string;
  layer: CfgLayer;
  files: ProfileFile[];
  /** Retained HUD roots, including roots excluded from the live projection. */
  hudRoots?: string[];
  /** The exact root projected into TF2, when native can resolve one. */
  selectedHudRoot?: string | null;
  hud?: HudRecord | null;
  crosshair?: CrosshairRecord | null;
  viewmodel?: ViewmodelRecord | null;
  hitsound?: HitsoundRecord | null;
  /** Packs the user brought in. Absent on payloads from an older backend. */
  mods?: ModRecord[];
};

export type FilesContext = { profileId: string; root: string; layer: CfgLayer };
export type FilesSource = FilesContext & { sha256: string | null; librarySha256: string | null };

export type ProfileFileContent = {
  path: string;
  text: string | null;
  sha256: string;
  binary: boolean;
  source: FilesSource;
};

export async function getFilesContext(): Promise<FilesContext> {
  return call<FilesContext>("get_files_context");
}

export async function getActiveProfileDetail(): Promise<ProfileDetail | null> {
  return call<ProfileDetail | null>("get_active_profile_detail");
}

export async function readProfileFile(path: string, id?: string): Promise<ProfileFileContent> {
  if (!editorPathFits(path)) {
    throw new BridgeError("That profile file path is too long for the editor.", "InvalidPath");
  }
  return call<ProfileFileContent>("read_profile_file", { path, id: id ?? null });
}

export async function writeOwnedFile(
  path: string,
  text: string,
  expected: FilesSource,
): Promise<ProfileDetail> {
  if (!editorPathFits(path)) {
    throw new BridgeError("That profile file path is too long for the editor.", "InvalidPath");
  }
  if (editorTextBytes(text) === null) {
    throw new BridgeError(
      `That cfg is larger than the ${FILES_EDITOR_MAX_FILE_BYTES / (1024 * 1024)} MiB editor limit.`,
      "FileTooLarge",
    );
  }
  return call<ProfileDetail>("write_owned_file", { path, text, expected });
}

export async function writeManagedCfg(
  path: string,
  text: string,
  expectedProfileId: string,
  scope?: "gameplay" | "crosshair" | "sounds" | "viewmodels",
): Promise<ProfileDetail> {
  if (!editorPathFits(path)) {
    throw new BridgeError("That profile file path is too long for the editor.", "InvalidPath");
  }
  if (editorTextBytes(text) === null) {
    throw new BridgeError("That cfg is larger than the 1 MiB editor limit.", "FileTooLarge");
  }
  return call<ProfileDetail>("write_managed_cfg", {
    path,
    text,
    expectedProfileId,
    scope: scope ?? null,
  });
}

export type ComfigState = {
  preset: ComfigPreset;
  modules: Record<string, string>;
  addons: OfficialAddon[];
  hasBaseVpk: boolean;
  hasComfigCustom: boolean;
  supportedLoader: boolean;
  release: ComfigRelease | null;
  packageHashes: Record<string, string>;
};

export type ComfigRelease = {
  version: string;
  packages: Record<string, string>;
};

export async function checkComfigRelease(expectedProfileId: string): Promise<string> {
  return call<string>("check_comfig_release", { expectedProfileId });
}

export async function getComfigState(id?: string): Promise<ComfigState | null> {
  return call<ComfigState | null>("get_comfig_state", { id: id ?? null });
}

export async function setComfigPreset(preset: ComfigPreset, id?: string): Promise<ProfileDetail> {
  return call<ProfileDetail>("set_comfig_preset", { preset, id: id ?? null });
}

export async function setComfigModules(
  modules: Record<string, string>,
  id?: string,
): Promise<ProfileDetail> {
  return call<ProfileDetail>("set_comfig_modules", { modules, id: id ?? null });
}

export async function setComfigAddons(
  addons: OfficialAddon[],
  id?: string,
): Promise<ProfileDetail> {
  return call<ProfileDetail>("set_comfig_addons", { addons, id: id ?? null });
}

/** A profile moved to or from mastercomfig, and what `undoComfigMove` needs to take it back. */
export type ComfigMove = {
  detail: ProfileDetail;
  /** The profile as it was, saved just before the move. */
  restorePoint: RestorePoint;
  revision: string;
};

/**
 * Give the active profile mastercomfig with this preset. Its cfgs move to
 * where mastercomfig runs them; nothing else in the profile changes.
 */
export async function moveToComfig(preset: ComfigPreset): Promise<ComfigMove> {
  return call<ComfigMove>("move_to_comfig", { preset });
}

/** Take mastercomfig out of the active profile and keep the player's own cfgs. */
export async function leaveComfig(): Promise<ComfigMove> {
  return call<ComfigMove>("leave_comfig");
}

/** Put the profile back exactly; refused with `ProfileChanged` once it changed since. */
export async function undoComfigMove(move: ComfigMove): Promise<ProfileDetail> {
  return call<ProfileDetail>("undo_comfig_move", {
    restorePointId: move.restorePoint.id,
    revision: move.revision,
  });
}

export async function updateComfigVpks(id?: string): Promise<ProfileDetail> {
  return call<ProfileDetail>("update_comfig_vpks", { id: id ?? null });
}

export async function importComfigCustom(id?: string): Promise<ProfileDetail | null> {
  return call<ProfileDetail | null>("import_comfig_custom", { id: id ?? null });
}

export type SteamWriteStatus =
  "written" | "steam_open" | "no_account" | "write_failed" | "not_requested";

export type SetLaunchResult = {
  launchOptions: string;
  steamWrite: SteamWriteStatus;
};

/** How the active profile's launch options compare with Steam's saved copy. */
export type LaunchSyncStatus = {
  profileOptions: string;
  /** `null` when no Steam account was found, so there is nothing to sync. */
  steamOptions: string | null;
  inSync: boolean;
  steamRunning: boolean;
  reviewToken?: string | null;
};

export async function getLaunchSyncStatus(): Promise<LaunchSyncStatus> {
  return call<LaunchSyncStatus>("get_launch_sync_status");
}

export async function recommendedLaunchOptions(): Promise<string> {
  return call<string>("recommended_launch_options");
}

export async function getProfileLaunchOptions(id?: string): Promise<string> {
  return call<string>("get_profile_launch_options", { id: id ?? null });
}

export async function setProfileLaunchOptions(
  options: string,
  id?: string,
  reviewToken?: string,
  adoptSteam = false,
): Promise<SetLaunchResult> {
  return call<SetLaunchResult>("set_profile_launch_options", {
    options,
    id: id ?? null,
    reviewToken,
    adoptSteam,
  });
}

export type HudCatalogPayload = { entries: HudCatalogEntry[]; warning: string | null };
export type HudStatsPayload = { stats: Record<string, HudStat>; warning: string | null };
export type HudStatePayload = HudUiState & { profileId: string };

export async function getHudCatalog(refresh = false): Promise<HudCatalogPayload> {
  return call<HudCatalogPayload>("get_hud_catalog", { refresh });
}

export async function getHudState(): Promise<HudStatePayload> {
  return call<HudStatePayload>("get_hud_state");
}

/** One picture from a HUD's external album, resolved to a direct image URL. */
export type HudAlbumImage = {
  url: string;
  thumb: string | null;
  width: number;
  height: number;
};

/** What the two sites that publish numbers know about one HUD. */
export type HudStat = {
  /** ISO date of comfig.app's "Last updated". */
  updated?: string | null;
  downloads?: number | null;
  views?: number | null;
};

/** Per-HUD popularity and recency, keyed by hud-db id; cached for a day. */
export async function getHudStats(refresh = false): Promise<HudStatsPayload> {
  return call<HudStatsPayload>("get_hud_stats", { refresh });
}

/** The pictures behind a HUD's Imgur album or GitHub showcase page. */
export async function getHudAlbum(id: string, refresh = false): Promise<HudAlbumImage[]> {
  return call<HudAlbumImage[]>("get_hud_album", { id, refresh });
}

/** The real stages of a catalog HUD install or update, in the order they run. */
export type HudInstallStep = "downloading" | "checking" | "installing";

export type HudInstallProgress = { id: string; step: HudInstallStep };

export async function onHudInstallProgress(
  handler: (progress: HudInstallProgress) => void,
): Promise<UnlistenFn> {
  return listen<HudInstallProgress>("hud-install-progress", (event) => {
    handler(event.payload);
  });
}

export async function installHud(id: string): Promise<ProfileDetail> {
  return call<ProfileDetail>("install_hud", { id });
}

/** A catalog HUD already downloaded for a look; no profile has it because of that. */
export type HudPreview = { id: string; bytes: number };

/**
 * Downloads a catalog HUD so `sceneHud({ kind: "hud", id })` can draw it.
 * Nothing in TF2 or the profile changes. One seen before is ready at once, and
 * asking for another HUD stops the previous preview's download, which then
 * fails with `DownloadCancelled`. Reports `onHudInstallProgress` steps up to
 * `checking`. `HudNoDownload` means only the author's page has the files.
 */
export async function previewHud(id: string): Promise<HudPreview> {
  return call<HudPreview>("preview_hud", { id });
}

/** The HUDs that can be shown without a download, the last seen first. */
export async function listHudPreviews(): Promise<HudPreview[]> {
  return call<HudPreview[]>("list_hud_previews");
}

/** Stops the download of a catalog HUD being previewed, installed or updated. */
export async function cancelHudDownload(id: string): Promise<void> {
  return call("cancel_hud_download", { id });
}

/**
 * Downloads a GameBanana HUD without changing anything. `installGameBananaHud`
 * then installs that file instead of downloading it again.
 */
export async function downloadGameBananaHud(id: number, fileId: number): Promise<void> {
  return call("download_gamebanana_hud", { id, fileId });
}

/** Installs a listing from GameBanana's HUDs category as the profile's HUD. */
export async function installGameBananaHud(id: number, fileId: number): Promise<ProfileDetail> {
  return call<ProfileDetail>("install_gamebanana_hud", { id, fileId });
}

/** Pick a ZIP, 7z or RAR on disk and install it as this profile's HUD. Null = cancelled. */
export async function importHudArchive(): Promise<ProfileDetail | null> {
  return call<ProfileDetail | null>("import_hud_archive");
}

/** Pick a folder on disk and install it as this profile's HUD. Null = cancelled. */
export async function importHudFolder(): Promise<ProfileDetail | null> {
  return call<ProfileDetail | null>("import_hud_folder");
}

export async function matchHudCatalog(id: string): Promise<ProfileDetail> {
  return call<ProfileDetail>("match_hud_catalog", { id });
}

/** Removes the active profile's HUD, its option cfgs and exec lines. */
export async function returnToStockHud(): Promise<ProfileDetail> {
  return call<ProfileDetail>("return_to_stock_hud");
}

export async function updateHud(): Promise<ProfileDetail> {
  return call<ProfileDetail>("update_hud");
}

export async function getHudSchema(
  expectedProfileId: string,
  expectedHudId: string,
): Promise<HudSchemaView | null> {
  return call<HudSchemaView | null>("get_hud_schema", { expectedProfileId, expectedHudId });
}

export async function applyHudOptions(
  options: Record<string, string>,
  expectedProfileId: string,
  expectedHudId: string,
): Promise<ProfileDetail> {
  return call<ProfileDetail>("apply_hud_options", { options, expectedProfileId, expectedHudId });
}

export type CrosshairAssetPayload = {
  format: "vtf" | "rgba";
  bytes: number[];
};

export async function applyCrosshairs(
  shape: string,
  assignments: Record<string, string>,
  customRgba?: number[],
  color?: [number, number, number] | null,
  library?: Record<string, CrosshairAssetPayload>,
  design?: string | null,
  settings?: { scale: number; stock: { file: string; scale: number }; libraryNames?: string[] },
): Promise<ProfileDetail> {
  // Tauri v2 matches invoke keys in camelCase only — a snake_case key here
  // deserializes the Option as permanently-None.
  return call<ProfileDetail>("apply_crosshairs", {
    shape,
    assignments,
    customRgba: customRgba ?? null,
    color: color ?? null,
    library: library ?? null,
    design: design ?? null,
    settings: settings ?? null,
  });
}

/** Decoded previews of the installed pack's library crosshairs. */
export async function getPackCrosshairPreviews(): Promise<Record<string, StockCrosshairSprite>> {
  return call<Record<string, StockCrosshairSprite>>("get_pack_crosshair_previews");
}

export type StockCrosshairSprite = {
  width: number;
  height: number;
  /** Frame 0 as unpremultiplied RGBA. */
  rgba: number[];
};

/** Valve's stock crosshair sprites decoded from the user's own game files. */
export async function getStockCrosshairSprites(): Promise<Record<string, StockCrosshairSprite>> {
  return call<Record<string, StockCrosshairSprite>>("get_stock_crosshair_sprites");
}

/**
 * TF2's class emblems decoded from the user's own game files, keyed by class
 * id. Classes whose emblem cannot be read are absent.
 */
export async function getClassIcons(): Promise<Record<string, StockCrosshairSprite>> {
  return call<Record<string, StockCrosshairSprite>>("get_class_icons");
}

/** Installed custom-pack candidates that could replace Valve's stock art. */
export async function getCrosshairContentSources(): Promise<ContentIndex> {
  return call<ContentIndex>("get_crosshair_content_sources");
}

/** Whether the saved pack still matches TF2's current weapon scripts. */
export async function getCrosshairSourceStatus(): Promise<CrosshairSourceStatus> {
  return call<CrosshairSourceStatus>("get_crosshair_source_status");
}

export async function removeCrosshairs(): Promise<ProfileDetail> {
  return call<ProfileDetail>("remove_crosshairs");
}

/** Switch the custom pack off; `stock` is TF2's own crosshair file and size to use. */
export async function deactivateCrosshairs(stock?: {
  file: string;
  scale: number;
}): Promise<ProfileDetail> {
  return call<ProfileDetail>("deactivate_crosshairs", { stock: stock ?? null });
}

/** Decode a VTF the player picked, for a preview before it joins the library. */
export async function previewCrosshairVtf(bytes: number[]): Promise<StockCrosshairSprite> {
  return call<StockCrosshairSprite>("preview_crosshair_vtf", { bytes });
}

export type GameResolution = {
  width: number;
  height: number;
  windowed?: boolean;
  borderless?: boolean;
};

/** TF2's saved video resolution, or null when it cannot be found. Read-only. */
export async function getGameResolution(): Promise<GameResolution | null> {
  return call<GameResolution | null>("get_game_resolution");
}

export async function getViewmodelSourceCatalog(): Promise<ViewmodelSourceCatalog> {
  return call<ViewmodelSourceCatalog>("get_viewmodel_source_catalog");
}

export async function buildSelectedViewmodelPack(
  request: ViewmodelBuildRequest,
): Promise<ProfileDetail> {
  return call<ProfileDetail>("build_selected_viewmodel_pack", { request });
}

export async function importViewmodels(preload: boolean): Promise<ProfileDetail | null> {
  return call<ProfileDetail | null>("import_viewmodels", { preload });
}

export async function removeViewmodels(): Promise<ProfileDetail> {
  return call<ProfileDetail>("remove_viewmodels");
}

// ---------------------------------------------------------------------------
// Hit and kill sounds
// ---------------------------------------------------------------------------

export type HitsoundKind = "hit" | "kill";

export type HitsoundSource = "community" | "file" | "comfig";

/** One comfig.app hits-library entry from the pinned index. */
export type ComfigHitsound = {
  name: string;
  hash: string;
  /** Which list the uploader filed it under; either slot accepts it. */
  kind: HitsoundKind;
  /** Position in comfig.app's own list. */
  order: number;
};

/** comfig.app's hits library (pinned index, cached). */
export async function comfigHitsoundIndex(): Promise<ComfigHitsound[]> {
  return call<ComfigHitsound[]>("comfig_hitsound_index");
}

export type HitsoundEntry = {
  name: string;
  source: HitsoundSource;
  /** Stable original source identity; older profiles may omit it. */
  token?: string | null;
  hash?: string | null;
  /** The library's id of the GameBanana sound it is. */
  from?: string | null;
  /** Gain baked into the file: 0, 6 or 12 dB. */
  boost?: number;
  /** Optional start of the active slice in milliseconds when trimmed. */
  trimStartMs?: number;
  /** Optional end of the active slice in milliseconds when trimmed. */
  trimEndMs?: number | null;
};

/** What the profile's sound pack holds; a missing slot plays the engine's own sound. */
export type HitsoundRecord = {
  sourceChanged?: boolean;
  hit?: HitsoundEntry | null;
  kill?: HitsoundEntry | null;
};

/** One sound the pane can audition or install. */
export type HitsoundPick =
  | { kind: "community"; name: string }
  | { kind: "file"; token: string; name: string }
  | { kind: "installed"; slot: HitsoundKind }
  | { kind: "stock"; stem: string }
  | { kind: "comfig"; hash: string; name: string }
  | { kind: "gamebanana"; file: number; path: string }
  | { kind: "deadlockMod"; file: number; pack: string; sound: DeadlockHitsoundSlotKind };

export type HitsoundSlotChange =
  | { change: "keep" }
  | { change: "clear" }
  | {
      change: "install";
      pick: HitsoundPick;
      boost: number;
      trimStartMs?: number;
      trimEndMs?: number | null;
    };

export type Tf2HitsoundWaveform = {
  durationMs: number;
  peaks: number[];
  suggestedTrimStartMs: number;
  suggestedTrimEndMs: number;
};

export type WavInfo = {
  formatTag: number;
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  dataBytes: number;
  durationMs: number;
};

export type PickedHitsound = {
  token: string;
  name: string;
  info: WavInfo;
  /** True when the file was re-encoded to something the engine plays. */
  converted: boolean;
};

/** Raw WAV bytes for auditioning one pick in an audio element. */
export async function hitsoundBytes(pick: HitsoundPick): Promise<ArrayBuffer> {
  return call<ArrayBuffer>("hitsound_bytes", { pick });
}

export async function inspectTf2HitsoundWaveform(pick: HitsoundPick): Promise<Tf2HitsoundWaveform> {
  return call<Tf2HitsoundWaveform>("inspect_tf2_hitsound_waveform", { pick });
}

/** One of GameBanana's hit or kill sounds for TF2. */
export type HitSoundMod = {
  id: number;
  name: string;
  /** What tells it apart from the others of the same upload. */
  variant?: string;
  author: string;
  downloads: number;
  file: number;
  /** Where the sound is in that file. */
  path: string;
  sound: HitsoundKind;
};

export async function tf2SoundMods(): Promise<HitSoundMod[]> {
  return call<HitSoundMod[]>("tf2_sound_mods");
}

/** Stems of the stock hit/kill sounds found in the user's own sound VPK. */
export async function listStockHitsounds(): Promise<string[]> {
  return call<string[]>("list_stock_hitsounds");
}

/** Candidate virtual-path sources in tf/custom; an incomplete scan is explicit. */
export type ContentIndex = {
  hits: Record<string, { pack: string; member: string; kind: "loose" | "vpk" }[]>;
  incomplete: string[];
};

/** Other installed packs containing TF2's canonical hit or kill sound paths. */
export async function getHitsoundSources(): Promise<ContentIndex> {
  return call<ContentIndex>("get_hitsound_sources");
}

/** Open the file dialog for a WAV, prepare it for the engine, and stash it. */
export async function pickHitsoundFile(): Promise<PickedHitsound | null> {
  return call<PickedHitsound | null>("pick_hitsound_file");
}

export async function applyHitsounds(
  hit: HitsoundSlotChange,
  kill: HitsoundSlotChange,
): Promise<ProfileDetail> {
  return call<ProfileDetail>("apply_hitsounds", { hit, kill });
}

/** Commit the Sounds pane's scoped CFG and WAV changes as one profile write. */
export async function applyHitsoundsWithSettings(
  path: string,
  text: string,
  expectedProfileId: string,
  hit: HitsoundSlotChange,
  kill: HitsoundSlotChange,
): Promise<ProfileDetail> {
  if (!editorPathFits(path)) {
    throw new BridgeError("That profile file path is too long for the editor.", "InvalidPath");
  }
  if (editorTextBytes(text) === null) {
    throw new BridgeError("That cfg is larger than the 1 MiB editor limit.", "FileTooLarge");
  }
  return call<ProfileDetail>("apply_hitsounds_with_settings", {
    path,
    text,
    expectedProfileId,
    hit,
    kill,
  });
}

export async function removeHitsounds(): Promise<ProfileDetail> {
  return call<ProfileDetail>("remove_hitsounds");
}

/** Open an external link in the system browser (plain anchors are inert in the packaged webview). */
export async function openExternal(url: string): Promise<void> {
  if (!isTauri()) {
    window.open(url, "_blank", "noreferrer");
    return;
  }
  return call<void>("open_external_url", { url });
}

export type EmbeddedPage = "comfig-extras" | "comfig-docs";

const EMBEDDED_PAGE_URLS: Record<EmbeddedPage, string> = {
  "comfig-extras": "https://comfig.app/app/",
  "comfig-docs": "https://docs.comfig.app/latest/",
};

/** Open a mastercomfig web surface in an in-app window (browser preview falls back to a tab). */
export async function openEmbeddedPage(page: EmbeddedPage): Promise<void> {
  if (!isTauri()) {
    window.open(EMBEDDED_PAGE_URLS[page], "_blank", "noreferrer");
    return;
  }
  await call<void>("open_embedded_page", { page });
}

// ---------------------------------------------------------------------------
// Your mods (bring your own) and the GameBanana browser
// ---------------------------------------------------------------------------

/**
 * GameBanana's Mods or Sounds section. Each numbers its submissions on its own,
 * so an id means nothing without its section.
 */
export type GameBananaSection = "mod" | "sound";

/** One listing from GameBanana's TF2 section. */
export type GameBananaMod = {
  id: number;
  section: GameBananaSection;
  name: string;
  author: string;
  category: string;
  categoryId: number;
  subCategory: string | null;
  subCategoryId?: number | null;
  /**
   * A HUD submission routes to the HUD pane, a hit or kill sound upload to the
   * Sounds pane; everything else installs as a mod.
   */
  route: "mod" | "hud" | "hitSound" | "killSound";
  /** Listing metrics are absent on some index records. */
  likes: number | null;
  views: number | null;
  /** GameBanana withholds this on some listings. */
  downloads: number | null;
  /** Unix seconds. These are separate upstream events and never substitute for one another. */
  addedAt: number | null;
  updatedAt: number | null;
  modifiedAt: number | null;
  thumb: string | null;
  /** The author's own pictures, large; `thumb` stands in when there are none. */
  images?: string[];
  /** Direct preview audio clip on GameBanana Sound listings. */
  audioPreviewUrl?: string | null;
  url: string;
  /** Flagged on GameBanana as mature content. */
  mature: boolean;
};

export type GameBananaTotal =
  | { kind: "exact"; value: number }
  | { kind: "estimated"; value: number }
  | { kind: "capped"; value: number }
  | { kind: "unknown" };

export type GameBananaFilterScope = "global" | "page";

export type GameBananaFilterScopes = {
  query: GameBananaFilterScope;
  category: GameBananaFilterScope;
  contentRating: GameBananaFilterScope;
  installability: GameBananaFilterScope;
};

export type GameBananaCacheInfo = {
  source: "network" | "memory";
  /** How much longer the native cache considers this response fresh. */
  freshForMs: number;
};

export type GameBananaPage = {
  /** Already ordered by GameBanana. Filtering must preserve this order. */
  records: GameBananaMod[];
  total: GameBananaTotal;
  perPage: number;
  /** No further pages to load. */
  complete: boolean;
  ordering: "server";
  filters: GameBananaFilterScopes;
  cache: GameBananaCacheInfo;
};

export type GameBananaCategory = {
  id: number;
  name: string;
};

export type GameBananaDownloadVariant = {
  id: number;
  fileName: string;
  description: string;
  sizeBytes: number | null;
  addedAt: number | null;
  supported: boolean;
  /** One piece of a split upload; never installable on its own. */
  splitPart: boolean;
};

export type GameBananaSort = "new" | "updated" | "downloads" | "likes" | "views";

/** Pick an archive or vpk and install it into the active profile. Null = cancelled. */
export type ModImportReview = {
  token: string;
  choices: {
    id: string;
    name: string;
    path: string;
    files: number;
    bytes: number;
    contentRoots: string[];
    disabledReason: string | null;
    /** TF2's hit or kill sound paths this choice ships, which compete with Sounds. */
    soundSlots: HitsoundKind[];
    /**
     * Set when the choice is a HUD, which never installs as a pack: `folder`
     * can go to the HUD installer, a `vpk` has to be extracted first.
     */
    hud?: "folder" | "vpk" | null;
  }[];
  readmes: { path: string; text: string; truncated: boolean }[];
};

export async function prepareImportModArchive(): Promise<ModImportReview | null> {
  return call("prepare_import_mod_archive");
}

export async function prepareImportModFolder(): Promise<ModImportReview | null> {
  return call("prepare_import_mod_folder");
}

export async function prepareGameBananaMod(
  id: number,
  fileId: number,
  section: GameBananaSection = "mod",
): Promise<ModImportReview> {
  return call("prepare_gamebanana_mod", { id, fileId, section });
}

/**
 * How a GameBanana mod or HUD download can end without a file to install.
 * `DownloadKept`: it is complete but could not be installed yet; asking for it
 * again does not download it again.
 */
export type DownloadErrorCode =
  "DownloadCancelled" | "DownloadBusy" | "DownloadFailed" | "DownloadKept";

/**
 * Stops the running download of this file; the call that started it rejects
 * with `DownloadCancelled`. Rejects with `DownloadFinished` when it is too late.
 */
export async function cancelGameBananaDownload(
  id: number,
  fileId: number,
  section: GameBananaSection = "mod",
): Promise<void> {
  return call("cancel_gamebanana_download", { id, fileId, section });
}

/** Sounds from one GameBanana hit or kill sound upload, ready for the Sounds library. */
export type GameBananaSounds = {
  /** The slot the upload was made for; either slot accepts it. */
  slot: HitsoundKind;
  title: string;
  sounds: PickedHitsound[];
  /** Audio files that were too large, too long or unreadable. */
  skipped: number;
  /** More usable sounds than the library lists for one upload. */
  truncated: boolean;
};

/** Download a hit or kill sound upload and prepare its sounds. Nothing is installed. */
export async function prepareGameBananaHitsounds(
  id: number,
  fileId: number,
): Promise<GameBananaSounds> {
  return call<GameBananaSounds>("prepare_gamebanana_hitsounds", { id, fileId });
}

/** Installs a reviewed choice that is a HUD as the profile's HUD. */
export async function confirmModImportAsHud(token: string, choice: string): Promise<ProfileDetail> {
  return call<ProfileDetail>("confirm_mod_import_as_hud", { token, choice });
}

export async function confirmModImport(token: string, choices: string[]): Promise<ProfileDetail> {
  return call("confirm_mod_import", { token, choices });
}

export async function cancelModImport(token: string): Promise<void> {
  return call("cancel_mod_import", { token });
}

export async function removeMod(id: string): Promise<ProfileDetail> {
  return call<ProfileDetail>("remove_mod", { id });
}

export type ModUpdateStatus = {
  id: string;
  updatedAt: number | null;
  updateAvailable: boolean;
  error: string | null;
};

export function setModEnabled(id: string, enabled: boolean): Promise<ProfileDetail> {
  return call("set_mod_enabled", { id, enabled });
}

export function copyModToProfile(id: string, targetProfileId: string): Promise<ProfileDetail> {
  return call("copy_mod_to_profile", { id, targetProfileId });
}

export function checkModUpdates(): Promise<ModUpdateStatus[]> {
  return call("check_mod_updates");
}

/**
 * One page of GameBanana listings. `page` is 1-based. Query, category, content
 * rating and ordering are sent to the index together. Safety filtering for the
 * aggregate "All" category remains page-local and is disclosed by `filters`.
 * `refresh` bypasses both the browser's page cache and the native memory cache.
 */
export async function searchGameBananaMods(
  query: string,
  sort: GameBananaSort,
  category: number | null,
  page: number,
  includeMature = false,
  refresh = false,
  section: GameBananaSection = "mod",
  game: GameId = "tf2",
): Promise<GameBananaPage> {
  return call<GameBananaPage>("search_gamebanana_mods", {
    game,
    section,
    query,
    sort,
    category,
    page,
    includeMature,
    refresh,
  });
}

export async function gameBananaModCategories(
  refresh = false,
  section: GameBananaSection = "mod",
  game: GameId = "tf2",
  parentCategory?: number,
): Promise<GameBananaCategory[]> {
  return call<GameBananaCategory[]>("gamebanana_mod_categories", {
    game,
    refresh,
    section,
    ...(parentCategory !== undefined ? { parentCategory } : {}),
  });
}

/** What a GameBanana file will be used as, which decides the file types offered. */
export type GameBananaFileUse = "pack" | "sound" | "hud";

/**
 * `sound` marks loose WAV/MP3/Ogg files usable for a hit or kill sound; `hud`
 * leaves only the archives a HUD installs from.
 */
export async function gameBananaDownloadVariants(
  id: number,
  section: GameBananaSection = "mod",
  fileUse: GameBananaFileUse = "pack",
  game: GameId = "tf2",
): Promise<GameBananaDownloadVariant[]> {
  return call<GameBananaDownloadVariant[]>("gamebanana_download_variants", {
    id,
    section,
    forSounds: fileUse === "sound",
    forHud: fileUse === "hud",
    game,
  });
}

export async function gameBananaPreviewAudio(url: string): Promise<ArrayBuffer> {
  return call<ArrayBuffer>("gamebanana_preview_audio", { url });
}

/** The author's own picture of an installed mod; null when its page has none. */
export async function gameBananaModPicture(
  id: number,
  section: GameBananaSection,
): Promise<string | null> {
  return call<string | null>("gamebanana_mod_picture", { id, section });
}

/** Only `downloading` can be cancelled. */
export type GameBananaInstallStage = "downloading" | "extracting" | "installing";

export type GameBananaInstallProgress = {
  section: GameBananaSection;
  id: number;
  fileId: number;
  stage: GameBananaInstallStage;
  downloadedBytes: number;
  totalBytes: number | null;
};

export async function onGameBananaInstallProgress(
  handler: (progress: GameBananaInstallProgress) => void,
): Promise<UnlistenFn> {
  return listen<GameBananaInstallProgress>("gamebanana-install-progress", (event) => {
    handler(event.payload);
  });
}

// ---------------------------------------------------------------------------
// Preloader (gameinfo bypass + default mod library)
// ---------------------------------------------------------------------------

export type PreloaderSkipNotice = {
  file: string;
  modName: string;
  reason: string;
};

export type PreloaderStatus = {
  gameinfoFound: boolean;
  gameinfoBypassed: boolean;
  gameinfoBypassWanted?: boolean;
  patchedFiles: string[];
  addons: string[];
  particleMods: string[];
  skipped: PreloaderSkipNotice[];
  stale: boolean;
  customVpkPresent: boolean;
  /** Particle files modified in the official VPK that execs holds no snapshot for. */
  untrackedModified: string[];
  /** Ids of the profile's own mods whose particles are patched in. */
  profileParticleMods?: string[];
};

/** Particles a pack in the profile can contribute to the preloader. */
export type ParticleSource = {
  modId: string;
  name: string;
  pcfFiles: string[];
  /** Current-install planning refusal; saved selections can still be removed. */
  unavailableReason?: string;
};

export type PreloaderStatusPayload = {
  /** Read-only installed-file expectations; not a retail Casual test. */
  contentAudit?: ModContentAudit;
  status: PreloaderStatus;
  modsCached: boolean;
  modsSizeBytes: number;
  /** Steam verification is active; all writes remain disabled until rechecked. */
  repairInProgress?: boolean;
  /** A durable preloader transaction is waiting for safe recovery. */
  recoveryRequired?: boolean;
  /** Steam's stored TF2 launch options carry the preload exec. */
  preloadLaunchInSteam: boolean;
  /** The active profile carries the shared preload cfg (Casual preload on). */
  profilePreload: boolean;
  /** Particle sources found in the profile's own mods. Absent on older payloads. */
  profileParticleSources?: ParticleSource[];
};

export type PackContent = {
  pack: string;
  files: number;
  restrictedSounds: boolean;
  soundScripts: string[];
  exemptHitSounds: boolean;
  modelsMaterials: boolean;
  particles: boolean;
  other: boolean;
};
export type ContentOverlap = { path: string; winner: string | null; packs: string[] };
export type ModContentAudit = {
  packs: PackContent[];
  overlaps: ContentOverlap[];
  splitModels: { model: string; components: ContentOverlap[] }[];
  incomplete: string[];
  /** Packs execs can't use; `damaged` when part of the file is missing. */
  unusable?: { pack: string; damaged: boolean }[];
  omittedDetails: number;
};

export type CatalogAddon = {
  id: string;
  name: string;
  kind: string;
  description: string;
  fileCount: number;
  bytes: number;
  hasSound: boolean;
};

export type CatalogParticleMod = {
  name: string;
  pcfFiles: string[];
  fileCount: number;
  bytes: number;
};

export type ModsCatalog = {
  addons: CatalogAddon[];
  particleMods: CatalogParticleMod[];
};

export type DefaultModsPayload = {
  cached: boolean;
  catalog: ModsCatalog | null;
};

export type PreloaderReport = {
  patchedFiles: string[];
  skipped: PreloaderSkipNotice[];
  addonsInstalled: string[];
  particleModsInstalled: string[];
  customVpkWritten: boolean;
  gameinfoBypassed: boolean;
  baselineReset: boolean;
  /** Materials generated for textures a mod shipped without one. */
  synthesizedVmts: number;
  /** Model materials moved under console/ so Casual serves them. */
  relocatedModelMaterials: number;
};

export type PreloaderRevertReport = {
  restoredFiles: string[];
  failures: string[];
  gameinfoRestored: boolean;
  customVpkRemoved: boolean;
};

export async function getPreloaderStatus(): Promise<PreloaderStatusPayload> {
  return call<PreloaderStatusPayload>("get_preloader_status");
}

/** Finish an interrupted preloader transaction without changing selection. */
export async function recoverPreloader(): Promise<PreloaderStatusPayload> {
  return call<PreloaderStatusPayload>("recover_preloader");
}

export async function getDefaultMods(): Promise<DefaultModsPayload> {
  return call<DefaultModsPayload>("get_default_mods");
}

export async function applyPreloaderMods(
  addons: string[],
  particleMods: string[],
  profileParticleMods: string[] = [],
): Promise<PreloaderReport> {
  return call<PreloaderReport>("apply_preloader_mods", {
    addons,
    particleMods,
    profileParticleMods,
  });
}

export async function setGameinfoBypass(enabled: boolean): Promise<PreloaderStatusPayload> {
  return call<PreloaderStatusPayload>("set_gameinfo_bypass", { enabled });
}

export async function revertPreloader(): Promise<PreloaderRevertReport> {
  return call<PreloaderRevertReport>("revert_preloader");
}

/** The one Casual-preload switch for the active profile. */
export async function setProfilePreload(enabled: boolean): Promise<PreloaderStatusPayload> {
  return call<PreloaderStatusPayload>("set_profile_preload", { enabled });
}

/** Ask Steam to verify TF2's files (`steam://validate/440`). */
export async function repairGameFiles(): Promise<void> {
  return call<void>("repair_game_files");
}

/** Recheck Steam verification state and release the maintenance gate once stock is restored. */
export async function completeGameFileRepair(): Promise<boolean> {
  return call<boolean>("complete_game_file_repair", { steamReportsComplete: true });
}

/** Cancel a verification lease only after the backend sees Steam and TF2 closed. */
export async function cancelGameFileRepair(): Promise<boolean> {
  return call<boolean>("cancel_game_file_repair");
}

/**
 * Start TF2 through Steam (`steam://rungameid/440`). With `syncSteam`, the
 * player agreed to close Steam first so the profile's launch options can be
 * written; the launch then starts Steam again.
 */
export async function launchTf2(
  syncSteam = false,
  reviewToken?: string,
  adoptSteam = false,
): Promise<void> {
  return call<void>("launch_tf2", { syncSteam, reviewToken, adoptSteam });
}

/** Release a pending launch after the user has cancelled it in Steam. */
export async function cancelTf2Launch(): Promise<boolean> {
  return call<boolean>("cancel_tf2_launch");
}

// ---------------------------------------------------------------------------
// App updater
// ---------------------------------------------------------------------------

export type AppUpdateStep = "downloading" | "installing" | "restarting";

/** Exact version the latest successful read-only check advertised. */
let pendingUpdateVersion: string | null = null;
let updateCheckGeneration = 0;

export async function getAppVersion(): Promise<string> {
  const { getVersion } = await import("@tauri-apps/api/app");
  return getVersion();
}

/** Version, OS, TF2 folder, active profile and the crash-log tail, as text for a bug report. */
export function getDiagnostics(): Promise<string> {
  return call<string>("get_diagnostics");
}

export function getInstallHealth(): Promise<InstallHealth> {
  return call("get_install_health");
}

/** How long the update feed gets to answer before the footer says so; the
 * plugin has no default, so a stalled connection would hang the check. */
const UPDATE_CHECK_TIMEOUT_MS = 15_000;

export async function checkAppUpdate(): Promise<{ version: string; notes: string | null } | null> {
  const generation = ++updateCheckGeneration;
  const { check } = await import("@tauri-apps/plugin-updater");
  const update = await check({ timeout: UPDATE_CHECK_TIMEOUT_MS });
  if (!update) {
    if (generation === updateCheckGeneration) pendingUpdateVersion = null;
    return null;
  }
  const info = { version: update.version, notes: update.body ?? null };
  // The install command re-checks in Rust. Do not retain a renderer-owned
  // resource handle whose mutating methods are intentionally denied by ACL.
  await update.close().catch(() => {});
  if (generation === updateCheckGeneration) pendingUpdateVersion = update.version;
  return info;
}

export async function installAppUpdate(onProgress: (step: AppUpdateStep) => void): Promise<void> {
  const expectedVersion = pendingUpdateVersion;
  if (!expectedVersion) {
    throw new BridgeError("No update available.", "NoUpdate");
  }
  onProgress("downloading");
  const unlisten = await listen<AppUpdateStep>("app-update-progress", (event) => {
    if (["downloading", "installing", "restarting"].includes(event.payload)) {
      onProgress(event.payload);
    }
  });
  try {
    await call<void>("install_app_update", { expectedVersion });
  } finally {
    unlisten();
  }
}

// ---------------------------------------------------------------------------
// Deadlock profiles, gameinfo.gi, mods, launch options, and cfg files
// ---------------------------------------------------------------------------

export type DeadlockGameInfoMode = "stock_managed" | "custom";

export type DeadlockGameInfoCheck = {
  mode: DeadlockGameInfoMode;
  livePgiVersion: string | null;
  profilePgiVersion: string | null;
  pgiMismatch: boolean;
  addonsEnabled: boolean;
  liveIsCustom: boolean;
};

/** A line of the player's gameinfo.gi that Deadlock's own doesn't have like that. */
export type DeadlockGameinfoChange = {
  section: string;
  key: string;
  /** null: the player removed the line. */
  yours: string | null;
  /** null: Deadlock's own file has no such line. */
  game: string | null;
  fits: boolean;
};

export type DeadlockGameinfo = {
  /**
   * "updated": Deadlock's new file is in use and the player's copy is kept.
   * "unsure": the same, but it isn't known who changed the file.
   */
  state: "game" | "yours" | "updated" | "unsure";
  /** What Repair would do; once the state is "yours", the lines it could not place. */
  changes: DeadlockGameinfoChange[];
  /** false: some of the changes may be older values of the game. */
  sure: boolean;
  /** Sections that matchmaking checks and that differ from Deadlock's own. */
  checked: string[];
  /** The profile has mods on, and the file doesn't load them. */
  modsOff: boolean;
  /** An update or Steam's file check put Deadlock's own file back, and something of the profile is missing in it. */
  replaced: boolean;
  /** Steam is changing Deadlock's files right now, so nothing can be written. */
  updating: boolean;
  /** The name of the profile a change was cut off on the way to, until execs has finished it. */
  unfinished?: string;
};

export type DeadlockModSource =
  | { kind: "external" }
  | { kind: "local"; fileName: string }
  | {
      kind: "gameBanana";
      id: number;
      section: string;
      fileId: number;
      fileName: string;
      pageUrl: string;
      author?: string | null;
      version?: string | null;
    }
  | { kind: "hitsoundPack" }
  | { kind: "hpBarPack" }
  | { kind: "perfMod"; packId: string };

export type DeadlockLayoutIssue = {
  layoutPath: string;
  missingIds: string[];
};

export type DeadlockModView = {
  id: string;
  name: string;
  author?: string | null;
  version?: string | null;
  builtForClient?: string | null;
  source: DeadlockModSource;
  enabled: boolean;
  blobSha256: string;
  bytes: number;
  filesCount: number;
  originalName: string;
  installedAt: number;
  slot?: number | null;
  pakName?: string | null;
  clientMismatch: boolean;
  packOutdated?: boolean;
  conflictCount: number;
  layoutIssues?: DeadlockLayoutIssue[];
};

export type DeadlockModConflict = {
  winnerId: string;
  winnerName: string;
  winnerSlot: number;
  loserId: string;
  loserName: string;
  loserSlot: number;
  sharedCount: number;
  samplePaths: string[];
};

export type DeadlockCfgFile = {
  path: string;
  text: string;
  readOnly: boolean;
};

export type DeadlockProfileSummary = {
  id: string;
  name: string;
  modCount: number;
  enabledModCount: number;
  gameinfoMode: DeadlockGameInfoMode;
  createdAt: number;
  updatedAt: number;
};

/** Mods found in the game folder that were saved before a change replaced them. */
export type DeadlockKeptMods = {
  count: number;
  profileName: string;
  /** They went into a new profile instead of the active one. */
  newProfile: boolean;
};

/** Files changed outside execs, now part of a profile; told once for each change. */
export type DeadlockKeptEdits = {
  profileName: string;
  newProfile: boolean;
  files: string[];
};

export type DeadlockLibrary = {
  deadlockRoot: string;
  activeProfileId: string | null;
  profiles: DeadlockProfileSummary[];
  clientVersion: string | null;
  gameinfo: DeadlockGameInfoCheck;
  liveAddonCount: number;
  keptMods?: DeadlockKeptMods;
  keptEdits?: DeadlockKeptEdits | null;
};

export type DeadlockPerfPreset = "stock" | "competitive" | "competitive_plus";

export type DeadlockParticlePruning = "off" | "standard" | "reduced_tracers";

export type DeadlockPerfModsConfig = {
  soundUpdateCap: boolean;
  particlePruning: DeadlockParticlePruning;
  brighterLighting: boolean;
  lowDetailMap: boolean;
};

export type DeadlockPerfOverrides = {
  aspectRatio?: number;
  skipUnchangedEntityCallbacks?: boolean;
  clothSimulation?: boolean;
  cacheHudLayers?: boolean;
  colorCorrection?: boolean;
  ragdollDuration?: number;
  healthBarTickAmount?: number;
  shadowQuality?: number;
  upscaling?: number;
  dlssSettingsMode?: number;
  dlssPreset?: number;
  fsrRcasSharpness?: number;
  fsr2Sharpness?: number;
  antialiasing?: number;
  renderScale?: number;
  textureMipBias?: number;
  ssaoQuality?: number;
  fogQuality?: number;
  postBloom?: boolean;
  effectsBloom?: boolean;
  areaLights?: boolean;
  depthOfField?: boolean;
  lightSensitivityMode?: boolean;
  fullscreenGamma?: number;
  fpsMax?: number;
  lowLatency?: number;
  vsync?: boolean;
  networkRate?: number;
};

export type DeadlockPerfConfig = {
  preset: DeadlockPerfPreset;
  overrides: DeadlockPerfOverrides;
  mods?: DeadlockPerfModsConfig;
  extraConvars?: Record<string, string>;
};

export type DeadlockPerfStatus = {
  videoFileFound: boolean;
  machineConvarsFound: boolean;
  deadVideoKeys: string[];
  gameinfoConvarCount: number;
  videoKeyCount: number;
  archiveConvarCount: number;
  hasBaselineBackup: boolean;
  /** What the game's own settings files hold now. */
  live?: DeadlockPerfOverrides;
  note?: string | null;
};

export type DeadlockImportedSetting = {
  settingId: string;
  label: string;
  targetFile: string;
  currentValue: string;
  importedValue: string;
};

export type DeadlockConfigImportReview = {
  fileName: string;
  fileKind: string;
  matchedSettings: DeadlockImportedSetting[];
  overridesPatch: DeadlockPerfOverrides;
  extraConvars: Record<string, string>;
  pgiSectionWarnings: string[];
  blockedConvars: string[];
  ignoredKeys: string[];
  skippedHardwareKeys: string[];
  skippedLineCount: number;
  packStagingId?: string | null;
  packVpks?: DeadlockArchiveVpkEntry[];
};

export type DeadlockHitsoundSource =
  | { kind: "stock" }
  | {
      kind: "custom";
      sha256: string;
      name: string;
      /** More clips that take turns with the first one. */
      more?: string[];
      /** The entry of the sound library it came from. */
      from?: string;
    };

export type DeadlockHitsoundSlot = {
  source: DeadlockHitsoundSource;
  trimStartMs: number;
  trimEndMs?: number | null;
  gainDb: number;
  pitchPct: number;
};

export type DeadlockHitsoundSlotKind =
  | "body"
  | "headshot"
  | "lastHit"
  | "heavyMelee"
  | "parry"
  | "kill"
  | "teammateDeath"
  | "death"
  | "soulOrb"
  | "soulDeny";

export type DeadlockHitsoundConfig = Record<DeadlockHitsoundSlotKind, DeadlockHitsoundSlot>;

/** One VPK of a GameBanana sound, and which of the game's sounds it has. */
export type DeadlockSoundMod = {
  id: number;
  name: string;
  /** What tells it apart from the others of the same mod. */
  variant?: string;
  author: string;
  downloads: number;
  file: number;
  pack: string;
  sounds: DeadlockHitsoundSlotKind[];
};

export type DeadlockHitsoundWaveform = {
  durationMs: number;
  suggestedTrimStartMs: number;
  suggestedTrimEndMs: number;
  peaks: number[];
};

export type DeadlockHitsoundAssetInfo = {
  sha256: string;
  name: string;
  more?: string[];
  waveform: DeadlockHitsoundWaveform;
};

export type DeadlockHpBarShape = "stock" | "flat" | "beveled" | "slanted" | "rounded";
export type DeadlockHpBarTickStyle = "stock" | "full" | "subtle" | "hidden";
export type DeadlockHpValueMode = "on_damage" | "always" | "hidden";
export type DeadlockHeroNameMode = "player" | "hero" | "hidden";
export type DeadlockDamageTrailSpeed = "stock" | "fast" | "instant";
export type DeadlockCriticalPulse = "stock" | "steady" | "off";

export type DeadlockHpBarConfig = {
  enabled: boolean;
  shape: DeadlockHpBarShape;
  flatFill: boolean;
  widthPct: number;
  heightPct: number;
  borderPx: number;
  borderColor: string;
  enemyColor: string;
  allyColor: string;
  neutralColor: string;
  shieldColor: string;
  damageDeltaColor: string;
  healingColor: string;
  missingBgColor: string;
  tickAmount: number;
  tickStyle: DeadlockHpBarTickStyle;
  hpValueMode: DeadlockHpValueMode;
  showAllyHpValue: boolean;
  heroNameMode: DeadlockHeroNameMode;
  damageWiggle: boolean;
  damageTrailSpeed: DeadlockDamageTrailSpeed;
  criticalPulse: DeadlockCriticalPulse;
  showStaminaPips: boolean;
};

export type DeadlockCrosshairConfig = {
  enabled: boolean;
  themed: boolean;
  pipGapStatic: boolean;
  pipGapCollapse: boolean;
  pipWidth: number;
  pipHeight: number;
  pipGap: number;
  pipOpacityPct: number;
  pipOutlineBorder: number;
  pipOutlineGap: number;
  pipOutlineOpacityPct: number;
  dotSize: number;
  dotOpacityPct: number;
  dotOutlineBorder: number;
  dotOutlineGap: number;
  dotOutlineOpacityPct: number;
  color: string;
  outlineColor: string;
  hitMarkerDurationMs: number;
};

export type DeadlockCrosshairStatus = {
  heroSettingsFound: boolean;
  machineConvarsFound: boolean;
  hasBaselineBackup: boolean;
};

export type DeadlockGameplayConfig = {
  mouseSensitivity?: number;
  mouseSensitivityYScale?: number;
  mouseZoomSensitivityRatio?: number;
  invertY?: boolean;
  cameraFov?: number;
  reduceCameraShake?: boolean;
  lightSensitivityMode?: boolean;
  zoomIsToggle?: boolean;
  crouchIsToggle?: boolean;
  cancelWithAbilityKey?: boolean;
  autoFire?: boolean;
  autoMantleForward?: boolean;
  autoMantleBackward?: boolean;
  autoMantleInAir?: boolean;
  altCastHoldMs?: number;
  altCastDoubleTapMs?: number;
  damageTextMode?: number;
  heroNameMode?: number;
  showHealthValue?: boolean;
  showAllyHealthValue?: boolean;
  showUnitDistance?: boolean;
  speedometerEnabled?: boolean;
  quickbuyEnabled?: boolean;
  quickbuyAutoBuy?: boolean;
  autoQueueBuild?: boolean;
  shopFocusSearch?: boolean;
  telemetryFpsShow?: number;
  telemetryPingShow?: number;
  telemetryNetShow?: number;
  telemetryNetDetailed?: boolean;
  clampHudUltrawide?: boolean;
  streamingMode?: boolean;
  muteUnfocused?: boolean;
  consoleEnabled?: boolean;
};

export type DeadlockGameplayStatus = {
  userConvarsFound: boolean;
  remoteUserConvarsFound: boolean;
  heroSettingsFound: boolean;
  machineConvarsFound: boolean;
  hasBaselineBackup: boolean;
  managedCount: number;
  live: DeadlockGameplayConfig;
};

export type DeadlockActionBind = {
  key: string;
  modifier?: string;
  key2?: string;
  modifier2?: string;
};

/** Empty maps are left out of what the app sends. */
export type DeadlockBindsConfig = {
  actions?: Record<string, DeadlockActionBind>;
  abilityQuickCast1?: number;
  abilityQuickCast2?: number;
  abilityQuickCast3?: number;
  abilityQuickCast4?: number;
  itemQuickCast?: number;
  altCastMode?: number;
  consoleBinds?: Record<string, string>;
};

export type DeadlockBindsStatus = {
  keybindsFileFound: boolean;
  userKeysFound: boolean;
  remoteUserKeysFound: boolean;
  hasBaselineBackup: boolean;
  managedCount: number;
  live: DeadlockBindsConfig;
};

export type DeadlockProfileDetail = {
  id: string;
  name: string;
  gameinfoMode: DeadlockGameInfoMode;
  gameinfoPgi: string | null;
  gameinfoCheck: DeadlockGameInfoCheck;
  gameinfo: DeadlockGameinfo;
  launchOptions: string;
  mods: DeadlockModView[];
  conflicts: DeadlockModConflict[];
  cfgFiles: DeadlockCfgFile[];
  clientVersion: string | null;
  performance: DeadlockPerfConfig;
  performanceStatus: DeadlockPerfStatus;
  hitsounds: DeadlockHitsoundConfig;
  hpBars: DeadlockHpBarConfig;
  crosshair: DeadlockCrosshairConfig;
  crosshairStatus: DeadlockCrosshairStatus;
  gameplay: DeadlockGameplayConfig;
  gameplayStatus: DeadlockGameplayStatus;
  binds: DeadlockBindsConfig;
  bindsStatus: DeadlockBindsStatus;
  keptMods?: DeadlockKeptMods;
  keptEdits?: DeadlockKeptEdits | null;
};

export type DeadlockVideoCleanupResult = {
  removedKeys: string[];
  detail: DeadlockProfileDetail;
};

export type DeadlockArchiveVpkEntry = {
  archivePath: string;
  title: string;
  bytes: number;
  filesCount: number;
  builtForClient?: string;
};

export type DeadlockModInstallOutcome =
  | { kind: "installed"; detail: DeadlockProfileDetail }
  | {
      kind: "chooseVpks";
      stagingId: string;
      archiveName: string;
      displayName: string;
      entries: DeadlockArchiveVpkEntry[];
    };

export type DeadlockLaunchSyncStatus = {
  profileOptions: string;
  steamOptions: string | null;
  inSync: boolean;
  steamRunning: boolean;
};

export type DeadlockSetLaunchResult = {
  launchOptions: string;
  steamWrite: SteamWriteStatus;
};

export async function getDeadlockLibrary(): Promise<DeadlockLibrary> {
  return call<DeadlockLibrary>("get_deadlock_library");
}

export async function getDeadlockProfileDetail(): Promise<DeadlockProfileDetail | null> {
  return call<DeadlockProfileDetail | null>("get_deadlock_profile_detail");
}

export async function captureDeadlockProfile(name: string): Promise<DeadlockLibrary> {
  return call<DeadlockLibrary>("capture_deadlock_profile", { name });
}

export async function createDeadlockProfile(
  name: string,
  activate = true,
): Promise<DeadlockLibrary> {
  return call<DeadlockLibrary>("create_deadlock_profile", { name, activate });
}

export async function switchDeadlockProfile(id: string): Promise<DeadlockLibrary> {
  return call<DeadlockLibrary>("switch_deadlock_profile", { id });
}

export async function renameDeadlockProfile(id: string, name: string): Promise<DeadlockLibrary> {
  return call<DeadlockLibrary>("rename_deadlock_profile", { id, name });
}

export async function deleteDeadlockProfile(id: string): Promise<DeadlockLibrary> {
  return call<DeadlockLibrary>("delete_deadlock_profile", { id });
}

/** Puts the player's changes back on the gameinfo.gi of an updated Deadlock. */
export async function repairDeadlockGameinfo(profileId: string): Promise<DeadlockProfileDetail> {
  return call<DeadlockProfileDetail>("repair_deadlock_gameinfo", { profileId });
}

/** Finishes a change that was cut off. True when it wrote something: the active profile may be another one. */
export async function finishDeadlockChange(): Promise<boolean> {
  return call<boolean>("finish_deadlock_change");
}

/** Saves gameinfo.gi and cfgs edited outside execs into the profile. Null when there is nothing to save. */
export async function takeInDeadlockEdits(profileId: string): Promise<DeadlockKeptEdits | null> {
  return call<DeadlockKeptEdits | null>("take_in_deadlock_edits", { profileId });
}

export async function resetDeadlockProfileGameinfoToStock(
  profileId: string,
): Promise<DeadlockProfileDetail> {
  return call<DeadlockProfileDetail>("reset_deadlock_profile_gameinfo_to_stock", { profileId });
}

/**
 * Reports `onGameBananaInstallProgress` stages up to `installing`; until then
 * `cancelDeadlockDownload` stops it and nothing is written.
 */
export async function installDeadlockGameBananaMod(
  id: number,
  fileId: number,
  section: GameBananaSection = "mod",
  profileId: string,
): Promise<DeadlockModInstallOutcome | { kind: "cancelled" }> {
  return call<DeadlockModInstallOutcome | { kind: "cancelled" }>(
    "install_deadlock_gamebanana_mod",
    {
      id,
      fileId,
      section,
      profileId,
    },
  );
}

/** Rejects with `DownloadFinished` when it is too late; the install then finishes. */
export async function cancelDeadlockDownload(
  id: number,
  fileId: number,
  section: GameBananaSection = "mod",
): Promise<void> {
  return call("cancel_deadlock_download", { id, fileId, section });
}

export async function importDeadlockModDialog(
  profileId: string,
): Promise<DeadlockModInstallOutcome | null> {
  return call<DeadlockModInstallOutcome | null>("import_deadlock_mod_dialog", { profileId });
}

export async function confirmDeadlockStagedMod(
  stagingId: string,
  selectedPaths: string[],
  profileId: string,
): Promise<DeadlockProfileDetail> {
  return call<DeadlockProfileDetail>("confirm_deadlock_staged_mod", {
    stagingId,
    selectedPaths,
    profileId,
  });
}

export async function cancelDeadlockStagedMod(stagingId: string): Promise<void> {
  return call<void>("cancel_deadlock_staged_mod", { stagingId });
}

export type DeadlockModSwitch = { id: string; enabled: boolean };

/** One change: all of it is done or nothing. `order` names every mod of the profile once. */
export async function setDeadlockMods(
  change: {
    switches: DeadlockModSwitch[];
    order?: string[] | null;
  },
  profileId: string,
): Promise<DeadlockProfileDetail> {
  return call<DeadlockProfileDetail>("set_deadlock_mods", {
    switches: change.switches,
    order: change.order ?? null,
    profileId,
  });
}

export async function removeDeadlockMod(
  modId: string,
  profileId: string,
): Promise<DeadlockProfileDetail> {
  return call<DeadlockProfileDetail>("remove_deadlock_mod", { modId, profileId });
}

export async function getDeadlockLaunchSyncStatus(): Promise<DeadlockLaunchSyncStatus> {
  return call<DeadlockLaunchSyncStatus>("get_deadlock_launch_sync_status");
}

export async function setDeadlockLaunchOptions(
  options: string,
  writeSteam: boolean,
  profileId: string,
): Promise<DeadlockSetLaunchResult> {
  return call<DeadlockSetLaunchResult>("set_deadlock_launch_options", {
    options,
    writeSteam,
    profileId,
  });
}

export async function adoptDeadlockSteamLaunchOptions(
  profileId: string,
): Promise<DeadlockSetLaunchResult> {
  return call<DeadlockSetLaunchResult>("adopt_deadlock_steam_launch_options", { profileId });
}

export async function getDeadlockCfgFiles(): Promise<DeadlockCfgFile[]> {
  return call<DeadlockCfgFile[]>("get_deadlock_cfg_files");
}

export async function saveDeadlockCfgFile(
  path: string,
  text: string,
  profileId: string,
): Promise<DeadlockCfgFile[]> {
  return call<DeadlockCfgFile[]>("save_deadlock_cfg_file", { path, text, profileId });
}

export async function deleteDeadlockCfgFile(
  path: string,
  profileId: string,
): Promise<DeadlockCfgFile[]> {
  return call<DeadlockCfgFile[]>("delete_deadlock_cfg_file", { path, profileId });
}

export async function setDeadlockPerfConfig(
  config: DeadlockPerfConfig,
  profileId: string,
): Promise<DeadlockProfileDetail> {
  return call<DeadlockProfileDetail>("set_deadlock_perf_config", { config, profileId });
}

export async function rebuildDeadlockPerfMods(profileId: string): Promise<DeadlockProfileDetail> {
  return call<DeadlockProfileDetail>("rebuild_deadlock_perf_mods", { profileId });
}

export async function cleanDeadlockVideoDeadKeys(
  profileId: string,
): Promise<DeadlockVideoCleanupResult> {
  return call<DeadlockVideoCleanupResult>("clean_deadlock_video_dead_keys", { profileId });
}

export async function importDeadlockConfigDialog(
  profileId: string,
): Promise<DeadlockConfigImportReview | null> {
  return call<DeadlockConfigImportReview | null>("import_deadlock_config_dialog", { profileId });
}

export async function applyDeadlockConfigImport(
  overrides: DeadlockPerfOverrides,
  extraConvars: Record<string, string>,
  packStagingId: string | null | undefined,
  selectedPackVpks: string[] | undefined,
  profileId: string,
): Promise<DeadlockProfileDetail> {
  return call<DeadlockProfileDetail>("apply_deadlock_config_import", {
    overrides,
    extraConvars,
    ...(packStagingId ? { packStagingId } : {}),
    ...(selectedPackVpks && selectedPackVpks.length > 0 ? { selectedPackVpks } : {}),
    profileId,
  });
}

export async function pickDeadlockHitsoundDialog(): Promise<DeadlockHitsoundAssetInfo | null> {
  return call<DeadlockHitsoundAssetInfo | null>("pick_deadlock_hitsound_dialog");
}

export async function importDeadlockHitsoundBytes(
  fileName: string,
  bytes: number[],
): Promise<DeadlockHitsoundAssetInfo> {
  return call<DeadlockHitsoundAssetInfo>("import_deadlock_hitsound_bytes", { fileName, bytes });
}

export async function previewComfigSound(hash: string): Promise<ArrayBuffer> {
  return call<ArrayBuffer>("preview_comfig_sound", { hash });
}

export async function importDeadlockComfigSound(
  hash: string,
  name: string,
): Promise<DeadlockHitsoundAssetInfo> {
  return call<DeadlockHitsoundAssetInfo>("import_deadlock_comfig_sound", { hash, name });
}

export async function deadlockSoundMods(): Promise<DeadlockSoundMod[]> {
  return call<DeadlockSoundMod[]>("deadlock_sound_mods");
}

export async function previewDeadlockSoundMod(
  file: number,
  pack: string,
  sound: DeadlockHitsoundSlotKind,
): Promise<ArrayBuffer> {
  return call<ArrayBuffer>("preview_deadlock_sound_mod", { file, pack, sound });
}

export async function importDeadlockSoundMod(
  file: number,
  pack: string,
  sound: DeadlockHitsoundSlotKind,
  name: string,
): Promise<DeadlockHitsoundAssetInfo> {
  return call<DeadlockHitsoundAssetInfo>("import_deadlock_sound_mod", { file, pack, sound, name });
}

export async function inspectDeadlockHitsoundSource(
  source: DeadlockHitsoundSource,
): Promise<DeadlockHitsoundWaveform | null> {
  return call<DeadlockHitsoundWaveform | null>("inspect_deadlock_hitsound_source", { source });
}

export async function renderDeadlockHitsoundPreview(
  slot: DeadlockHitsoundSlot,
): Promise<ArrayBuffer> {
  return call<ArrayBuffer>("render_deadlock_hitsound_preview", { slot });
}

export async function setDeadlockHitsoundsConfig(
  config: DeadlockHitsoundConfig,
  profileId: string,
): Promise<DeadlockProfileDetail> {
  return call<DeadlockProfileDetail>("set_deadlock_hitsounds_config", { config, profileId });
}

export async function setDeadlockHpBarsConfig(
  config: DeadlockHpBarConfig,
  profileId: string,
): Promise<DeadlockProfileDetail> {
  return call<DeadlockProfileDetail>("set_deadlock_hpbars_config", { config, profileId });
}

export async function setDeadlockCrosshairConfig(
  config: DeadlockCrosshairConfig,
  profileId: string,
): Promise<DeadlockProfileDetail> {
  return call<DeadlockProfileDetail>("set_deadlock_crosshair_config", { config, profileId });
}

export async function setDeadlockGameplayConfig(
  config: DeadlockGameplayConfig,
  profileId: string,
): Promise<DeadlockProfileDetail> {
  return call<DeadlockProfileDetail>("set_deadlock_gameplay_config", { config, profileId });
}

export async function setDeadlockBindsConfig(
  config: DeadlockBindsConfig,
  profileId: string,
): Promise<DeadlockProfileDetail> {
  return call<DeadlockProfileDetail>("set_deadlock_binds_config", { config, profileId });
}

export type DeadlockExternalManagerKind = "deadlockModManager" | "grimoire";

export type DetectedDeadlockManager = {
  kind: DeadlockExternalManagerKind;
  name: string;
  rootPath: string;
  summary: string;
  profileCount: number;
  modCount: number;
};

export type DeadlockImportSourceKind =
  "deadlockModManager" | "grimoire" | "modInterchange" | "portableProfile" | "communitySetup";

export type DeadlockImportModStatus =
  | "local"
  | "gameBananaExact"
  | "gameBananaUpgraded"
  | "gameBananaPending"
  | "missing"
  | "unresolvable";

export type DeadlockImportGameBananaRef = {
  submissionId: number;
  section: string;
  fileId?: number | null;
  resolvedFileId?: number | null;
  resolvedFileName?: string | null;
  vpkStem?: string | null;
  pageUrl: string;
};

export type DeadlockImportModEntry = {
  key: string;
  name: string;
  author?: string | null;
  category?: string | null;
  enabled: boolean;
  order: number;
  status: DeadlockImportModStatus;
  fileName?: string | null;
  bytes?: number | null;
  note?: string | null;
  gamebanana?: DeadlockImportGameBananaRef | null;
};

export type DeadlockImportProfileOption = {
  key: string;
  name: string;
  active: boolean;
  modKeys: string[];
  modEnabled: Record<string, boolean>;
  crosshair?: DeadlockCrosshairConfig | null;
  autoexecCommands?: string[];
};

export type DeadlockImportCfgEntry = {
  path: string;
  text: string;
  lineCount: number;
};

export type DeadlockSetupImportReview = {
  stagingId: string;
  sourceKind: DeadlockImportSourceKind;
  sourceLabel: string;
  suggestedProfileName: string;
  profiles?: DeadlockImportProfileOption[];
  selectedProfileKey?: string | null;
  mods: DeadlockImportModEntry[];
  crosshair?: DeadlockCrosshairConfig | null;
  perfReview?: DeadlockConfigImportReview | null;
  gameplay?: DeadlockGameplayConfig | null;
  binds?: DeadlockBindsConfig | null;
  cfgFiles?: DeadlockImportCfgEntry[];
  warnings?: string[];
};

export type DeadlockSetupImportTarget =
  { kind: "createNew"; name: string; activate: boolean } | { kind: "activeProfile" };

export type DeadlockSetupImportSelection = {
  stagingId: string;
  target: DeadlockSetupImportTarget;
  selectedModKeys: string[];
  enabledModKeys: string[];
  importCrosshair: boolean;
  crosshairOverride?: DeadlockCrosshairConfig | null;
  importPerf: boolean;
  importGameplay: boolean;
  importBinds: boolean;
  selectedCfgPaths: string[];
  autoexecCommandsOverride?: string[] | null;
};

export type DeadlockSetupImportResult = {
  library: DeadlockLibrary;
  detail: DeadlockProfileDetail;
  importedMods: number;
  downloadedMods: number;
  skippedMods?: string[];
  appliedSections?: string[];
};

export type DeadlockSetupImportProgress = {
  current: number;
  total: number;
  modName: string;
  stage: "downloading" | "extracting";
};

const DEADLOCK_SETUP_IMPORT_PROGRESS_EVENT = "deadlock-setup-import-progress";

export async function detectDeadlockExternalManagers(): Promise<DetectedDeadlockManager[]> {
  return call<DetectedDeadlockManager[]>("detect_deadlock_external_managers");
}

export async function inspectDeadlockManagerImport(
  kind: DeadlockExternalManagerKind,
  path: string,
): Promise<DeadlockSetupImportReview> {
  return call<DeadlockSetupImportReview>("inspect_deadlock_manager_import", { kind, path });
}

export async function pickDeadlockSetupImportDialog(
  mode: "file" | "folder",
): Promise<DeadlockSetupImportReview | null> {
  return call<DeadlockSetupImportReview | null>("pick_deadlock_setup_import_dialog", { mode });
}

export async function inspectDeadlockShareCode(code: string): Promise<DeadlockSetupImportReview> {
  return call<DeadlockSetupImportReview>("inspect_deadlock_share_code", { code });
}

export async function discardDeadlockSetupImport(stagingId: string): Promise<void> {
  await call<void>("discard_deadlock_setup_import", { stagingId });
}

export async function applyDeadlockSetupImport(
  selection: DeadlockSetupImportSelection,
  profileId: string | null,
): Promise<DeadlockSetupImportResult> {
  return call<DeadlockSetupImportResult>("apply_deadlock_setup_import", { selection, profileId });
}

export async function onDeadlockSetupImportProgress(
  handler: (progress: DeadlockSetupImportProgress) => void,
): Promise<() => void> {
  return listen<DeadlockSetupImportProgress>(DEADLOCK_SETUP_IMPORT_PROGRESS_EVENT, (event) => {
    handler(event.payload);
  });
}

/** Whose files the scene draws from: the profile's, the untouched game's, or those plus one mod. */
export type SceneLook =
  | { kind: "profile" }
  | { kind: "stock" }
  | { kind: "mod"; id: string }
  /** The profile with some mods switched on and others off. */
  | { kind: "with"; on: string[]; off: string[] }
  /** The profile with a HUD from `previewHud` in place of its own. */
  | { kind: "hud"; id: string }
  /** The profile with a kept HUD copy (`HudBackup.id`) in place of its own. */
  | { kind: "hudCopy"; id: string };

export type SceneSlot = "primary" | "secondary" | "melee" | "pda" | "pda2" | "building";

export type SceneWeapon = {
  /** TF2's item definition index. */
  item: number;
  name: string;
  slot: SceneSlot;
  /** The weapon every player owns in this slot. */
  stock: boolean;
  /** Backpack picture path for `getInventoryIcons`. */
  icon?: string | null;
  /** GameBanana's category for this weapon, when it has one. */
  category?: number | null;
  /** Installed mods that change this weapon, on or off. */
  mods: string[];
  /** Its weapon script, such as `tf_weapon_bat`, which crosshair packs go by. */
  script?: string | null;
  /** Its own crosshair, as a part of TF2's `sprites/crosshairs` picture. */
  crosshair?: { x: number; y: number; width: number; height: number } | null;
  /** Full ammo; null for a weapon that uses none. `clip` is null without a clip. */
  ammo?: { clip: number | null; reserve: number } | null;
};

export type SceneClass = {
  id: string;
  /** GameBanana's player model category for this class. */
  category?: number | null;
  weapons: SceneWeapon[];
  /** Installed mods that change this class's body, on or off. */
  mods: string[];
};

export type SceneTouch = {
  kind:
    | "body"
    | "weapon"
    | "building"
    | "hands"
    | "cosmetic"
    | "projectile"
    | "effect"
    | "sound"
    | "hud"
    | "map"
    | "other";
  /** What players call it; a weapon's is the same as its `SceneWeapon.name`. */
  name?: string | null;
  class?: string | null;
  item?: number | null;
  by: ("model" | "texture" | "animation")[];
  /** Today's TF2 no longer loads these files. */
  ignored?: boolean;
};

export type SceneMod = {
  id: string;
  name: string;
  enabled: boolean;
  picture?: string | null;
  touches: SceneTouch[];
  /** `switch` can be turned on, off and removed; null can only be shown. */
  manage: "switch" | "remove" | null;
  /** Why choosing this mod may show no change on the figure. */
  note?: "sound" | "effect" | "needsPreload" | "ignored" | null;
};

/** `kind`: `team` has room for the line-up, `view` is seen from your own eyes. */
export type ScenePlace = { id: string; name: string; kind: string };

export type SceneState = {
  /** False when TF2's files cannot be read. */
  available: boolean;
  classes: SceneClass[];
  mods: SceneMod[];
  places: ScenePlace[];
};

export async function sceneState(): Promise<SceneState> {
  return call<SceneState>("scene_state");
}

/** A class holding one weapon; `item` null is what it holds by itself. */
export async function sceneCharacter(
  cls: string,
  item: number | null,
  look: SceneLook,
): Promise<ArrayBuffer> {
  return call<ArrayBuffer>("scene_character", { class: cls, item, look });
}

/** The first-person arms and weapon of one class. */
export async function sceneHands(
  cls: string,
  item: number | null,
  look: SceneLook,
): Promise<ArrayBuffer> {
  return call<ArrayBuffer>("scene_hands", { class: cls, item, look });
}

export async function sceneProp(model: string, look: SceneLook): Promise<ArrayBuffer> {
  return call<ArrayBuffer>("scene_prop", { model, look });
}

export async function scenePlace(id: string): Promise<ArrayBuffer> {
  return call<ArrayBuffer>("scene_place", { id });
}

export async function sceneHud(look: SceneLook): Promise<ArrayBuffer> {
  return call<ArrayBuffer>("scene_hud", { look });
}

export type DeadlockSceneLook =
  | { kind: "profile" }
  | { kind: "stock" }
  | { kind: "mod"; id: string }
  /** The profile with some mods switched on and others off. */
  | { kind: "with"; on: string[]; off: string[] };

export type DeadlockSceneHero = {
  /** The game's own name for it, such as `hero_inferno`. */
  id: string;
  name: string;
  /** GameBanana's category with this hero's skins, when there is one. */
  category?: number | null;
};

export type DeadlockSceneTouch = {
  kind: "model" | "texture" | "effect" | "sound" | "portrait" | "hud" | "map" | "other";
  /** The hero it changes; none for what belongs to no hero, or to most of them. */
  hero?: string | null;
  /** How many files that is. */
  files: number;
};

/** Files of another installed mod, on or off, that this one has as well. */
export type DeadlockSceneShare = DeadlockSceneTouch & { id: string };

export type DeadlockSceneMod = {
  id: string;
  name: string;
  enabled: boolean;
  touches: DeadlockSceneTouch[];
  shares: DeadlockSceneShare[];
};

/** `kind`: in `hero` one hero stands in full, `view` is seen over your hero's shoulder. */
export type DeadlockScenePlace = { id: string; name: string; kind: "hero" | "view" };

export type DeadlockSceneState = {
  /** False when Deadlock's files cannot be read. */
  available: boolean;
  heroes: DeadlockSceneHero[];
  mods: DeadlockSceneMod[];
  places: DeadlockScenePlace[];
};

export async function deadlockSceneState(): Promise<DeadlockSceneState> {
  return call<DeadlockSceneState>("deadlock_scene_state");
}

export async function deadlockSceneHero(
  hero: string,
  look: DeadlockSceneLook,
): Promise<ArrayBuffer> {
  return call<ArrayBuffer>("deadlock_scene_hero", { hero, look });
}

export async function deadlockScenePlace(
  id: string,
  look: DeadlockSceneLook,
): Promise<ArrayBuffer> {
  return call<ArrayBuffer>("deadlock_scene_place", { id, look });
}

/** The small picture the game shows for a hero, with the profile's mods. */
export async function deadlockScenePortrait(hero: string): Promise<ArrayBuffer> {
  return call<ArrayBuffer>("deadlock_scene_portrait", { hero });
}

/** The font of a label in the profile's HUD. */
export async function sceneHudFont(file: string, label: string): Promise<ArrayBuffer> {
  return call<ArrayBuffer>("scene_hud_font", { file, label });
}
