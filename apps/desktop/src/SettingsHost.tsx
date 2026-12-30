import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { BindsPane } from "./BindsPane";
import { CfgOverridesAlert } from "./components/CfgSourcesPanel";
import type { CopySettingsSource } from "./components/CopySettings";
import { ModImportDialog } from "./components/ModImportDialog";
import { SettingsDraftBoundary } from "./components/SettingsDraftBoundary";
import { Loading, LoadingState } from "./components/ui/Spinner";
import { useToast } from "./components/ui/Toast";
import { AppStatusProvider, useAppStatus } from "./hooks/useAppStatus";
import { AutosaveActivity } from "./hooks/useAutosave";
import { useHudResources } from "./hooks/useHudResources";
import { useInventoryDraftGuard } from "./hooks/useInventoryDraftGuard";
import { useModImportReview } from "./hooks/useModImportReview";
import { useOpenLink } from "./hooks/useOpenLink";
import type { SetOperationError } from "./hooks/useOperationErrors";
import { useReadOnReturn } from "./hooks/useReadOnReturn";
import { InventoryPane } from "./InventoryPane";
import { LaunchPane } from "./LaunchPane";
import type { Api } from "./lib/api";
import { bindsFilePath, shouldSyncTrackedBinds } from "./lib/binds-ui";
import {
  type ContentIndex,
  type CrosshairSourceStatus,
  type FilesContext,
  type FilesSource,
  type GameBananaDownloadVariant,
  type GameResolution,
  isTauri,
  type LaunchSyncStatus,
  type ModImportReview,
  type ModRecord,
  type ModsCatalog,
  type PreloaderReport,
  type PreloaderStatusPayload,
  type ProfileDetail,
  parseInvokeError,
  type SettingsCopyScope,
  type SteamWriteStatus,
  type StockCrosshairSprite,
} from "./lib/bridge";
import { showModsInCasual } from "./lib/casual-ui";
import { withoutLines } from "./lib/cfg-lines";
import { cfgProvenance } from "./lib/cfg-provenance";
import { CFG_INCOMPLETE_MESSAGE, mapsFromFiles, usesCfgState } from "./lib/cfg-state";
import { useAddChecks, useChecks } from "./lib/checks";
import {
  type ComfigUiState,
  canUseTransparentViewmodels,
  defaultComfigState,
} from "./lib/comfig-ui";
import { type CopyFeedback, copyButtonLabel, copyToClipboard } from "./lib/copy-ui";
import { monitorSize, resolveGameSize } from "./lib/crosshair-size";
import { analyzeFilesSnapshot } from "./lib/files-analysis";
import {
  createFilesDraftStore,
  type DirtyFileDraft,
  type FilesDraftStore,
} from "./lib/files-drafts";
import { cfgHudFolder } from "./lib/files-reference";
import { blockingFindingsForFile, cfgFileMeta, hitAnalysisLimit } from "./lib/files-ui";
import { gameplayPath } from "./lib/gameplay-ui";
import { hudOverlayCrosshairState, hudShownName } from "./lib/hud-ui";
import { recommendedLaunchOptions } from "./lib/launch-ui";
import { modChecks } from "./lib/mod-checks";
import {
  installedModSelection,
  type ModInstallFailure,
  type ModInstallResult,
  type ModSelection,
  PRELOADER_REPO_URL,
  visibleModSelection,
} from "./lib/mods-ui";
import type { SceneModChange } from "./lib/scene-ui";
import { SettingsBusyQueue } from "./lib/settings-busy-ui";
import { createSettingsDraftStore, type SettingsDraftStore } from "./lib/settings-drafts";
import {
  type CfgText,
  readSettingsSnapshot,
  type SettingsLoadSnapshot,
  withUnchanged,
} from "./lib/settings-loading";
import {
  homePanel,
  SETTINGS_TAB_LABELS,
  type SettingsTab,
  settingsSurface,
} from "./lib/settings-ui";
import type { IncomingSounds } from "./lib/sound-library";
import { prefetchViewmodelCatalog } from "./lib/viewmodel-catalog-cache";
import { ModsPane } from "./ModsPane";
import { SoundsPane } from "./SoundsPane";
import { hudSteps } from "./scene/hudSteps";
import { modSteps, type SetMods } from "./scene/modSteps";
import type { HomePanes } from "./scene/panel/host";
import { PanelNotice } from "./scene/panel/Panel";
import type { HudSaving } from "./scene/panel/useHudLook";
import type { View } from "./scene/stage";
import { UndoButton } from "./scene/UndoButton";
import { UndoContext, useSceneUndo } from "./scene/useSceneUndo";

/** The editor and the backpack undo their own steps. */
const OWN_UNDO: ReadonlySet<SettingsTab> = new Set(["files", "inventory"]);
const TEAM_VIEW: View = { at: "team" };
const SETTLE_POLL_MS = 100;
const SETTLE_LIMIT_MS = 5_000;
const PROFILE_CHANGED = "The active profile changed while it was downloading.";

const ScenePane = lazy(() => import("./scene/ScenePane"));
const FilesPane = lazy(() =>
  import("./FilesPane").then((module) => ({ default: module.FilesPane })),
);

export function SettingsHost({
  api,
  filesDraftStore: suppliedFilesDraftStore,
  filesSaver,
  filesCloseReady = true,
  settingsDraftStore: suppliedSettingsDraftStore,
  tab,
  activeProfileId,
  activeProfileName,
  visible = true,
  running,
  externalBusy,
  refreshKey,
  bindSyncRequest,
  bindSyncChanges,
  onBindSyncHandled,
  onBusyChange,
  onWriteBusyChange,
  onPendingChange,
  onSettledChange,
  onRecoveryChange,
  onError,
  onNavigate,
  homeView = TEAM_VIEW,
  onHomeView,
  onHudReviewRequired,
  launchSync = null,
  onLaunchOptionsSaved,
}: {
  api: Api;
  filesDraftStore?: FilesDraftStore;
  filesCloseReady?: boolean;
  settingsDraftStore?: SettingsDraftStore;
  filesSaver?: { current: ((draft: DirtyFileDraft) => Promise<boolean>) | null };
  tab: SettingsTab;
  /** Selection from the library, available before the detail IPC finishes. */
  activeProfileId?: string | null;
  activeProfileName?: string | null;
  /** Global pages retain drafts but release auditions, key capture and reads. */
  visible?: boolean;
  running: boolean;
  externalBusy: boolean;
  refreshKey: string | number;
  bindSyncRequest: number | null;
  /** Binds TF2 changed in config.cfg; only these keys follow it. */
  bindSyncChanges?: Readonly<Record<string, string | null>>;
  onBindSyncHandled: (request: number) => void;
  onBusyChange: (busy: boolean) => void;
  onWriteBusyChange?: (busy: boolean) => void;
  onPendingChange?: (pending: boolean) => void;
  /** True once the selected profile's settings have loaded or failed to load. */
  onSettledChange?: (settled: boolean) => void;
  onRecoveryChange?: (recovery: boolean) => void;
  onError: SetOperationError;
  onNavigate?: (tab: SettingsTab) => void;
  /** Where the player is on Home. */
  homeView?: View;
  onHomeView?: (view: View) => void;
  onHudReviewRequired?: (profileId: string) => void;
  /** App's comparison of the active profile with Steam's saved launch options. */
  launchSync?: LaunchSyncStatus | null;
  /** Re-read that comparison after a launch options save or Steam write. */
  onLaunchOptionsSaved?: () => void;
}) {
  const { error, dismissError } = useAppStatus();
  // A panel's tab is Home with that panel open.
  const surface = settingsSurface(tab);
  const onHome = visible && surface === "home";
  const toast = useToast();
  const openLink = useOpenLink(api.openExternal);
  const [queueBusy, setQueueBusy] = useState(false);
  const [loadedDetail, setDetail] = useState<ProfileDetail | null>(null);
  const [files, setFiles] = useState<CfgText[]>([]);
  const [filesContext, setFilesContext] = useState<FilesContext | null>(null);
  const [filesInspection, setFilesInspection] = useState<{
    files: CfgText[];
    detail: ProfileDetail;
    context: FilesContext;
  } | null>(null);
  const [filesLimited, setFilesLimited] = useState(false);
  const [cfgReadProblem, setCfgReadProblem] = useState<string | null>(null);
  const [cfgProblemPath, setCfgProblemPath] = useState<string | null>(null);
  const [copyCfgPathStatus, setCopyCfgPathStatus] = useState<CopyFeedback>("idle");
  const [cfgSnapshotProfileId, setCfgSnapshotProfileId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<{
    profileId: string | null;
    message: string;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const loadBlocked = useRef(true);
  /** The reload inputs whose load has finished; null while one is owed. */
  const [settledLoadKey, setSettledLoadKey] = useState<string | null>(null);
  const loadKey = JSON.stringify([refreshKey, bindSyncRequest, running, externalBusy]);
  // Known in the render that asks for the reload, before its effect starts it.
  const awaitingReload = !externalBusy && settledLoadKey !== loadKey;
  const detailRef = useRef<ProfileDetail | null>(null);
  const launchRef = useRef(recommendedLaunchOptions());
  const launchSeedRef = useRef(recommendedLaunchOptions());
  const localFilesDraftStore = useRef(createFilesDraftStore()).current;
  const filesDraftStore = suppliedFilesDraftStore ?? localFilesDraftStore;
  const visited = useRef({ profile: null as string | null, tabs: new Set<SettingsTab>() });
  const [comfig, setComfig] = useState<ComfigUiState>(defaultComfigState);
  const [launch, setLaunch] = useState(recommendedLaunchOptions);
  /** What the profile actually holds — the pane's draft is diffed against it. */
  const [launchSeed, setLaunchSeed] = useState(recommendedLaunchOptions);
  const [launchSaved, setLaunchSaved] = useState<{ sent: string; saved: string } | null>(null);
  const [steamWrite, setSteamWrite] = useState<SteamWriteStatus | null>(null);
  const [stockSprites, setStockSprites] = useState<Record<string, StockCrosshairSprite> | null>(
    null,
  );
  const [crosshairContent, setCrosshairContent] = useState<ContentIndex | null>(null);
  const [crosshairSourceStatus, setCrosshairSourceStatus] = useState<CrosshairSourceStatus | null>(
    null,
  );
  const stockSpritesRequested = useRef(false);
  const [gameResolution, setGameResolution] = useState<GameResolution | null>(null);
  const [packPreviews, setPackPreviews] = useState<Record<string, StockCrosshairSprite> | null>(
    null,
  );
  const [modsPayload, setModsPayload] = useState<PreloaderStatusPayload | null>(null);
  const [modsCatalog, setModsCatalog] = useState<ModsCatalog | null>(null);
  const [modsLoading, setModsLoading] = useState(false);
  const [modsReport, setModsReport] = useState<PreloaderReport | null>(null);
  const [modsHudImportRequired, setModsHudImportRequired] = useState<string | null>(null);
  // A pack another pane named as conflicting, to show in Mods → Custom packs.
  const [modsPackFocus, setModsPackFocus] = useState<{ pack: string; key: number } | null>(null);
  const openModsPack = useCallback(
    (pack: string) => {
      setModsPackFocus((current) => ({ pack, key: (current?.key ?? 0) + 1 }));
      onNavigate?.("mods");
    },
    [onNavigate],
  );
  // A GameBanana hit or kill sound on its way to the Sounds library.
  const [incomingSounds, setIncomingSounds] = useState<IncomingSounds | null>(null);
  const incomingSoundsKey = useRef(0);
  const clearIncomingSounds = useCallback(
    (key: number) => setIncomingSounds((current) => (current?.key === key ? null : current)),
    [],
  );
  const [hudSaving, setHudSaving] = useState<{ saving: HudSaving; own: object } | null>(null);
  const modImport = useModImportReview(api, activeProfileId, visible);
  const [settingsBusyQueue] = useState(() => new SettingsBusyQueue(setQueueBusy));
  /** Rejects obsolete profile snapshots. */
  const loadRequest = useRef(0);
  const published = useRef<SettingsLoadSnapshot | null>(null);
  // The header switches with the library selection. Suppress the old profile's
  // entire snapshot in the same render, before any async reload can fail.
  const identityPending = activeProfileId !== undefined && loadedDetail?.id !== activeProfileId;
  const detail = identityPending ? null : loadedDetail;
  const shownLoadError =
    loadError && (activeProfileId === undefined || loadError.profileId === activeProfileId)
      ? loadError.message
      : null;

  const [localSettingsDraftStore] = useState(createSettingsDraftStore);
  const settingsDraftStore = suppliedSettingsDraftStore ?? localSettingsDraftStore;
  const inventoryDraftGuard = useInventoryDraftGuard(settingsDraftStore);
  useEffect(
    () => settingsDraftStore.registerWriteGuard(() => settingsBusyQueue.active),
    [settingsDraftStore, settingsBusyQueue],
  );
  useEffect(() => {
    const report = () => onPendingChange?.(settingsDraftStore.getSnapshot().length > 0);
    report();
    const stop = settingsDraftStore.subscribe(report);
    return () => {
      stop();
      onPendingChange?.(false);
    };
  }, [settingsDraftStore, onPendingChange]);

  // Read the installed Viewmodels catalog in the background so the pane opens ready.
  // It waits while TF2 runs, keeping the extra disk work away from the game.
  useEffect(() => {
    if (activeProfileId && !running) prefetchViewmodelCatalog(api.getViewmodelSourceCatalog);
  }, [api, activeProfileId, running]);

  const repairBusy = modsPayload?.repairInProgress === true;
  useEffect(() => {
    onRecoveryChange?.(modsPayload?.recoveryRequired === true);
    return () => onRecoveryChange?.(false);
  }, [onRecoveryChange, modsPayload?.recoveryRequired]);

  // Queue work and Steam verification both own the write surface. Reflect both
  // in App so launch, profile switches, update install, and every pane disable
  // together instead of only locking controls in the Mods pane.
  useEffect(() => {
    onBusyChange(queueBusy || repairBusy);
  }, [onBusyChange, queueBusy, repairBusy]);
  useEffect(() => {
    onWriteBusyChange?.(queueBusy);
    return () => onWriteBusyChange?.(false);
  }, [onWriteBusyChange, queueBusy]);

  // A write in flight when this host unmounts still calls release() on the dead
  // instance, which would otherwise leave App.settingsBusy latched true.
  useEffect(() => {
    return () => {
      onBusyChange(false);
    };
  }, [onBusyChange]);

  // Undo can start a write long after the click that made its step.
  const outside = useRef({ externalBusy, awaitingReload });
  outside.current = { externalBusy, awaitingReload };
  const busy = externalBusy || queueBusy || repairBusy || loading;
  // A switch leaves the old pane visible until its replacement snapshot loads.
  // Own saves keep inputs live so their responses cannot interrupt newer edits.
  const inputsBlocked =
    !filesCloseReady ||
    externalBusy ||
    awaitingReload ||
    (!queueBusy && (loadBlocked.current || loading || loadError !== null));
  const layer = detail?.layer ?? "comfig";
  // Part of every pane's draft key: switching profiles must discard the drafts
  // on screen, even when the two profiles hold identical content.
  const profileId = detail?.id ?? null;
  const [, render] = useState(0);
  const undo = useSceneUndo(profileId, (label, reason) =>
    toast.failSave(reason, `Could not undo ${label}`, "undo", false),
  );
  // Whether the workspace shows a pane rather than a whole-surface wait.
  const settled = !(identityPending && !shownLoadError) && !(!profileId && loading);
  useEffect(() => {
    onSettledChange?.(settled);
  }, [settled, onSettledChange]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Profile changes invalidate guidance from the previous import attempt.
  useEffect(() => setModsHudImportRequired(null), [profileId]);
  // An import refused because the pick belongs in Mods, kept on its pane.
  const [modsImportHint, setModsImportHint] = useState<{
    tab: "hud" | "viewmodels";
    message: string;
  } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the notice belongs to the profile it was raised in.
  useEffect(() => setModsImportHint(null), [profileId]);
  const hud = useHudResources(
    api,
    profileId,
    visible && tab === "hud" && !externalBusy,
    refreshKey,
  );
  // Without its list of HUDs open, Home needs only the local HUD and its schema;
  // catalog and popularity reads wait for the list of HUDs.
  const localHud = onHome && tab !== "hud";
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey explicitly re-reads local HUD state after external profile changes.
  useEffect(() => {
    if (localHud && profileId) void hud.reloadLocal();
  }, [localHud, profileId, refreshKey, hud.reloadLocal]);
  const { installed: installedHud, installedName } = hud.state;
  const knownHuds =
    hud.catalog.length === 0 && installedHud && installedName
      ? [{ id: installedHud.id, name: installedName }]
      : hud.catalog;
  const maps = useMemo(
    () => mapsFromFiles(files, layer, detail?.files, detail ?? undefined),
    [files, layer, detail],
  );
  // Only the visible pane pays for the extra override probe.
  const provenanceTab = visible && !filesLimited && tab !== "home" ? tab : null;
  const provenance = useMemo(
    () =>
      provenanceTab
        ? cfgProvenance({
            files,
            layer,
            tab: provenanceTab,
            managedPath: gameplayPath(layer),
            effective: maps.effective,
            effectiveSources: maps.effectiveSources,
            complete: maps.complete,
            inventory: detail?.files,
            hudProjection: detail ?? undefined,
            hudId: detail?.selectedHudRoot ?? cfgHudFolder(detail?.files ?? [], detail?.hud),
          })
        : null,
    [provenanceTab, files, layer, maps, detail],
  );
  const [filesReviewTarget, setFilesReviewTarget] = useState<{
    id: number;
    path: string;
    line: number;
  } | null>(null);
  const filesReviewSequence = useRef(0);
  const openCfgSource = onNavigate
    ? (path: string, line: number) => {
        setFilesReviewTarget({ id: ++filesReviewSequence.current, path, line });
        onNavigate("files");
      }
    : undefined;
  const cfgComplete = useRef(maps.complete);
  cfgComplete.current = maps.complete && !filesLimited;
  const cfgNow = useRef({ files, layer, detail });
  cfgNow.current = { files, layer, detail };
  const cfgReason = useRef(maps.reason);
  cfgReason.current = cfgReadProblem ?? maps.reason;

  async function reload(opts?: {
    syncBinds?: boolean;
    bindChanges?: Readonly<Record<string, string | null>>;
  }) {
    // Every profile file is a separate IPC round trip, so a switch can easily
    // start a second reload that finishes first. Without this token the slower
    // (older) load writes the previous profile's files into state — and the
    // panes would then save profile A's content into profile B.
    const request = ++loadRequest.current;
    const stale = () => request !== loadRequest.current;

    readingProfile();
    loadBlocked.current = true;
    setLoading(true);
    try {
      const snapshot = await readSettingsSnapshot(api, {
        isStale: stale,
        syncBinds: opts?.syncBinds === true && !running,
        bindChanges: opts?.bindChanges ?? {},
      });
      return snapshot && publish(snapshot);
    } catch (err) {
      if (!stale()) {
        loadBlocked.current = true;
        setLoadError({
          profileId:
            activeProfileId !== undefined ? activeProfileId : (detailRef.current?.id ?? null),
          message: err instanceof Error ? err.message : "Could not load settings.",
        });
      }
      throw err;
    } finally {
      if (!stale()) setLoading(false);
    }
  }

  /** Publish every seed in the same React batch, only after the complete read. */
  function publish(snapshot: SettingsLoadSnapshot) {
    const {
      detail: next,
      context,
      files: nextFiles,
      inspectedFiles: loaded,
      missing,
      incomplete: incompleteCfg,
      incompleteReason,
      comfigState: state,
      launchOptions: nextLaunch,
    } = snapshot;
    const changedProfile = detailRef.current?.id !== next?.id;
    if (changedProfile || launchRef.current === launchSeedRef.current) {
      launchRef.current = nextLaunch;
      setLaunch(nextLaunch);
    }
    if (changedProfile) {
      setLaunchSaved(null);
      setSteamWrite(null);
      setModsPayload(null);
    }
    launchSeedRef.current = nextLaunch;
    detailRef.current = next;
    setDetail(next);
    // An incomplete read cannot replace a known CFG snapshot. Keep same-
    // profile values visibly stale and blocked; never carry them to another
    // profile. Other pane seeds can still publish from the verified detail.
    if (!incompleteCfg) {
      setFiles(nextFiles);
      setCfgSnapshotProfileId(next?.id ?? null);
    } else if (changedProfile) {
      setFiles([]);
      setCfgSnapshotProfileId(null);
    }
    setFilesInspection(
      incompleteCfg && next && context ? { files: loaded, detail: next, context } : null,
    );
    setFilesContext(context);
    if (!incompleteCfg) {
      for (const file of nextFiles)
        filesDraftStore.read(next?.id ?? null, file.path, file.text, file.source);
      filesDraftStore.markMissing(next?.id ?? null, new Set(nextFiles.map((file) => file.path)));
    }
    setFilesLimited(incompleteCfg);
    setCfgReadProblem(incompleteReason);
    setCfgProblemPath(missing[0] ?? null);
    setCopyCfgPathStatus("idle");
    setComfig(
      state
        ? {
            preset: state.preset,
            modules: state.modules,
            addons: state.addons,
            supportedLoader: state.supportedLoader,
            release: state.release,
          }
        : defaultComfigState(),
    );
    setLaunchSeed(nextLaunch);
    published.current = snapshot;
    loadBlocked.current = false;
    setLoadError(null);
    onError(null, "settings:read");
    return !incompleteCfg;
  }

  /**
   * Shows what was changed outside execs. Nothing locks and nothing waits for it;
   * when it can't be read, what is shown stays and the next read tells why.
   */
  async function readAgain() {
    const request = loadRequest.current;
    const stale = () => request !== loadRequest.current;
    try {
      const read = await readSettingsSnapshot(api, { isStale: stale, syncBinds: false });
      if (!read || stale()) return;
      const next = withUnchanged(published.current, read);
      if (next !== published.current || loadBlocked.current) publish(next);
    } catch {}
  }
  const readingAgain = useRef<Promise<void> | null>(null);
  const readingProfile = useReadOnReturn({
    blocked: running || busy || awaitingReload,
    saving: () => settingsBusyQueue.active,
    read: () => {
      readingAgain.current = readAgain().finally(() => {
        readingAgain.current = null;
      });
      if (visible && tab === "crosshair" && detail?.crosshair) void readCrosshairSources();
    },
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh exactly when the profile/TF2 state key changes.
  useEffect(() => {
    if (externalBusy) {
      return;
    }
    let cancelled = false;
    const syncBinds = shouldSyncTrackedBinds(bindSyncRequest, running);
    const operation = syncBinds
      ? settingsBusyQueue.run(async () => {
          if (cancelled) {
            return;
          }
          // The load's completeness decides whether the sync request is handled.
          return reload({ syncBinds: true, bindChanges: bindSyncChanges });
        })
      : reload();
    operation
      .then((complete) => {
        if (!cancelled) {
          onError(null, "settings:read");
          if (syncBinds && complete && bindSyncRequest !== null) {
            onBindSyncHandled(bindSyncRequest);
          }
          setSettledLoadKey(loadKey);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          onError(err instanceof Error ? err.message : "Could not load settings.", "settings:read");
          setSettledLoadKey(loadKey);
        }
      });
    return () => {
      cancelled = true;
      setSettledLoadKey(null);
      loadRequest.current += 1;
      loadBlocked.current = true;
    };
    // Ordinary mounts and profile refreshes only reload. A bind sync request is
    // issued after absorb confirms that config.cfg actually drifted.
  }, [refreshKey, bindSyncRequest, running, externalBusy]);

  // Decode Valve's stock crosshair sprites on the first Crosshair visit —
  // pixel-perfect previews straight from the user's own game files. A failure
  // releases the one-shot so the next visit retries instead of leaving the
  // fallback geometry in place for the rest of the session.
  useEffect(() => {
    if (!onHome || stockSpritesRequested.current) {
      return;
    }
    stockSpritesRequested.current = true;
    let cancelled = false;
    api
      .getStockCrosshairSprites()
      .then((sprites) => {
        if (!cancelled) {
          setStockSprites(sprites);
        }
      })
      .catch(() => {
        if (!cancelled) stockSpritesRequested.current = false;
        /* geometry fallback stays in place */
      });
    return () => {
      cancelled = true;
      stockSpritesRequested.current = false;
    };
  }, [api, onHome]);

  // TF2's saved resolution sizes the crosshair preview. Re-read on every visit:
  // the player may have changed it in TF2 since. Unknown stays unknown.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey re-reads after TF2 closes.
  useEffect(() => {
    if (!onHome) return;
    let cancelled = false;
    api
      .getGameResolution()
      .then((resolution) => {
        if (!cancelled) setGameResolution(resolution);
      })
      .catch(() => {
        if (!cancelled) setGameResolution(null);
      });
    return () => {
      cancelled = true;
    };
  }, [api, onHome, refreshKey]);

  const crosshairSourcesRead = useRef(0);
  function readCrosshairSources() {
    const read = ++crosshairSourcesRead.current;
    const current = () => read === crosshairSourcesRead.current;
    api
      .getCrosshairContentSources()
      .then((index) => {
        if (current()) setCrosshairContent(index);
      })
      .catch(() => {
        // The pane still shows managed state; no competing-source claim is made.
      });
    api
      .getCrosshairSourceStatus()
      .then((status) => {
        if (current()) setCrosshairSourceStatus(status);
      })
      .catch(() => {
        if (current()) {
          setCrosshairSourceStatus({
            state: "unavailable",
            reason: "the source check failed",
          });
        }
      });
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey explicitly re-reads competing sources after external profile changes.
  useEffect(() => {
    setCrosshairContent(null);
    setCrosshairSourceStatus(null);
    if (!visible || tab !== "crosshair" || !profileId) return;
    readCrosshairSources();
    return () => {
      crosshairSourcesRead.current += 1;
    };
  }, [api, tab, visible, profileId, refreshKey, detail?.crosshair]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: another profile's pictures are not this one's.
  useEffect(() => setPackPreviews(null), [profileId]);
  // Previews for library crosshairs stored in the installed pack. Keyed by the
  // profile too: two profiles can hold the same library name with different
  // bytes, and the stale pixels would otherwise sit on the chip until the new
  // fetch resolved.
  const crosshairLibraryKey = JSON.stringify([
    detail?.id ?? null,
    detail?.crosshair?.library ?? null,
    detail?.files.filter((file) => file.path.includes("execs-crosshairs/")),
  ]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed by profile + library content.
  useEffect(() => {
    if (!onHome || !detail?.crosshair) {
      return;
    }
    let cancelled = false;
    api
      .getPackCrosshairPreviews()
      .then((previews) => {
        if (!cancelled) {
          setPackPreviews(previews);
        }
      })
      .catch(() => {
        /* library chips fall back to name-only */
      });
    return () => {
      cancelled = true;
    };
  }, [api, onHome, crosshairLibraryKey]);

  /**
   * The one write path: every pane's save, automatic or explicit, runs through
   * here, so writes stay serialized behind the busy queue and the outcome is
   * reported in exactly one place — the toast. Quiet autosaves still report
   * failures and clear their own earlier failure after a successful retry.
   *
   * `success` names the completion for panes that do something other than save
   * ("Pack built"); `failure` carries their verb ("Could not apply").
   */
  async function runWrite(
    // biome-ignore lint/suspicious/noConfusingVoidType: Ordinary write callbacks return void; null explicitly means a cancelled picker.
    work: () => Promise<void | null>,
    copy?: { success?: string; failure?: string; source?: string; pending?: string },
    options?: {
      picker?: boolean;
      quiet?: boolean;
      /** Saves what still waits first; this moves or replaces what that would go to. */
      saveFirst?: boolean;
      filesRecovery?: string;
      onHandledFailure?: (reason: "review-required" | "superseded") => void;
      /** The reason an unhandled failure reported, for callers that show it too. */
      onFailure?: (message: string, code?: string) => void;
    },
  ): Promise<boolean> {
    // The queue already serializes settings work — refusing a second write
    // because one is in flight silently dropped clicks the panes had already
    // applied optimistically. An *external* operation or a reload outside the
    // queue still blocks, and it says so instead of no-oping. A queued write's
    // own reload does not: the next write waits its turn behind it.
    const { externalBusy, awaitingReload } = outside.current;
    const reloadBlocks = loadBlocked.current && (awaitingReload || !settingsBusyQueue.active);
    if (externalBusy || (reloadBlocks && !options?.filesRecovery)) {
      options?.onFailure?.("Another change is still saving. Try again in a moment.");
      toast.failSave("another change is still saving", copy?.failure, copy?.source, false);
      return false;
    }
    const expectedProfileId = options?.filesRecovery ?? profileId;
    // Picker commands include the native dialog. They must not say Saving
    // while the player is still choosing, or complete when no file was chosen.
    if (options?.saveFirst) await saveWaiting();
    let started = !options?.picker;
    if (started) toast.startSave(copy?.source, copy?.pending);
    try {
      const applied = await settingsBusyQueue.run(async () => {
        // What was changed outside has to be in what this writes.
        if (readingAgain.current) await readingAgain.current;
        if (
          (loadBlocked.current && !options?.filesRecovery) ||
          (!options?.filesRecovery && detailRef.current?.id !== expectedProfileId) ||
          (await api.getActiveProfileDetail())?.id !== expectedProfileId
        ) {
          throw new Error("The active profile changed. Your draft has not been saved.");
        }
        // What the write before it changed is on every page by now.
        flushSync(() => render((count) => count + 1));
        try {
          if ((await work()) === null) return null;
        } catch (err) {
          // Part of it may be written, so what is shown has to be read again.
          if (parseInvokeError(err).code !== "DownloadCancelled") await reload().catch(() => {});
          throw err;
        }
        if (!started && !options?.quiet) {
          toast.startSave(copy?.source, copy?.pending);
          started = true;
        }
        // The change is made by now: a failed read must not pass for a failed save.
        return reload().then(
          () => ({ read: true as const }),
          (reason: unknown) => ({ read: false as const, reason }),
        );
      });
      if (!applied) {
        if (started) toast.cancelSave(copy?.source);
        return false;
      }
      if (!applied.read) {
        toast.failSave(
          applied.reason,
          `${copy?.success ?? "Saved"}, but the settings could not be read again`,
          copy?.source,
          started,
        );
      } else if (options?.quiet) {
        if (started) toast.cancelSave(copy?.source);
        toast.clearSource(copy?.source ?? "default");
        toast.noteQuietSave();
      } else toast.finishSave(copy?.success, copy?.source);
      return true;
    } catch (err) {
      // A failure before picker completion did not reserve a save counter.
      // Other queued sources still own their active-write feedback.
      const failure = parseInvokeError(err);
      if (redirectFailure(failure, expectedProfileId, options)) {
        if (started) toast.cancelSave(copy?.source);
        return false;
      }
      options?.onFailure?.(failure.message, failure.code);
      toast.failSave(err, copy?.failure, copy?.source, started);
      return false;
    }
  }

  /** Saves every change that still waits for its moment. */
  async function saveWaiting() {
    const waiting = settingsDraftStore
      .getSnapshot()
      .filter(({ game, tab }) => (game ?? "tf2") === "tf2" && tab !== "inventory");
    await Promise.all(waiting.map(({ save }) => save?.flush()));
  }

  /** Failures that open a review or another pane, or that the player asked for, need no alert. */
  function redirectFailure(
    failure: ReturnType<typeof parseInvokeError>,
    expectedProfileId: string | null | undefined,
    options?: {
      onHandledFailure?: (reason: "review-required" | "superseded") => void;
      onFailure?: (message: string, code?: string) => void;
    },
  ): boolean {
    if (failure.code === "DownloadCancelled") {
      options?.onHandledFailure?.("superseded");
      return true;
    }
    if (
      ["HudImportRequired", "HudReviewRequired", "HudLiveReviewRequired"].includes(failure.code) &&
      detailRef.current?.id !== expectedProfileId
    ) {
      options?.onHandledFailure?.("superseded");
      return true;
    }
    if (failure.code === "HudImportRequired") {
      setModsHudImportRequired(failure.message);
      options?.onHandledFailure?.("review-required");
      return true;
    }
    if (failure.code === "NotAHud" || failure.code === "ViewmodelMixedContent") {
      setModsImportHint({
        tab: failure.code === "NotAHud" ? "hud" : "viewmodels",
        message: failure.message,
      });
      options?.onFailure?.(failure.message);
      return true;
    }
    if (
      (failure.code === "HudReviewRequired" || failure.code === "HudLiveReviewRequired") &&
      expectedProfileId &&
      onHudReviewRequired
    ) {
      onHudReviewRequired(expectedProfileId);
      options?.onHandledFailure?.("review-required");
      return true;
    }
    return false;
  }

  /**
   * Fetches from GameBanana beside the settings queue: nothing changes until
   * the file is complete, so other saves and Launch TF2 stay available. Resolves
   * with what the card should show when there is nothing to install.
   */
  async function download<T>(
    work: () => Promise<T>,
    copy: { failure: string; source?: string },
  ): Promise<{ file: T } | { ended: ModInstallResult }> {
    try {
      const file = await work();
      if (detailRef.current?.id === profileId) return { file };
      toast.failSave(PROFILE_CHANGED, copy.failure, copy.source, false);
      return { ended: { failed: PROFILE_CHANGED, kept: true } };
    } catch (err) {
      const failure = parseInvokeError(err);
      let ended: ModInstallResult = { failed: failure.message };
      const redirected = redirectFailure(failure, profileId, {
        onHandledFailure: (reason) => {
          ended = reason;
        },
      });
      if (redirected) return { ended };
      toast.failSave(err, copy.failure, copy.source, false);
      return { ended: { ...ended, kept: failure.code === "DownloadKept" } };
    }
  }

  /**
   * Closing a native file picker hands focus back, which re-reads the profile.
   * The install that follows waits for that instead of being refused by it.
   */
  async function reloadSettled() {
    for (let waited = 0; loadBlocked.current && waited < SETTLE_LIMIT_MS; waited += SETTLE_POLL_MS)
      await new Promise((resolve) => setTimeout(resolve, SETTLE_POLL_MS));
  }

  async function saveFileDraft(draft: DirtyFileDraft): Promise<boolean> {
    const restoreMissing =
      filesDraftStore.state(draft.profile, draft.path)?.missingReviewed === true &&
      draft.expected?.sha256 === null &&
      draft.expected.librarySha256 !== null;
    const fileProfileId = filesInspection?.detail.id ?? profileId;
    if (running || draft.profile !== fileProfileId || !draft.expected) return false;
    const hudFolder = cfgHudFolder(detail?.files ?? [], detail?.hud);
    if (
      !cfgFileMeta(draft.path, hudFolder).editable ||
      filesDraftStore.state(draft.profile, draft.path)?.conflict
    )
      return false;
    const submittedDocuments = draft.documents ?? filesDraftStore.documents(draft.profile);
    const bundle = submittedDocuments.map((file) => ({
      path: file.path,
      text: file.path === draft.path ? draft.text : file.text,
    }));
    let checked: Awaited<ReturnType<typeof analyzeFilesSnapshot>>;
    try {
      checked = await analyzeFilesSnapshot({
        profile: draft.profile,
        files: bundle,
        hudId: hudFolder,
        identity: `${draft.profile}:${draft.path}:${draft.revision ?? 0}`,
      });
    } catch (error) {
      onError(
        error instanceof Error ? error.message : "Could not check Files. Try again before saving.",
        `files:validation:${draft.profile}:${draft.path}`,
      );
      return false;
    }
    if (
      hitAnalysisLimit(checked.result) ||
      blockingFindingsForFile(checked.result.findings, draft.path).length > 0
    ) {
      onError(
        "Resolve blocking findings in Files before saving.",
        `files:validation:${draft.profile}:${draft.path}`,
      );
      return false;
    }
    const saved = await runWrite(
      async () => {
        const committed = await api
          .writeOwnedFile(draft.path, draft.text, draft.expected as FilesSource)
          .catch(async (error: unknown) => {
            if (
              error &&
              typeof error === "object" &&
              "code" in error &&
              error.code === "FileConflict"
            ) {
              // Refresh the comparison source, keeping the original draft/token.
              // No retry or write is performed until the player reviews it.
              await reload().catch(() => {});
            }
            throw error;
          });
        const hash = committed.files.find((file) => file.path === draft.path)?.sha256;
        if (!hash)
          throw new Error(
            "The saved cfg identity is unavailable. Reload Files before another save.",
          );
        filesDraftStore.acknowledge(draft.profile, draft.path, draft.text, {
          ...(draft.expected as FilesSource),
          sha256: hash,
          librarySha256: hash,
        });
      },
      {
        source: `${draft.profile}:files:${draft.path}`,
        failure: `Could not save Files (${draft.path})`,
      },
      restoreMissing && draft.profile ? { filesRecovery: draft.profile } : undefined,
    );
    if (saved) onError(null, `files:validation:${draft.profile}:${draft.path}`);
    return saved;
  }
  const { store: checksStore } = useChecks();
  const [casualOpened, setCasualOpened] = useState(0);
  useAddChecks("2:mods", {
    checks: detail
      ? modChecks(modsPayload, detail.mods ?? [], detail.name, running, {
          onDownload: downloadAgain,
          onRemove: (mod) => modWrites("mods").removeMod(mod.id),
          onRecover: recoverMods,
          onApplyAgain: () =>
            applyMods(
              visibleModSelection(
                installedModSelection(modsPayload),
                modsPayload?.profileParticleSources ?? [],
              ),
            ),
          onShowInCasual: () => showInCasual(true),
          onOpenCasual: () => {
            checksStore.close();
            setCasualOpened((times) => times + 1);
            onNavigate?.("mods");
          },
        })
      : [],
  });
  useEffect(() => {
    if (!filesSaver) return;
    filesSaver.current = saveFileDraft;
    return () => {
      filesSaver.current = null;
    };
  });

  // Preloader state is shared by Mods and viewmodels; both need the active
  // profile's status before editing or building a pack.
  const wantsPreloader = visible && (tab === "mods" || tab === "viewmodels");
  // Undo can change the packs while another page is open.
  const onMods = useRef(false);
  onMods.current = visible && tab === "mods";
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey re-arms the load; onError is a stable callback.
  useEffect(() => {
    if (!wantsPreloader || !profileId) {
      return;
    }
    let cancelled = false;
    setModsPayload(null);
    api
      .getPreloaderStatus()
      .then((payload) => {
        if (cancelled) {
          return;
        }
        setModsPayload(payload);
        onError(null, "mods:status");
        if (tab === "mods") {
          setModsLoading(true);
          api
            .getDefaultMods()
            .then((mods) => {
              if (!cancelled) {
                setModsCatalog(mods.catalog);
                onError(null, "mods:library");
              }
            })
            .catch((err) => {
              if (!cancelled) {
                onError(
                  err instanceof Error ? err.message : "Could not read the mod library.",
                  "mods:library",
                );
              }
            })
            .finally(() => {
              if (!cancelled) {
                setModsLoading(false);
              }
            });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          onError(
            err instanceof Error ? err.message : "Could not read the preloader state.",
            "mods:status",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [api, tab, visible, refreshKey, profileId]);

  // The list of what to check needs the packs' state on every page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey is the next read.
  useEffect(() => {
    if (wantsPreloader || !profileId || running || externalBusy) return;
    let cancelled = false;
    void api
      .getPreloaderStatus()
      .then((payload) => {
        if (!cancelled) setModsPayload(payload);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api, profileId, refreshKey, running, externalBusy]);

  async function refreshModsStatus() {
    setModsPayload(await api.getPreloaderStatus());
    onError(null, "mods:status");
  }

  /** Where a managed cfg is now. Adding or removing mastercomfig moves it, so ask inside the write. */
  function managedPath(name: "gameplay" | "binds") {
    const layer = detailRef.current?.layer ?? "comfig";
    return name === "binds" ? bindsFilePath(layer) : gameplayPath(layer);
  }

  async function writeManaged(
    name: "gameplay" | "binds",
    text: string,
    scope?: "gameplay" | "crosshair" | "sounds" | "viewmodels",
    unset: string[] = [],
  ) {
    if (!profileId) throw new Error("Select a profile before saving.");
    if (!cfgComplete.current) throw new Error(cfgReason.current ?? CFG_INCOMPLETE_MESSAGE);
    const path = managedPath(name);
    await api.writeManagedCfg(path, unsetIn(path, text, unset), profileId, scope);
  }

  /** The text without lines for `unset`, as far as TF2 has the same values without them. */
  function unsetIn(path: string, text: string, unset: string[]) {
    const { files, layer, detail } = cfgNow.current;
    return withoutLines(text, unset, () => {
      const others = files.map((file) => (file.path === path ? { ...file, text: "" } : file));
      return mapsFromFiles(others, layer, detail?.files, detail ?? undefined).effective;
    });
  }

  /** The write path as one tab names it, wherever its settings are changed. */
  function writeFor(tab: SettingsTab) {
    const label = tab === "hud" ? "HUD options" : SETTINGS_TAB_LABELS[tab];
    return function write(
      // biome-ignore lint/suspicious/noConfusingVoidType: null preserves native picker cancellation through the pane wrapper.
      work: () => Promise<void | null>,
      copy?: { success?: string; failure?: string; pending?: string },
      options?: {
        picker?: boolean;
        quiet?: boolean;
        saveFirst?: boolean;
        onHandledFailure?: (reason: "review-required" | "superseded") => void;
        onFailure?: (message: string, code?: string) => void;
      },
    ) {
      if (usesCfgState(tab) && !cfgComplete.current) {
        toast.failSave(
          cfgReason.current ?? CFG_INCOMPLETE_MESSAGE,
          `Could not save ${label}`,
          `${profileId}:${tab}:${copy?.success ?? copy?.failure ?? "save"}`,
          false,
        );
        return Promise.resolve(false);
      }
      return runWrite(
        work,
        {
          source: `${profileId}:${tab}:${copy?.success ?? copy?.failure ?? "save"}`,
          success: `${label} saved`,
          failure: `Could not save ${label}`,
          ...copy,
        },
        options,
      );
    };
  }

  // What Home's panels show and save with.
  function comfigPane(): HomePanes["comfig"] {
    const write = writeFor("comfig");
    return {
      state: comfig,
      onImportCustom: () =>
        write(
          async () => {
            if ((await api.importComfigCustom()) === null) return null;
          },
          { success: "comfig-custom folder imported", failure: "Could not import" },
          { picker: true },
        ),
    };
  }

  /** Every change of the profile's HUD, from Home and from Mods. */
  const replaceHud = (tab: SettingsTab) =>
    hudSteps(undo, {
      api,
      // Options that still wait belong to the HUD that is there now.
      write: (work, text, options) => writeFor(tab)(work, text, { ...options, saveFirst: true }),
      current: () => detailRef.current?.hud?.id ?? null,
      reload: hud.reloadLocal,
      onSaving: (saving, own) =>
        setHudSaving((now) => (saving ? { saving, own } : now?.own === own ? null : now)),
      onFinal: () =>
        toast.failSave(
          "What execs kept of it is in the HUD list.",
          "Undo can't bring back the HUD you had",
          "undo",
          false,
        ),
    });

  function hudPane(): HomePanes["hud"] {
    const write = writeFor("hud");
    const replace = replaceHud("hud");
    return {
      profileId,
      catalogLoading: hud.catalogLoading,
      catalogError: hud.catalogError,
      catalogWarning: hud.catalogWarning,
      catalog: hud.catalog,
      stats: hud.stats,
      statsLoading: hud.statsLoading,
      statsError: hud.statsError,
      state: hud.state,
      saving: hudSaving?.saving ?? null,
      schema: hud.schema,
      stateLoading: hud.stateLoading,
      stateError: hud.stateError,
      schemaLoading: hud.schemaLoading,
      schemaError: hud.schemaError,
      onRetryLocal: () => hud.reloadLocal(),
      onRefresh: () => hud.reload(true),
      onUse: (id) =>
        replace(id === null ? { kind: "stock" } : { kind: "hud", id }, () =>
          id === null ? api.returnToStockHud() : api.installHud(id),
        ),
      onUseCopy: (copy) =>
        replace({ kind: "copy", id: copy.id }, () => api.installHudBackup(copy.id, copy.revision)),
      onUpdate: () =>
        replace({ kind: "hud", id: hud.state.installed?.id ?? "" }, () => api.updateHud(), {
          success: "HUD updated",
          failure: "Could not update",
          pending: "Updating HUD…",
        }),
      onMatch: (id: string) => {
        void write(
          async () => {
            await api.matchHudCatalog(id);
            await hud.reloadLocal();
          },
          { failure: "Could not match" },
        );
      },
      onApplyOptions: (take) => {
        const installed = hud.state.installed;
        if (!profileId || !installed) return Promise.resolve(false);
        return write(async () => {
          const options = take();
          if (!options) return;
          try {
            await api.applyHudOptions(options, profileId, installed.id);
          } finally {
            await hud.reloadLocal();
          }
        });
      },
      modsImportHint: modsImportHint?.tab === "hud" ? modsImportHint.message : null,
      onOpenMods: () => {
        setModsImportHint(null);
        onNavigate?.("mods");
      },
      onDismissModsImportHint: () => setModsImportHint(null),
      onImportArchive: () => {
        setModsHudImportRequired(null);
        setModsImportHint(null);
        return replace(
          { kind: "file" },
          () => api.importHudArchive(),
          { success: "HUD imported", failure: "Could not import" },
          { picker: true },
        );
      },
      onImportFolder: () => {
        setModsHudImportRequired(null);
        setModsImportHint(null);
        return replace(
          { kind: "file" },
          () => api.importHudFolder(),
          { success: "HUD imported", failure: "Could not import" },
          { picker: true },
        );
      },
    };
  }

  function crosshairPane(): HomePanes["crosshair"] {
    return {
      stockSprites,
      sourceStatus: crosshairSourceStatus,
      stockArtSources: crosshairContent,
      hudOverlayState: hudOverlayCrosshairState(
        hud.state.installed?.id ?? null,
        hud.schema,
        hud.state.installed?.options ?? {},
      ),
      hudName: hud.state.installed ? hudShownName(knownHuds, hud.state.installed.id) : undefined,
      onOpenMods: openModsPack,
    };
  }

  function viewmodelPane(): HomePanes["viewmodels"] {
    const write = writeFor("viewmodels");
    return {
      record: detail?.viewmodel ?? null,
      profilePreload: modsPayload?.profilePreload ?? null,
      modsImportHint: modsImportHint?.tab === "viewmodels" ? modsImportHint.message : null,
      onOpenMods: () => {
        setModsImportHint(null);
        onNavigate?.("mods");
      },
      onDismissModsImportHint: () => setModsImportHint(null),
      onImport: (preload) => {
        setModsImportHint(null);
        return write(
          async () => {
            if ((await api.importViewmodels(preload)) === null) return null;
          },
          { success: "VPK imported", failure: "Could not import" },
          { picker: true },
        );
      },
      onRemove: () =>
        write(
          async () => {
            await api.removeViewmodels();
          },
          { failure: "Could not delete" },
          { quiet: true },
        ),
      canBeTransparent: canUseTransparentViewmodels(detail?.layer ?? null),
    };
  }

  const shownTab = tab;
  /** Copy this pane's saved settings to other profiles through the settings queue. */
  function copySettingsSource(scope: SettingsCopyScope): CopySettingsSource {
    const label = SETTINGS_TAB_LABELS[scope];
    return {
      review: () => api.reviewSettingsCopy(scope),
      copy: (targets) =>
        writeFor(scope)(
          async () => {
            await api.copySettingsToProfiles(scope, targets);
          },
          {
            success:
              targets.length === 1
                ? `${label} copied to 1 profile`
                : `${label} copied to ${targets.length} profiles`,
            failure: `Could not copy ${label}`,
          },
        ),
    };
  }

  /** The changes to the profile's packs, as the page that makes them. */
  function modWrites(tab: SettingsTab) {
    // This closure belongs to the originating retained pane, even after the
    // user navigates elsewhere while its save is queued or in flight.
    const write = writeFor(tab);
    const setMods: SetMods = (changes, { remove = [], onDone } = {}) =>
      write(
        async () => {
          for (const id of remove) await api.removeMod(id);
          for (const change of changes) {
            await api.setModEnabled(change.id, change.enabled);
            onDone?.(change);
          }
          if (onMods.current) await refreshModsStatus().catch(() => {});
        },
        { success: "Saved", failure: "Could not change the mod" },
      );
    const removeMod = (id: string) =>
      write(
        async () => {
          await api.removeMod(id);
          // Removing a pack can take its particle sources with it.
          if (onMods.current) await refreshModsStatus().catch(() => {});
        },
        { success: "Mod removed", failure: "Could not remove", pending: "Removing mod…" },
      );
    const steps = modSteps(undo, {
      records: () => detailRef.current?.mods ?? [],
      onSetMods: setMods,
    });
    /** The packs of one install or import on Mods, as one step for Undo. */
    const installedStep = (name?: string) => (packs: ModRecord[]) =>
      steps.installed(name ?? (packs.length === 1 ? packs[0].name : `${packs.length} mods`), packs);
    /**
     * Prepare a mod review, let the player choose outside the settings queue,
     * then install the choice as a write. Reading a local file is a write of its
     * own; a download runs beside them. `true` when installed; a handled reason
     * or `false` otherwise.
     */
    async function installReviewedMod(
      request: () => Promise<ModImportReview | null>,
      copy: { success: string; failure: string; pending: string },
      options?: {
        picker?: boolean;
        download?: boolean;
        /** Which mods to turn off for the new ones. */
        replaces?: (packs: ModRecord[]) => Promise<SceneModChange[]>;
        onInstalled?: (packs: ModRecord[], turnedOff: SceneModChange[]) => void;
        /** The player installed its HUD instead of a mod. */
        onHud?: () => void;
      },
    ): Promise<ModInstallResult> {
      let handled: "review-required" | "superseded" | null = null;
      let failure: ModInstallFailure | null = null;
      const onFailure = (message: string, code?: string) => {
        failure = { failed: message, kept: code === "DownloadKept" };
      };
      const prepared: { review: ModImportReview | null; done: boolean } = {
        review: null,
        done: false,
      };
      const started = modImport.begin();
      // The same source for both steps, so a later successful install clears an
      // earlier failure.
      const source = `${profileId}:${tab}:${copy.success}`;
      if (options?.download) {
        const got = await download(request, { failure: copy.failure, source });
        if ("ended" in got) return got.ended;
        prepared.review = got.file;
        prepared.done = true;
      } else
        await write(
          async () => {
            prepared.review = await request();
            prepared.done = true;
            // Nothing is installed yet: skip the reload and completion notice.
            return null;
          },
          copy,
          {
            picker: options?.picker,
            onHandledFailure: (reason) => {
              handled = reason;
            },
            onFailure,
          },
        );
      // A cancelled picker or superseded download stays quiet; failures were reported.
      if (!prepared.review) {
        return handled ?? failure ?? (prepared.done ? "superseded" : false);
      }
      const chosen = await modImport.choose(prepared.review, started);
      if (chosen === "left") {
        const reason = "Install it again to choose its files.";
        toast.failSave(reason, copy.failure, source, false);
        return { failed: reason, kept: options?.download };
      }
      if (!chosen) return "superseded";
      await reloadSettled();
      if (chosen.hud !== undefined) {
        const hudChoice = chosen.hud;
        // The HUD installer replaces the profile's one HUD from the same source.
        const installedHud = await replaceHud(tab)(
          { kind: "file" },
          () => api.confirmModImportAsHud(chosen.token, hudChoice),
          { success: "HUD installed", failure: "Could not install", pending: "Installing HUD…" },
          { onFailure },
        );
        if (installedHud) options?.onHud?.();
        return installedHud || (failure ?? false);
      }
      let packs: ModRecord[] = [];
      const turnedOff: SceneModChange[] = [];
      let kept: { reason: unknown } | null = null;
      const installed = await write(
        async () => {
          const before = detailRef.current?.mods ?? [];
          const { mods = [] } = await api.confirmModImport(chosen.token, chosen.ids);
          packs = mods.filter(({ id }) => !before.some((mod) => mod.id === id));
          try {
            for (const change of (await options?.replaces?.(packs)) ?? []) {
              await api.setModEnabled(change.id, change.enabled);
              turnedOff.push(change);
            }
          } catch (reason) {
            // The new mod is in all the same.
            kept = { reason };
          }
          await refreshModsStatus().catch(() => {});
        },
        copy,
        { onFailure },
      );
      const { reason } = (kept as { reason: unknown } | null) ?? {};
      if (installed && kept)
        toast.failSave(reason, "Could not turn off the mod it replaces", source, false);
      if (installed && packs.length > 0) options?.onInstalled?.(packs, turnedOff);
      return installed || (failure ?? false);
    }

    return { write, setMods, removeMod, steps, installedStep, installReviewedMod };
  }

  function applyMods({ addons, particleMods, profileParticleMods }: ModSelection) {
    return writeFor("mods")(
      async () => {
        try {
          setModsReport(await api.applyPreloaderMods(addons, particleMods, profileParticleMods));
        } finally {
          // A failed apply still restored the previous install
          // backend-side; the pane must reflect that, not the stale state.
          await refreshModsStatus().catch(() => {});
        }
      },
      { success: "Mods applied", failure: "Could not apply", pending: "Applying mods…" },
    );
  }

  function showInCasual(show: boolean) {
    return writeFor("mods")(async () => {
      if (!modsPayload) return;
      try {
        await showModsInCasual(api, modsPayload, show, setModsPayload);
      } catch (err) {
        // One of the two can have changed; the page shows what is true.
        await refreshModsStatus().catch(() => {});
        throw err;
      }
    });
  }

  function recoverMods() {
    return writeFor("mods")(
      async () => {
        setModsPayload(await api.recoverPreloader());
      },
      { success: "Recovery finished", failure: "Could not recover" },
    );
  }

  /** Puts a fresh download in the place of a damaged pack. */
  async function downloadAgain(mod: ModRecord): Promise<boolean> {
    if (mod.source.kind !== "gamebanana") return false;
    const { id, url } = mod.source;
    const section = url.includes("/sounds/") ? "sound" : "mod";
    const failure = `Could not download ${mod.name}`;
    const source = `${profileId}:mods:again:${mod.id}`;
    let files: GameBananaDownloadVariant[];
    try {
      files = await api.gameBananaDownloadVariants(id, section);
    } catch (err) {
      toast.failSave(err, failure, source, false);
      return false;
    }
    const fitting = files.filter(({ supported, splitPart }) => supported && !splitPart);
    if (fitting.length !== 1) {
      toast.failSave(
        fitting.length === 0
          ? "GameBanana has no file for it any more."
          : "It has several files. Install the one you want from Mods.",
        failure,
        source,
        false,
      );
      return false;
    }
    const { installReviewedMod, removeMod } = modWrites("mods");
    const installed = await installReviewedMod(
      () => api.prepareGameBananaMod(id, fitting[0].id, section),
      { success: "Mod installed", failure, pending: "Installing mod…" },
      { download: true },
    );
    return installed === true && removeMod(mod.id);
  }

  function pane(tab: SettingsTab, paneActive: boolean) {
    const { write, setMods, removeMod, steps, installedStep, installReviewedMod } = modWrites(tab);

    if (tab === "home") {
      if (!detail) return null;
      const path = gameplayPath(layer);
      return (
        <Suspense fallback={null}>
          <ScenePane
            api={api}
            active={paneActive}
            detail={detail}
            refreshKey={refreshKey}
            effective={maps.effective}
            managedText={files.find((file) => file.path === path)?.text ?? ""}
            cfgReady={maps.complete && !filesLimited}
            comfigPreset={comfig.preset}
            hud={hud.state}
            panel={paneActive ? homePanel(shownTab) : null}
            panes={{
              hud: hudPane(),
              crosshair: crosshairPane(),
              viewmodels: viewmodelPane(),
              comfig: comfigPane(),
              gameplay: { copySettings: copySettingsSource("gameplay") },
            }}
            writeFor={(tab) =>
              (action, { quiet, saveFirst, ...text } = {}) =>
                writeFor(tab)(
                  action,
                  quiet ? text : { success: "Saved", failure: "Could not save", ...text },
                  { quiet, saveFirst },
                )
              }
            stockSprites={stockSprites}
            packPreviews={packPreviews}
            gameHeight={
              resolveGameSize({
                launchOptions: launchSeed,
                saved: gameResolution,
                monitor: monitorSize(),
              }).height
            }
            writeCfg={(text, scope, unset) => writeManaged("gameplay", text, scope, unset)}
            onSetMods={setMods}
            onRemoveMod={removeMod}
            onInstall={async (id, fileId, more) => {
              let asHud = false;
              const result = await installReviewedMod(
                () => api.prepareGameBananaMod(id, fileId, "mod"),
                {
                  success: "Mod installed",
                  failure: "Could not install",
                  pending: "Installing mod…",
                },
                {
                  ...more,
                  download: true,
                  onHud: () => {
                    asHud = true;
                  },
                },
              );
              // No mod was added, so there is none to show or take back.
              return asHud ? "superseded" : result;
            }}
            onNavigate={(next) => onNavigate?.(next)}
            view={homeView}
            onView={(next) => onHomeView?.(next)}
            notice={
              provenance ? (
                <CfgOverridesAlert provenance={provenance} onOpen={openCfgSource} />
              ) : null
            }
          />
        </Suspense>
      );
    }

    if (tab === "binds") {
      const path = bindsFilePath(layer);
      return (
        <BindsPane
          copySettings={copySettingsSource("binds")}
          profileId={profileId}
          layer={layer}
          effectiveBinds={maps.binds}
          bindSources={maps.bindSources}
          startupFiles={files}
          startupInventory={detail?.files}
          hudProjection={detail ?? undefined}
          managedText={files.find((file) => file.path === path)?.text ?? ""}
          blocked={inputsBlocked}
          onSave={(take) =>
            write(
              async () => {
                const text = take();
                if (text !== null) await writeManaged("binds", text);
              },
              undefined,
              { quiet: true },
            )
          }
        />
      );
    }

    if (tab === "sounds") {
      const path = gameplayPath(layer);
      return (
        <SoundsPane
          copySettings={copySettingsSource("sounds")}
          api={api}
          profileId={profileId}
          record={detail?.hitsound ?? null}
          layer={layer}
          effective={maps.effective}
          managedText={files.find((file) => file.path === path)?.text ?? ""}
          sourceFiles={detail?.files}
          sourceRefreshKey={refreshKey}
          incoming={incomingSounds}
          onIncomingHandled={clearIncomingSounds}
          onOpenModsPack={openModsPack}
          // Sound files and CVars share one recoverable native transaction.
          onSave={(take, files) =>
            write(
              async () => {
                const going = take();
                if (!going) return;
                const { text, unset, pack } = going;
                if (pack) {
                  if (!profileId) throw new Error("Select a profile before saving.");
                  if (!cfgComplete.current) {
                    throw new Error(cfgReason.current ?? CFG_INCOMPLETE_MESSAGE);
                  }
                  const path = managedPath("gameplay");
                  await api.applyHitsoundsWithSettings(
                    path,
                    unsetIn(path, text, unset),
                    profileId,
                    pack.hit,
                    pack.kill,
                  );
                } else {
                  await writeManaged("gameplay", text, "sounds", unset);
                }
              },
              undefined,
              { quiet: !files },
            )
          }
          onRemove={() => {
            void write(
              async () => {
                await api.removeHitsounds();
              },
              { success: "Sound files deleted", failure: "Could not delete" },
            );
          }}
        />
      );
    }

    if (tab === "mods") {
      return (
        <ModsPane
          api={api}
          active={paneActive}
          previewData={import.meta.env.DEV && !isTauri()}
          profileId={profileId}
          payload={modsPayload}
          catalog={modsCatalog}
          mods={detail?.mods ?? []}
          loading={modsLoading}
          report={modsReport}
          packFocus={modsPackFocus}
          hudImportRequired={modsHudImportRequired}
          installedHud={
            detail?.hud
              ? {
                  id: detail.hud.id,
                  name: hudShownName(knownHuds, detail.hud.id),
                }
              : null
          }
          // The HUD installer replaces the profile's one HUD; the card waits
          // for the install and the HUD state reload behind it.
          onInstallGameBananaHud={async (mod, fileId) => {
            setModsHudImportRequired(null);
            const copy = {
              success: "HUD installed",
              failure: "Could not install",
              pending: "Installing HUD…",
            };
            const got = await download(() => api.downloadGameBananaHud(mod.id, fileId), {
              failure: copy.failure,
              source: `${profileId}:${tab}:${copy.success}`,
            });
            if ("ended" in got) return got.ended;
            await reloadSettled();
            let result: ModInstallResult = { failed: "" };
            const installed = await replaceHud(tab)(
              { kind: "file" },
              () => api.installGameBananaHud(mod.id, fileId),
              copy,
              {
                onHandledFailure: (reason) => {
                  result = reason;
                },
                onFailure: (message, code) => {
                  result = { failed: message, kept: code === "DownloadKept" };
                },
              },
            );
            return installed || result;
          }}
          onReviewHudImport={() => onNavigate?.("hud")}
          onDismissHudImport={() => setModsHudImportRequired(null)}
          onApply={(addons, particleMods, profileParticleMods) =>
            void applyMods({ addons, particleMods, profileParticleMods })
          }
          onShowInCasual={(show) => void showInCasual(show)}
          onRetryPreload={() => {
            void write(async () => {
              setModsPayload(await api.setProfilePreload(true));
            });
          }}
          onPutGameinfoBack={() => {
            void write(async () => {
              setModsPayload(await api.setGameinfoBypass(false));
            });
          }}
          onRevert={() => {
            void write(
              async () => {
                try {
                  await api.revertPreloader();
                  setModsReport(null);
                } finally {
                  await refreshModsStatus().catch(() => {});
                }
              },
              { success: "TF2's own files restored", failure: "Could not restore" },
            );
          }}
          casualOpenRequest={casualOpened}
          onRecover={() => void recoverMods()}
          onRepair={async () => {
            setModsPayload((current) =>
              current ? { ...current, repairInProgress: true } : current,
            );
            try {
              await api.repairGameFiles();
              await refreshModsStatus();
              onError(null, "mods:repair");
            } catch (err) {
              // A retry can fail to reopen Steam while an older verification
              // lease is still valid. Ask the backend instead of optimistically
              // unlocking the renderer.
              await refreshModsStatus().catch(() => {});
              onError(
                err instanceof Error ? err.message : "Could not start the repair.",
                "mods:repair",
              );
              throw err;
            }
          }}
          onCompleteRepair={async (selection: ModSelection) => {
            let released = false;
            try {
              const complete = await api.completeGameFileRepair();
              if (!complete) {
                await refreshModsStatus();
                onError(
                  "Steam's repair is still changing TF2 files. Wait, then confirm again.",
                  "mods:repair",
                );
                return false;
              }
              released = true;
              if (
                selection.addons.length > 0 ||
                selection.particleMods.length > 0 ||
                selection.profileParticleMods.length > 0
              ) {
                setModsReport(
                  await api.applyPreloaderMods(
                    selection.addons,
                    selection.particleMods,
                    selection.profileParticleMods,
                  ),
                );
              }
              await refreshModsStatus();
              onError(null, "mods:repair");
              return true;
            } catch (err) {
              onError(
                err instanceof Error ? err.message : "Could not confirm the repair.",
                "mods:repair",
              );
              await refreshModsStatus().catch(() => {});
              // Completion may have safely released maintenance before
              // re-applying the selection failed. Do not resurrect a repair
              // state the backend no longer owns.
              if (released) {
                return true;
              }
              throw err;
            }
          }}
          onCancelRepair={async () => {
            try {
              const cancelled = await api.cancelGameFileRepair();
              await refreshModsStatus();
              if (cancelled) onError(null, "mods:repair");
              return cancelled;
            } catch (err) {
              onError(
                err instanceof Error
                  ? err.message
                  : "Could not cancel the repair lock. Close Steam and TF2 first.",
                "mods:repair",
              );
              await refreshModsStatus().catch(() => {});
              throw err;
            }
          }}
          onRefreshStatus={refreshModsStatus}
          onOpenRepo={() => {
            void openLink(PRELOADER_REPO_URL);
          }}
          onImportArchive={async () => {
            setModsHudImportRequired(null);
            return (
              (await installReviewedMod(
                () => api.prepareImportModArchive(),
                { success: "Mod imported", failure: "Could not import", pending: "Importing mod…" },
                { picker: true, onInstalled: installedStep() },
              )) === true
            );
          }}
          onImportFolder={async () => {
            setModsHudImportRequired(null);
            return (
              (await installReviewedMod(
                () => api.prepareImportModFolder(),
                { success: "Mod imported", failure: "Could not import", pending: "Importing mod…" },
                { picker: true, onInstalled: installedStep() },
              )) === true
            );
          }}
          onRemoveMod={(id) => void removeMod(id)}
          onSetModEnabled={(id, enabled) => {
            const name = detail?.mods?.find((mod) => mod.id === id)?.name ?? "mod";
            void steps.set([{ id, enabled }], name);
          }}
          onCopyMod={(id, targetProfileId) =>
            write(
              async () => {
                await api.copyModToProfile(id, targetProfileId);
              },
              { success: "Pack added to profile", failure: "Could not copy pack" },
            )
          }
          // Awaited by the card, so "Installing…" lasts exactly as long as the
          // install and the profile reload behind it.
          onInstallGameBananaMod={(id, fileId, section, name) => {
            setModsHudImportRequired(null);
            return installReviewedMod(
              () => api.prepareGameBananaMod(id, fileId, section),
              {
                success: "Mod installed",
                failure: "Could not install",
                pending: "Installing mod…",
              },
              { download: true, onInstalled: installedStep(name) },
            );
          }}
          // Preparing sounds writes nothing to TF2 or the profile; Sounds
          // saves only after the player chooses one.
          onUseGameBananaSound={async (mod, fileId) => {
            try {
              const prepared = await api.prepareGameBananaHitsounds(mod.id, fileId);
              incomingSoundsKey.current += 1;
              setIncomingSounds({ ...prepared, key: incomingSoundsKey.current });
              onNavigate?.("sounds");
              return true;
            } catch (err) {
              return {
                failed: err instanceof Error ? err.message : "Check your connection and try again.",
              };
            }
          }}
        />
      );
    }

    if (tab === "files") {
      return (
        <Suspense
          fallback={
            <p className="t-meta">
              <Loading>Loading cfg workspace…</Loading>
            </p>
          }
        >
          <FilesPane
            profileId={filesInspection?.detail.id ?? profileId}
            files={filesInspection?.files ?? files}
            context={filesInspection?.context ?? filesContext}
            gameRunning={running}
            recoveryAvailable={!externalBusy && !queueBusy && !loading && !!filesInspection}
            onNavigate={onNavigate}
            draftStore={filesDraftStore}
            closeReady={filesCloseReady}
            limited={filesLimited}
            hudId={
              filesInspection?.detail.selectedHudRoot ??
              detail?.selectedHudRoot ??
              cfgHudFolder(
                filesInspection?.detail.files ?? detail?.files ?? [],
                filesInspection?.detail.hud ?? detail?.hud,
              )
            }
            reviewTarget={filesReviewTarget}
            onSave={(path, text, submission) => {
              return saveFileDraft(submission ?? { profile: profileId, path, text });
            }}
          />
        </Suspense>
      );
    }

    return (
      <LaunchPane
        profileId={profileId}
        active={paneActive}
        value={launch}
        saved={launchSeed}
        steamWrite={steamWrite}
        steamSync={launchSync}
        lastSave={launchSaved}
        onAdoptSteam={(reviewToken) =>
          write(async () => {
            const sent = launchSeed;
            const result = await api.setProfileLaunchOptions(
              sent,
              profileId ?? undefined,
              reviewToken,
              true,
            );
            if (detailRef.current?.id !== profileId) return;
            if (launchRef.current === sent) {
              launchRef.current = result.launchOptions;
              setLaunch(result.launchOptions);
            }
            launchSeedRef.current = result.launchOptions;
            setLaunchSeed(result.launchOptions);
            setLaunchSaved(null);
            setSteamWrite(result.steamWrite);
            onLaunchOptionsSaved?.();
          })
        }
        onWriteSteam={(reviewToken) =>
          write(async () => {
            const result = await api.setProfileLaunchOptions(
              launchSeed,
              profileId ?? undefined,
              reviewToken,
            );
            setSteamWrite(result.steamWrite);
            onLaunchOptionsSaved?.();
          })
        }
        onChange={(next) => {
          launchRef.current = next;
          setLaunch(next);
          setLaunchSaved(null);
        }}
        onSave={() => {
          const sent = launch;
          return write(async () => {
            const result = await api.setProfileLaunchOptions(sent);
            if (detailRef.current?.id !== profileId) return;
            if (launchRef.current === sent) {
              launchRef.current = result.launchOptions;
              setLaunch(result.launchOptions);
            }
            launchSeedRef.current = result.launchOptions;
            setLaunchSeed(result.launchOptions);
            setLaunchSaved({ sent, saved: result.launchOptions });
            setSteamWrite(result.steamWrite);
            onLaunchOptionsSaved?.();
          });
        }}
      />
    );
  }

  if (visited.current.profile !== profileId) {
    visited.current = { profile: profileId, tabs: new Set() };
  }
  if (visible && profileId && tab !== "inventory") visited.current.tabs.add(surface);
  if (visible && tab === "files" && filesInspection) visited.current.tabs.add("files");

  const onPage = (page: SettingsTab) => visible && tab === page;
  // Weapon view also has choices that are packs, so the rest of it stays in use.
  const needsCfg = usesCfgState(tab) || tab === "viewmodels";
  const status = {
    error,
    setError: onError,
    dismissError,
    busy,
    // A reload caused by this host's own write must not look like TF2
    // starting. Autosave keeps accepting newer drafts during that reload;
    // the queue serializes their writes when the first one finishes.
    running: running || awaitingReload || (!queueBusy && (loading || loadError !== null)),
  };

  return (
    <AppStatusProvider value={status}>
      <UndoContext.Provider value={undo}>
        {visible && !OWN_UNDO.has(tab) ? <UndoButton /> : null}
        {modImport.review ? (
          <ModImportDialog
            key={modImport.review.token}
            review={modImport.review}
            onClose={modImport.cancel}
            onConfirm={modImport.confirm}
            onInstallHud={modImport.confirmHud}
            hudName={detail?.hud ? hudShownName(knownHuds, detail.hud.id) : null}
          />
        ) : null}
        {shownLoadError ? (
          <div role="alert" className="mb-4 text-warn">
            <p>
              {activeProfileName ? `${activeProfileName}: ` : ""}
              {shownLoadError}
            </p>
            <button
              type="button"
              className="btn btn-ghost mt-2"
              disabled={loading || externalBusy}
              onClick={() => void reload().catch(() => {})}
            >
              Retry loading settings
            </button>
          </div>
        ) : null}
        {filesLimited && (needsCfg || tab === "files") ? (
          <div role="alert" className="mb-4 text-warn">
            <p>{cfgReadProblem}</p>
            {needsCfg && cfgSnapshotProfileId === profileId ? (
              <p>Values below are from the last complete read and may be stale.</p>
            ) : null}
            <div className="pane-actions mt-2">
              <button
                type="button"
                className="btn btn-ghost"
                disabled={loading || externalBusy}
                onClick={() => void reload().catch(() => {})}
              >
                Retry loading settings
              </button>
              {tab !== "files" && onNavigate ? (
                <button type="button" className="btn btn-ghost" onClick={() => onNavigate("files")}>
                  Review in Files
                </button>
              ) : null}
              {cfgProblemPath && filesContext?.root ? (
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() =>
                    void copyToClipboard(
                      `${filesContext.root.replace(/[\\/]+$/, "")}/${cfgProblemPath}`,
                    ).then(setCopyCfgPathStatus)
                  }
                >
                  {copyButtonLabel(copyCfgPathStatus, "Copy affected file path")}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
        {identityPending && !shownLoadError ? (
          <LoadingState testId="settings-profile-loading">
            Loading settings for {activeProfileName ?? "the selected profile"}…
          </LoadingState>
        ) : null}
        {!profileId && loading && !identityPending ? (
          <LoadingState>Loading settings…</LoadingState>
        ) : null}
        {!identityPending && !filesLimited && !maps.complete && needsCfg ? (
          <div role="alert" className="mb-4 text-warn">
            <p>{maps.reason ?? CFG_INCOMPLETE_MESSAGE}</p>
            {onNavigate && (
              <button
                type="button"
                data-testid="review-startup-cfg"
                className="btn btn-ghost mt-2"
                onClick={() => {
                  if (maps.issue)
                    setFilesReviewTarget({ id: ++filesReviewSequence.current, ...maps.issue });
                  onNavigate("files");
                }}
              >
                Review in Files
              </button>
            )}
          </div>
        ) : null}
        <div hidden={!visible || tab !== "inventory"}>
          <AutosaveActivity.Provider value={visible && tab === "inventory"}>
            <InventoryPane
              {...inventoryDraftGuard}
              api={api}
              active={visible && tab === "inventory"}
              running={running}
              busy={busy || externalBusy}
            />
          </AutosaveActivity.Provider>
        </div>
        {[...visited.current.tabs].map((paneTab) => (
          <SettingsDraftBoundary
            key={`${profileId}:${paneTab}`}
            store={settingsDraftStore}
            profile={profileId}
            tab={paneTab}
            active={visible && surface === paneTab}
            blocked={
              paneTab === "files"
                ? !filesCloseReady || externalBusy
                : inputsBlocked || (usesCfgState(paneTab) && (filesLimited || !maps.complete))
            }
            onDiscard={
              paneTab === "launch"
                ? () => {
                    launchRef.current = launchSeedRef.current;
                    setLaunch(launchSeedRef.current);
                    setLaunchSaved(null);
                  }
                : OWN_UNDO.has(paneTab)
                  ? undefined
                  : undo.clear
            }
          >
            {filesLimited && usesCfgState(paneTab) && cfgSnapshotProfileId !== profileId ? (
              <p data-testid="settings-cfg-unavailable" className="t-meta">
                CFG controls are unavailable until the listed file can be read.
              </p>
            ) : (
              <AppStatusProvider
                value={{
                  ...status,
                  running: status.running || (filesLimited && usesCfgState(paneTab)),
                }}
              >
                <PanelNotice.Provider
                  value={
                    onPage(paneTab) && provenance ? (
                      <CfgOverridesAlert provenance={provenance} onOpen={openCfgSource} />
                    ) : null
                  }
                >
                  {pane(paneTab, visible && surface === paneTab)}
                </PanelNotice.Provider>
              </AppStatusProvider>
            )}
          </SettingsDraftBoundary>
        ))}
      </UndoContext.Provider>
    </AppStatusProvider>
  );
}
