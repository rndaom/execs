import {
  BookOpen,
  FolderOpen,
  GameController,
  GearSix,
  Keyboard,
  Monitor,
  Package,
  Play,
  Plus,
  SlidersHorizontal,
  SpeakerHigh,
} from "@phosphor-icons/react";
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { AutosaveActivity, AutosaveDiscard, AutosavePending } from "../hooks/useAutosave";
import { useOpenLink } from "../hooks/useOpenLink";
import type { Api } from "../lib/api";
import {
  type DeadlockBindsConfig,
  type DeadlockConfigImportReview,
  type DeadlockCrosshairConfig,
  type DeadlockGameplayConfig,
  type DeadlockHitsoundConfig,
  type DeadlockHpBarConfig,
  type DeadlockInstall,
  type DeadlockLaunchSyncStatus,
  type DeadlockLibrary,
  type DeadlockModInstallOutcome,
  type DeadlockPerfConfig,
  type DeadlockPerfOverrides,
  type DeadlockProfileDetail,
  type DeadlockSetupImportResult,
  type GameBananaSection,
  invokeErrorMessage,
  parseInvokeError,
} from "../lib/bridge";
import {
  DEADLOCK_TAB_GROUPS,
  DEADLOCK_TAB_LABELS,
  type DeadlockHudTask,
  type DeadlockModsTask,
  type DeadlockTab,
  deadlockLaunchSyncWarning,
  keptModsMessage,
} from "../lib/deadlock-ui";
import { guideUrl } from "../lib/guide";
import type { ModInstallResult } from "../lib/mods-ui";
import type { PendingSave, SettingsDraftStore } from "../lib/settings-drafts";
import type { SettingsTab } from "../lib/settings-ui";
import { WorkspaceShell } from "../SettingsLayout";
import { DeadlockBindsPane } from "./deadlock/DeadlockBindsPane";
import { DeadlockFilesPane } from "./deadlock/DeadlockFilesPane";
import { DeadlockGameplayPane } from "./deadlock/DeadlockGameplayPane";
import { DeadlockHpBarsPane } from "./deadlock/DeadlockHpBarsPane";
import { DeadlockLaunchPane } from "./deadlock/DeadlockLaunchPane";
import { DeadlockModsPane } from "./deadlock/DeadlockModsPane";
import { DeadlockPerformancePane } from "./deadlock/DeadlockPerformancePane";
import { DeadlockProfileMenu } from "./deadlock/DeadlockProfileMenu";
import { DeadlockSoundsPane } from "./deadlock/DeadlockSoundsPane";
import {
  type DeadlockStagedPrompt,
  DeadlockStagedVpkModal,
} from "./deadlock/DeadlockStagedVpkModal";
import { ReadyHeader } from "./ReadyPanel/ReadyHeader";
import { Alert } from "./ui/Alert";
import { OperationError } from "./ui/OperationError";
import { Loading } from "./ui/Spinner";
import { SaveAlertSlot, useToast } from "./ui/Toast";
import type { TabIcon } from "./ui/tabIcons";

const DEADLOCK_TAB_ICONS: Record<DeadlockTab, TabIcon> = {
  performance: SlidersHorizontal,
  binds: Keyboard,
  gameplay: GameController,
  hud: Monitor,
  sounds: SpeakerHigh,
  mods: Package,
  files: FolderOpen,
  launch: Play,
};

function useDeadlockExplicitDraft({
  store,
  deadlockTab,
  storeTab,
  profile,
  dirty,
  generation,
  onOpen,
  onDiscard,
}: {
  store?: SettingsDraftStore;
  deadlockTab: Exclude<DeadlockTab, "mods" | "launch">;
  storeTab: SettingsTab;
  profile: string | null;
  dirty: boolean;
  generation: number;
  onOpen: () => void;
  onDiscard: () => void;
}) {
  const id = useId();
  const owner = `deadlock:${deadlockTab}:${id}:${generation}`;
  const openRef = useRef(onOpen);
  openRef.current = onOpen;
  const stableOnOpen = useCallback(() => openRef.current(), []);
  const discardRef = useRef(onDiscard);
  discardRef.current = onDiscard;

  useEffect(() => {
    if (!store) return;
    return store.register(owner, () => {
      store.removeOwner(owner);
      discardRef.current();
    });
  }, [store, owner]);

  useEffect(() => {
    if (!store) return;
    store.report(
      {
        id: `deadlock:${deadlockTab}`,
        owner,
        profile,
        tab: storeTab,
        game: "deadlock",
        label: DEADLOCK_TAB_LABELS[deadlockTab],
        onOpen: stableOnOpen,
      },
      dirty,
    );
  }, [store, deadlockTab, owner, profile, storeTab, dirty, stableOnOpen]);
}

function DeadlockLaunchDraftBoundary({
  store,
  profile,
  active,
  blocked,
  onOpen,
  onDiscard,
  children,
}: {
  store?: SettingsDraftStore;
  profile: string | null;
  active: boolean;
  blocked: boolean;
  onOpen: () => void;
  onDiscard: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const [generation, setGeneration] = useState(() => ({ id: 0, discard: { current: false } }));
  const owner = `deadlock:launch:${id}:${generation.id}`;
  const openRef = useRef(onOpen);
  openRef.current = onOpen;
  const stableOnOpen = useCallback(() => openRef.current(), []);
  const discardRef = useRef(onDiscard);
  discardRef.current = onDiscard;

  const report = useCallback(
    (pendingId: string, pending: boolean, save?: PendingSave) => {
      store?.report(
        {
          id: `deadlock:${pendingId}`,
          owner,
          profile,
          tab: "launch",
          game: "deadlock",
          label: DEADLOCK_TAB_LABELS.launch,
          onOpen: stableOnOpen,
          save,
        },
        pending,
      );
    },
    [store, owner, profile, stableOnOpen],
  );

  useEffect(() => {
    if (!store) return;
    return store.register(owner, () => {
      generation.discard.current = true;
      store.removeOwner(owner);
      discardRef.current();
      setGeneration({ id: generation.id + 1, discard: { current: false } });
    });
  }, [store, owner, generation]);

  return (
    <AutosaveDiscard.Provider value={generation.discard}>
      <AutosavePending.Provider value={store ? report : null}>
        <AutosaveActivity.Provider key={generation.id} value={active && !blocked}>
          {children}
        </AutosaveActivity.Provider>
      </AutosavePending.Provider>
    </AutosaveDiscard.Provider>
  );
}

/**
 * The main Deadlock workspace once an install is confirmed: shared ReadyHeader,
 * profile menu, unified WorkspaceShell sidebar (Performance / Sounds / Mods / Files / Launch),
 * and utility links matching the TF2 workspace.
 */
export function DeadlockWorkspace({
  api,
  install,
  running,
  busy,
  error,
  onDismissError,
  gameSwitcher,
  appSettingsOpen,
  appSettingsContent,
  appVersion = "",
  initialTab = "performance",
  initialHudTask = "hpbars",
  initialModsTask = "browse",
  settingsDraftStore,
  requestExit,
  onBusyChange,
  launching = false,
  onLaunch,
  onCancelLaunch = () => undefined,
  onChangeInstall,
  onOpenAppSettings,
  onCloseAppSettings,
}: {
  api: Api;
  install: DeadlockInstall;
  running: boolean;
  busy: boolean;
  error: string | null;
  onDismissError: () => void;
  gameSwitcher: ReactNode;
  appSettingsOpen: boolean;
  appSettingsContent?: ReactNode;
  appVersion?: string;
  initialTab?: DeadlockTab;
  initialHudTask?: DeadlockHudTask;
  initialModsTask?: DeadlockModsTask;
  settingsDraftStore?: SettingsDraftStore;
  requestExit?: (next: () => void | Promise<void>) => void;
  onBusyChange?: (busy: boolean) => void;
  launching?: boolean;
  onLaunch: () => void;
  onCancelLaunch?: () => void;
  onChangeInstall: () => void;
  onOpenAppSettings: () => void;
  onCloseAppSettings: () => void;
}) {
  const toast = useToast();
  const openLink = useOpenLink();
  const [tab, setTab] = useState<DeadlockTab>(initialTab);
  const [modsTask, setModsTask] = useState<DeadlockModsTask>(initialModsTask);
  const [library, setLibrary] = useState<DeadlockLibrary | null>(null);
  const [detail, setDetail] = useState<DeadlockProfileDetail | null>(null);
  const [launchSync, setLaunchSync] = useState<DeadlockLaunchSyncStatus | null>(null);
  const [localBusy, setLocalBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [profileMenuRequest, setProfileMenuRequest] = useState(0);
  const [setupName, setSetupName] = useState("Main");
  const [perfDirty, setPerfDirty] = useState(false);
  const [bindsDirty, setBindsDirty] = useState(false);
  const [gameplayDirty, setGameplayDirty] = useState(false);
  const [hpBarsDirty, setHpBarsDirty] = useState(false);
  const [soundsDirty, setSoundsDirty] = useState(false);
  const [filesDirty, setFilesDirty] = useState(false);
  const [launchDirty, setLaunchDirty] = useState(false);
  const [paneResetGen, setPaneResetGen] = useState({
    performance: 0,
    binds: 0,
    gameplay: 0,
    hud: 0,
    sounds: 0,
    files: 0,
  });
  const [stagedPrompt, setStagedPrompt] = useState<DeadlockStagedPrompt | null>(null);
  const stagedPromptRef = useRef<DeadlockStagedPrompt | null>(null);
  stagedPromptRef.current = stagedPrompt;
  const stagedResolverRef = useRef<
    ((outcome: "installed" | "cancelled" | { failed: string }) => void) | null
  >(null);
  const stagedInFlightRef = useRef(false);
  const installKeptRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const activeWriteCountRef = useRef(0);
  const launchSyncSeqRef = useRef(0);
  const stateSeqRef = useRef(0);
  const refreshingRef = useRef(false);
  const refreshDueRef = useRef(false);
  const apiRef = useRef(api);
  apiRef.current = api;

  const beginWrite = useCallback(() => {
    // A read that started before this write would bring back the old values.
    if (refreshingRef.current) {
      refreshingRef.current = false;
      stateSeqRef.current += 1;
      refreshDueRef.current = true;
    }
    activeWriteCountRef.current += 1;
    setLocalBusy(true);
  }, []);

  const endWrite = useCallback(() => {
    activeWriteCountRef.current = Math.max(0, activeWriteCountRef.current - 1);
    if (activeWriteCountRef.current === 0) {
      setLocalBusy(false);
    }
  }, []);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    setModsTask(initialModsTask);
  }, [initialModsTask]);

  useEffect(() => {
    if (detail !== null) return;
    setPerfDirty(false);
    setBindsDirty(false);
    setGameplayDirty(false);
    setHpBarsDirty(false);
    setSoundsDirty(false);
    setFilesDirty(false);
    setLaunchDirty(false);
  }, [detail]);

  useEffect(() => {
    onBusyChange?.(localBusy || stagedPrompt !== null);
  }, [localBusy, stagedPrompt, onBusyChange]);

  useEffect(() => {
    return () => {
      onBusyChange?.(false);
    };
  }, [onBusyChange]);

  useEffect(() => {
    if (!settingsDraftStore) return;
    return settingsDraftStore.registerWriteGuard(
      () => activeWriteCountRef.current > 0 || stagedPromptRef.current !== null,
    );
  }, [settingsDraftStore]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const pending = stagedPromptRef.current;
      if (pending) {
        stagedPromptRef.current = null;
        void apiRef.current.cancelDeadlockStagedMod(pending.stagingId).catch(() => {});
        stagedResolverRef.current?.("cancelled");
        stagedResolverRef.current = null;
      }
    };
  }, []);

  const refreshState = useCallback(async () => {
    const seq = ++stateSeqRef.current;
    refreshingRef.current = true;
    refreshDueRef.current = false;
    try {
      const [nextLib, nextDetail] = await Promise.all([
        api.getDeadlockLibrary(),
        api.getDeadlockProfileDetail(),
      ]);
      if (!mountedRef.current || stateSeqRef.current !== seq) return;
      refreshingRef.current = false;
      setLibrary(nextLib);
      setDetail(nextDetail);
      setLoadFailed(false);
      const syncSeq = ++launchSyncSeqRef.current;
      if (nextDetail) {
        try {
          const sync = await api.getDeadlockLaunchSyncStatus();
          if (mountedRef.current && launchSyncSeqRef.current === syncSeq) {
            setLaunchSync(sync);
          }
        } catch {
          if (mountedRef.current && launchSyncSeqRef.current === syncSeq) {
            setLaunchSync(null);
          }
        }
      } else {
        setLaunchSync(null);
      }
    } catch (err) {
      if (mountedRef.current && stateSeqRef.current === seq) {
        refreshingRef.current = false;
        setLocalError(invokeErrorMessage(err));
        setLoadFailed(true);
      }
    }
  }, [api]);

  const activeDetailId = detail?.id ?? null;
  const refreshLaunchSync = useCallback(async () => {
    const syncSeq = ++launchSyncSeqRef.current;
    if (!activeDetailId) {
      setLaunchSync(null);
      return;
    }
    try {
      const sync = await api.getDeadlockLaunchSyncStatus();
      if (mountedRef.current && launchSyncSeqRef.current === syncSeq) {
        setLaunchSync(sync);
      }
    } catch {
      if (mountedRef.current && launchSyncSeqRef.current === syncSeq) {
        setLaunchSync(null);
      }
    }
  }, [api, activeDetailId]);

  useEffect(() => {
    void install.path;
    void refreshState();
  }, [install.path, refreshState]);

  const wasRunningRef = useRef(running);
  useEffect(() => {
    if (wasRunningRef.current && !running && library) refreshDueRef.current = true;
    wasRunningRef.current = running;
    if (refreshDueRef.current && !localBusy) void refreshState();
  }, [running, library, localBusy, refreshState]);

  useEffect(() => {
    if (tab !== "launch" || !activeDetailId) return;
    void refreshLaunchSync();
  }, [tab, activeDetailId, refreshLaunchSync]);

  // Cfgs may have been edited in another program meanwhile.
  const refreshCfgFiles = useCallback(async () => {
    const seq = stateSeqRef.current;
    try {
      const cfgFiles = await api.getDeadlockCfgFiles();
      if (!mountedRef.current || stateSeqRef.current !== seq || activeWriteCountRef.current > 0) {
        return;
      }
      setDetail((curr) => (curr && curr.id === activeDetailId ? { ...curr, cfgFiles } : curr));
    } catch {
      // The next full refresh reports it.
    }
  }, [api, activeDetailId]);

  useEffect(() => {
    if (!activeDetailId) return;
    const onFocus = () => {
      if (activeWriteCountRef.current > 0) return;
      void refreshLaunchSync();
      void refreshCfgFiles();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [activeDetailId, refreshLaunchSync, refreshCfgFiles]);

  const changedTabs = useMemo(() => {
    const next = new Set<DeadlockTab>();
    if (perfDirty) next.add("performance");
    if (bindsDirty) next.add("binds");
    if (gameplayDirty) next.add("gameplay");
    if (hpBarsDirty) next.add("hud");
    if (soundsDirty) next.add("sounds");
    if (filesDirty) next.add("files");
    if (launchDirty) next.add("launch");
    return next;
  }, [perfDirty, bindsDirty, gameplayDirty, hpBarsDirty, soundsDirty, filesDirty, launchDirty]);

  const combinedBusy = busy || localBusy;
  const combinedError = error ?? localError;

  function clearErrors() {
    onDismissError();
    setLocalError(null);
  }

  function openTab(next: DeadlockTab) {
    if (appSettingsOpen) onCloseAppSettings();
    setTab(next);
  }

  const profileId = detail?.id ?? null;
  useDeadlockExplicitDraft({
    store: settingsDraftStore,
    deadlockTab: "performance",
    storeTab: "comfig",
    profile: profileId,
    dirty: detail !== null && perfDirty,
    generation: paneResetGen.performance,
    onOpen: () => openTab("performance"),
    onDiscard: () => {
      setPerfDirty(false);
      setPaneResetGen((curr) => ({ ...curr, performance: curr.performance + 1 }));
    },
  });
  useDeadlockExplicitDraft({
    store: settingsDraftStore,
    deadlockTab: "binds",
    storeTab: "binds",
    profile: profileId,
    dirty: detail !== null && bindsDirty,
    generation: paneResetGen.binds,
    onOpen: () => openTab("binds"),
    onDiscard: () => {
      setBindsDirty(false);
      setPaneResetGen((curr) => ({ ...curr, binds: curr.binds + 1 }));
    },
  });
  useDeadlockExplicitDraft({
    store: settingsDraftStore,
    deadlockTab: "gameplay",
    storeTab: "gameplay",
    profile: profileId,
    dirty: detail !== null && gameplayDirty,
    generation: paneResetGen.gameplay,
    onOpen: () => openTab("gameplay"),
    onDiscard: () => {
      setGameplayDirty(false);
      setPaneResetGen((curr) => ({ ...curr, gameplay: curr.gameplay + 1 }));
    },
  });
  useDeadlockExplicitDraft({
    store: settingsDraftStore,
    deadlockTab: "hud",
    storeTab: "hud",
    profile: profileId,
    dirty: detail !== null && hpBarsDirty,
    generation: paneResetGen.hud,
    onOpen: () => openTab("hud"),
    onDiscard: () => {
      setHpBarsDirty(false);
      setPaneResetGen((curr) => ({ ...curr, hud: curr.hud + 1 }));
    },
  });
  useDeadlockExplicitDraft({
    store: settingsDraftStore,
    deadlockTab: "sounds",
    storeTab: "sounds",
    profile: profileId,
    dirty: detail !== null && soundsDirty,
    generation: paneResetGen.sounds,
    onOpen: () => openTab("sounds"),
    onDiscard: () => {
      setSoundsDirty(false);
      setPaneResetGen((curr) => ({ ...curr, sounds: curr.sounds + 1 }));
    },
  });
  useDeadlockExplicitDraft({
    store: settingsDraftStore,
    deadlockTab: "files",
    storeTab: "files",
    profile: profileId,
    dirty: detail !== null && filesDirty,
    generation: paneResetGen.files,
    onOpen: () => openTab("files"),
    onDiscard: () => {
      setFilesDirty(false);
      setPaneResetGen((curr) => ({ ...curr, files: curr.files + 1 }));
    },
  });

  function hasPendingDrafts(): boolean {
    if (settingsDraftStore) {
      return settingsDraftStore.getSnapshot().length > 0 || settingsDraftStore.isWriting();
    }
    return (
      perfDirty ||
      bindsDirty ||
      gameplayDirty ||
      hpBarsDirty ||
      soundsDirty ||
      filesDirty ||
      launchDirty
    );
  }

  function guardExit(next: () => void | Promise<void>) {
    if (requestExit) {
      requestExit(next);
    } else {
      void next();
    }
  }

  async function guardExitBoolean(next: () => Promise<boolean>): Promise<boolean> {
    if (requestExit && hasPendingDrafts()) {
      return new Promise((resolve) => requestExit(async () => resolve(await next())));
    }
    return next();
  }

  async function runAction<T>(
    fn: () => Promise<T>,
    feedback?: { source: string; success?: string; failure?: string; quiet?: boolean },
  ): Promise<T | null> {
    setLocalError(null);
    beginWrite();
    if (feedback) toast.startSave(feedback.source);
    try {
      const result = await fn();
      const kept = keptModsMessage(result);
      if (feedback) {
        if (kept) toast.finishSave(kept, feedback.source);
        else if (feedback.quiet) toast.noteQuietSave();
        else toast.finishSave(feedback.success, feedback.source);
      }
      return result;
    } catch (err) {
      const message = invokeErrorMessage(err) || "Operation failed.";
      setLocalError(message);
      if (feedback) {
        toast.failSave(message, feedback.failure ?? "Could not save", feedback.source);
      }
      // Mods found in the game folder may already have joined the profile.
      void refreshState();
      return null;
    } finally {
      endWrite();
    }
  }

  async function handleCaptureProfile(name: string): Promise<boolean> {
    return guardExitBoolean(async () => {
      const next = await runAction(() => api.captureDeadlockProfile(name), {
        source: "deadlock:profile-capture",
        success: "Profile saved",
      });
      if (!next) return false;
      setLibrary(next);
      await refreshState();
      return true;
    });
  }

  async function handleCreateProfile(name: string): Promise<boolean> {
    return guardExitBoolean(async () => {
      const next = await runAction(() => api.createDeadlockProfile(name, true), {
        source: "deadlock:profile-create",
        success: "Profile created",
      });
      if (!next) return false;
      setLibrary(next);
      await refreshState();
      return true;
    });
  }

  async function handleSwitchProfile(id: string): Promise<void> {
    guardExit(async () => {
      const next = await runAction(() => api.switchDeadlockProfile(id), {
        source: "deadlock:profile-switch",
        success: "Profile switched",
      });
      if (next) setLibrary(next);
      await refreshState();
    });
  }

  async function handleRenameProfile(id: string, name: string): Promise<boolean> {
    const next = await runAction(() => api.renameDeadlockProfile(id, name), {
      source: "deadlock:profile-rename",
      success: "Profile renamed",
    });
    if (!next) return false;
    setLibrary(next);
    await refreshState();
    return true;
  }

  async function handleDeleteProfile(id: string): Promise<boolean> {
    const runDelete = async () => {
      const next = await runAction(() => api.deleteDeadlockProfile(id), {
        source: "deadlock:profile-delete",
        success: "Profile deleted",
      });
      if (!next) return false;
      setLibrary(next);
      await refreshState();
      return true;
    };
    if (id === detail?.id) {
      return guardExitBoolean(runDelete);
    }
    return runDelete();
  }

  async function handleAdoptLiveGameinfo() {
    const next = await runAction(() => api.adoptDeadlockLiveGameinfo(), {
      source: "deadlock:gameinfo-adopt",
      success: "Adopted gameinfo.gi",
    });
    if (next) {
      setDetail(next);
      await refreshState();
    }
  }

  async function handleResetGameinfoToStock() {
    const next = await runAction(() => api.resetDeadlockProfileGameinfoToStock(), {
      source: "deadlock:gameinfo-reset",
      success: "Reset gameinfo.gi to stock",
    });
    if (next) {
      setDetail(next);
      await refreshState();
    }
  }

  function waitForStagedPrompt(
    outcome: Extract<DeadlockModInstallOutcome, { kind: "chooseVpks" }>,
  ): Promise<"installed" | "cancelled" | { failed: string }> {
    return new Promise((resolve) => {
      stagedResolverRef.current = resolve;
      const nextPrompt: DeadlockStagedPrompt = {
        stagingId: outcome.stagingId,
        archiveName: outcome.archiveName,
        displayName: outcome.displayName,
        entries: outcome.entries,
      };
      stagedPromptRef.current = nextPrompt;
      setStagedPrompt(nextPrompt);
    });
  }

  async function handleConfirmStaged(selectedPaths: string[]) {
    const prompt = stagedPromptRef.current;
    if (!prompt || stagedInFlightRef.current) return;
    stagedInFlightRef.current = true;
    setLocalError(null);
    beginWrite();
    toast.startSave("deadlock:mod-install", "Installing selected mods…");
    try {
      const next = await api.confirmDeadlockStagedMod(prompt.stagingId, selectedPaths);
      setDetail(next);
      installKeptRef.current ??= keptModsMessage(next);
      stagedPromptRef.current = null;
      setStagedPrompt(null);
      stagedResolverRef.current?.("installed");
      stagedResolverRef.current = null;
    } catch (err) {
      const { code, message } = parseInvokeError(err);
      setLocalError(message);
      toast.failSave(message, "Could not install", "deadlock:mod-install");
      void refreshState();
      if (code === "ImportReviewExpired" || code === "ProfileChanged") {
        stagedPromptRef.current = null;
        setStagedPrompt(null);
        stagedResolverRef.current?.({ failed: message });
        stagedResolverRef.current = null;
      }
    } finally {
      stagedInFlightRef.current = false;
      endWrite();
    }
  }

  async function handleCancelStaged() {
    const prompt = stagedPromptRef.current;
    if (!prompt || stagedInFlightRef.current) return;
    stagedInFlightRef.current = true;
    stagedPromptRef.current = null;
    setStagedPrompt(null);
    try {
      await api.cancelDeadlockStagedMod(prompt.stagingId);
    } catch {}
    stagedInFlightRef.current = false;
    stagedResolverRef.current?.("cancelled");
    stagedResolverRef.current = null;
  }

  async function handleImportMod() {
    setLocalError(null);
    installKeptRef.current = null;
    let writing = true;
    beginWrite();
    try {
      const outcome = await api.importDeadlockModDialog();
      if (!outcome || !mountedRef.current) return;
      if (outcome.kind === "installed") {
        setDetail(outcome.detail);
        await refreshState();
        toast.finishSave(keptModsMessage(outcome.detail) ?? "Mod imported", "deadlock:mod-import");
        return;
      }
      writing = false;
      endWrite();
      const picked = await waitForStagedPrompt(outcome);
      if (!mountedRef.current) return;
      if (picked === "installed") {
        await refreshState();
        toast.finishSave(installKeptRef.current ?? "Mod imported", "deadlock:mod-install");
      }
    } catch (err) {
      if (!mountedRef.current) return;
      const message = invokeErrorMessage(err);
      setLocalError(message);
      toast.failSave(message, "Could not import", "deadlock:mod-import");
      void refreshState();
    } finally {
      if (writing) endWrite();
    }
  }

  async function handleInstallGameBananaMany(
    id: number,
    fileIds: number[],
    section: GameBananaSection,
  ): Promise<ModInstallResult> {
    if (fileIds.length === 0) return true;
    setLocalError(null);
    installKeptRef.current = null;
    let writing = true;
    beginWrite();
    let installedCount = 0;
    try {
      for (let index = 0; index < fileIds.length; index += 1) {
        if (!mountedRef.current) return true;
        toast.startSave(
          "deadlock:mod-install",
          fileIds.length > 1 ? `Installing ${index + 1} of ${fileIds.length}…` : "Installing mod…",
        );
        const outcome = await api.installDeadlockGameBananaMod(id, fileIds[index], section);
        if (!mountedRef.current) {
          if (outcome.kind === "chooseVpks") {
            void apiRef.current.cancelDeadlockStagedMod(outcome.stagingId).catch(() => {});
          }
          return true;
        }
        if (outcome.kind === "installed") {
          setDetail(outcome.detail);
          installKeptRef.current ??= keptModsMessage(outcome.detail);
          installedCount += 1;
          continue;
        }
        toast.cancelSave("deadlock:mod-install");
        writing = false;
        endWrite();
        const picked = await waitForStagedPrompt(outcome);
        if (!mountedRef.current) return true;
        writing = true;
        beginWrite();
        if (picked === "installed") {
          installedCount += 1;
        } else if (typeof picked === "object") {
          if (installedCount > 0) await refreshState();
          return picked;
        }
      }
      if (!mountedRef.current) return true;
      if (installedCount > 0) {
        await refreshState();
        toast.finishSave(
          installKeptRef.current ??
            (installedCount > 1 ? `Installed ${installedCount} files` : "Mod installed"),
          "deadlock:mod-install",
        );
      } else {
        toast.cancelSave("deadlock:mod-install");
      }
      return true;
    } catch (err) {
      if (!mountedRef.current) return { failed: invokeErrorMessage(err) };
      const message = invokeErrorMessage(err);
      setLocalError(message);
      toast.failSave(message, "Could not install", "deadlock:mod-install");
      await refreshState();
      return { failed: message };
    } finally {
      if (writing) endWrite();
    }
  }

  async function handleInstallGameBanana(
    id: number,
    fileId: number,
    section: GameBananaSection,
  ): Promise<ModInstallResult> {
    return handleInstallGameBananaMany(id, [fileId], section);
  }

  async function handleToggleMod(modId: string, enabled: boolean) {
    const next = await runAction(() => api.setDeadlockModEnabled(modId, enabled), {
      source: "deadlock:mod-toggle",
      success: enabled ? "Mod enabled" : "Mod disabled",
    });
    if (next) {
      setDetail(next);
      await refreshState();
    }
  }

  async function handleReorderMods(modIds: string[]) {
    const next = await runAction(() => api.reorderDeadlockMods(modIds), {
      source: "deadlock:mod-reorder",
      quiet: true,
    });
    if (!next) return;
    setDetail(next);
    if (next.keptMods) await refreshState();
  }

  async function handleRemoveMod(modId: string) {
    const next = await runAction(() => api.removeDeadlockMod(modId), {
      source: "deadlock:mod-remove",
      success: "Mod removed",
    });
    if (next) {
      setDetail(next);
      await refreshState();
    }
  }

  async function handleSavePerfConfig(config: DeadlockPerfConfig): Promise<boolean> {
    const next = await runAction(() => api.setDeadlockPerfConfig(config), {
      source: "deadlock:perf-save",
      success: "Applied performance settings",
    });
    if (!next) return false;
    setDetail(next);
    await refreshState();
    return true;
  }

  async function handleRebuildPerfMods(): Promise<boolean> {
    const next = await runAction(() => api.rebuildDeadlockPerfMods(), {
      source: "deadlock:perf-rebuild-mods",
      success: "Rebuilt performance packs",
    });
    if (!next) return false;
    setDetail(next);
    await refreshState();
    return true;
  }

  async function handleCleanDeadVideoKeys(): Promise<string[] | null> {
    const res = await runAction(() => api.cleanDeadlockVideoDeadKeys(), {
      source: "deadlock:video-clean",
      success: "Cleaned dead video.txt lines",
    });
    if (!res) return null;
    setDetail(res.detail);
    await refreshState();
    return res.removedKeys;
  }

  async function handleImportConfigDialog(): Promise<DeadlockConfigImportReview | null> {
    return runAction(() => api.importDeadlockConfigDialog(), {
      source: "deadlock:config-import-inspect",
      quiet: true,
    });
  }

  async function handleApplyConfigImport(
    overrides: DeadlockPerfOverrides,
    extraConvars: Record<string, string>,
    packStagingId?: string | null,
    selectedPackVpks?: string[],
  ): Promise<boolean> {
    const next = await runAction(
      () => api.applyDeadlockConfigImport(overrides, extraConvars, packStagingId, selectedPackVpks),
      {
        source: "deadlock:config-import-apply",
        success:
          selectedPackVpks && selectedPackVpks.length > 0
            ? "Imported pack mods and overrides"
            : "Applied imported overrides",
      },
    );
    if (!next) return false;
    setDetail(next);
    await refreshState();
    return true;
  }

  async function handleCancelConfigImport(stagingId: string): Promise<void> {
    try {
      await api.cancelDeadlockStagedMod(stagingId);
    } catch {
      // Staged archive may already have expired or been cleared.
    }
  }

  async function handleSaveLaunchOptions(options: string, writeSteam: boolean): Promise<boolean> {
    setLocalError(null);
    beginWrite();
    toast.startSave("deadlock:launch-save");
    try {
      const res = await api.setDeadlockLaunchOptions(options, writeSteam);
      setDetail((curr) => (curr ? { ...curr, launchOptions: res.launchOptions } : curr));
      await refreshState();
      if (!writeSteam) {
        toast.noteQuietSave();
        return true;
      }
      if (res.steamWrite === "written") {
        toast.finishSave("Written to Steam", "deadlock:launch-save");
        return true;
      }
      const message =
        res.steamWrite === "steam_open"
          ? "Saved to profile. Close Steam, then write to Steam again."
          : res.steamWrite === "no_account"
            ? "Saved to profile, but no Steam account config was found for app 1422450."
            : "Saved to profile, but could not write Steam's launch options.";
      setLocalError(message);
      toast.failSave(message, "Could not write to Steam", "deadlock:launch-save");
      return false;
    } catch (err) {
      const message = invokeErrorMessage(err) || "Operation failed.";
      setLocalError(message);
      toast.failSave(message, "Could not save", "deadlock:launch-save");
      return false;
    } finally {
      endWrite();
    }
  }

  async function handleAdoptSteamLaunchOptions(): Promise<boolean> {
    const res = await runAction(() => api.adoptDeadlockSteamLaunchOptions(), {
      source: "deadlock:launch-adopt",
      success: "Adopted Steam options",
    });
    if (!res) return false;
    setDetail((curr) => (curr ? { ...curr, launchOptions: res.launchOptions } : curr));
    await refreshState();
    return true;
  }

  async function handleSaveCfgFile(path: string, text: string): Promise<boolean> {
    const nextFiles = await runAction(() => api.saveDeadlockCfgFile(path, text), {
      source: "deadlock:cfg-save",
      success: `Saved ${path}`,
    });
    if (!nextFiles) return false;
    setDetail((curr) => (curr ? { ...curr, cfgFiles: nextFiles } : curr));
    return true;
  }

  async function handleDeleteCfgFile(path: string): Promise<boolean> {
    const nextFiles = await runAction(() => api.deleteDeadlockCfgFile(path), {
      source: "deadlock:cfg-delete",
      success: `Deleted ${path}`,
    });
    if (!nextFiles) return false;
    setDetail((curr) => (curr ? { ...curr, cfgFiles: nextFiles } : curr));
    return true;
  }

  async function handleSaveHitsounds(config: DeadlockHitsoundConfig): Promise<void> {
    const nextDetail = await runAction(() => api.setDeadlockHitsoundsConfig(config), {
      source: "deadlock:hitsounds-save",
      success: "Custom sounds saved",
    });
    if (nextDetail) {
      setDetail(nextDetail);
      await refreshState();
    }
  }

  async function handleSaveHpBars(config: DeadlockHpBarConfig): Promise<void> {
    const nextDetail = await runAction(() => api.setDeadlockHpBarsConfig(config), {
      source: "deadlock:hpbars-save",
      success: config.enabled ? "Applied HP bars" : "Restored stock HP bars",
    });
    if (nextDetail) {
      setDetail(nextDetail);
      await refreshState();
    }
  }

  async function handleSaveCrosshair(config: DeadlockCrosshairConfig): Promise<void> {
    const nextDetail = await runAction(() => api.setDeadlockCrosshairConfig(config), {
      source: "deadlock:crosshair-save",
      success: config.enabled ? "Applied crosshair" : "Restored stock crosshair",
    });
    if (nextDetail) {
      setDetail(nextDetail);
      await refreshState();
    }
  }

  async function handleSaveGameplay(config: DeadlockGameplayConfig): Promise<void> {
    const hasOverrides = Object.values(config).some((value) => value !== undefined);
    const nextDetail = await runAction(() => api.setDeadlockGameplayConfig(config), {
      source: "deadlock:gameplay-save",
      success: hasOverrides ? "Applied gameplay settings" : "Restored stock gameplay settings",
    });
    if (nextDetail) {
      setDetail(nextDetail);
      await refreshState();
    }
  }

  async function handleSaveBinds(config: DeadlockBindsConfig): Promise<void> {
    const hasOverrides =
      Object.keys(config.actions ?? {}).length > 0 ||
      Object.keys(config.consoleBinds ?? {}).length > 0 ||
      config.abilityQuickCast1 !== undefined ||
      config.abilityQuickCast2 !== undefined ||
      config.abilityQuickCast3 !== undefined ||
      config.abilityQuickCast4 !== undefined ||
      config.itemQuickCast !== undefined ||
      config.altCastMode !== undefined;
    const nextDetail = await runAction(() => api.setDeadlockBindsConfig(config), {
      source: "deadlock:binds-save",
      success: hasOverrides ? "Applied keybinds" : "Restored stock keybinds",
    });
    if (nextDetail) {
      setDetail(nextDetail);
      await refreshState();
    }
  }

  function handleSetupImported(result: DeadlockSetupImportResult) {
    setLibrary(result.library);
    if (result.library.activeProfileId === result.detail.id) {
      setDetail(result.detail);
      setPaneResetGen((prev) => ({
        performance: prev.performance + 1,
        binds: prev.binds + 1,
        gameplay: prev.gameplay + 1,
        hud: prev.hud + 1,
        sounds: prev.sounds + 1,
        files: prev.files + 1,
      }));
    } else {
      void refreshState();
    }
    const sections = result.appliedSections?.join(", ");
    const skipped = result.skippedMods?.length ?? 0;
    const summary = sections
      ? `Imported into ${result.detail.name}: ${sections}`
      : `Imported into ${result.detail.name}`;
    const imported = skipped > 0 ? `${summary} (${skipped} mod(s) skipped)` : summary;
    const kept = keptModsMessage(result.library);
    toast.finishSave(kept ? `${imported}. ${kept}` : imported, "deadlock:setup-import");
  }

  const trimmedSetup = setupName.trim();
  const canCreateFirst =
    trimmedSetup.length > 0 && trimmedSetup.length <= 80 && !running && !combinedBusy;
  const gameinfo = library?.gameinfo ?? null;

  return (
    <section
      data-testid="deadlock-workspace"
      className="flex min-h-0 w-full flex-1 flex-col overflow-hidden"
    >
      <ReadyHeader
        path={install.path}
        running={running}
        launching={launching}
        disabled={combinedBusy}
        blockedReason={combinedBusy ? "Wait for the current operation to finish." : undefined}
        launchWarning={deadlockLaunchSyncWarning(launchSync)}
        launchLabel="Launch Deadlock"
        launchTestId="launch-deadlock"
        copyPathTestId="deadlock-install-path-copy"
        launchWarningTitle="Steam's launch options differ from this profile."
        gameSwitcher={gameSwitcher}
        onLaunch={onLaunch}
        onCancelLaunch={onCancelLaunch}
        menu={
          <DeadlockProfileMenu
            library={library}
            loadFailed={loadFailed}
            running={running}
            busy={combinedBusy}
            openRequest={profileMenuRequest}
            onSwitch={handleSwitchProfile}
            onCapture={handleCaptureProfile}
            onCreate={handleCreateProfile}
            onRename={handleRenameProfile}
            onDelete={handleDeleteProfile}
            onImportSetup={() => {
              setModsTask("import");
              openTab("mods");
            }}
            onChangeInstall={() => guardExit(onChangeInstall)}
          />
        }
      />

      <SaveAlertSlot />
      <OperationError message={combinedError} onDismiss={clearErrors} />

      {library && detail ? (
        <WorkspaceShell
          tab={tab}
          groups={DEADLOCK_TAB_GROUPS}
          labels={DEADLOCK_TAB_LABELS}
          icons={DEADLOCK_TAB_ICONS}
          navLabel="Deadlock"
          tabTestIdPrefix="deadlock-tab"
          onTab={openTab}
          scrollIdentity={`${install.path}:${detail.id}`}
          page={appSettingsOpen ? "app" : null}
          changed={changedTabs}
          utility={
            <>
              <button
                type="button"
                data-testid="deadlock-guide-open"
                className="settings-nav-item"
                title={`Guide for ${appSettingsOpen ? "App settings" : DEADLOCK_TAB_LABELS[tab]}`}
                onClick={() =>
                  void openLink(
                    guideUrl(
                      appSettingsOpen ? "app-settings" : "deadlock",
                      appVersion,
                      import.meta.env.DEV,
                    ),
                  )
                }
              >
                <BookOpen size={16} aria-hidden="true" />
                <span className="settings-nav-label">Guide</span>
              </button>
              <button
                type="button"
                data-testid="deadlock-app-settings"
                data-active={appSettingsOpen ? "true" : "false"}
                aria-current={appSettingsOpen ? "page" : undefined}
                onClick={onOpenAppSettings}
                className="settings-nav-item"
              >
                <GearSix size={16} aria-hidden="true" />
                <span className="settings-nav-label">App settings</span>
              </button>
            </>
          }
        >
          <div hidden={appSettingsOpen}>
            <div hidden={tab !== "performance"}>
              <DeadlockPerformancePane
                key={paneResetGen.performance}
                detail={detail}
                active={!appSettingsOpen && tab === "performance"}
                running={running}
                busy={combinedBusy}
                onSavePerfConfig={handleSavePerfConfig}
                onRebuildPerfMods={handleRebuildPerfMods}
                onCleanDeadVideoKeys={handleCleanDeadVideoKeys}
                onImportConfigDialog={handleImportConfigDialog}
                onApplyConfigImport={handleApplyConfigImport}
                onCancelConfigImport={handleCancelConfigImport}
                onOpenInstalledMods={() => {
                  setModsTask("installed");
                  openTab("mods");
                }}
                onDirtyChange={setPerfDirty}
              />
            </div>

            <div hidden={tab !== "binds"}>
              <DeadlockBindsPane
                key={paneResetGen.binds}
                detail={detail}
                active={!appSettingsOpen && tab === "binds"}
                running={running}
                busy={combinedBusy}
                onSaveBinds={handleSaveBinds}
                onDirtyChange={setBindsDirty}
              />
            </div>

            <div hidden={tab !== "gameplay"}>
              <DeadlockGameplayPane
                key={paneResetGen.gameplay}
                detail={detail}
                active={!appSettingsOpen && tab === "gameplay"}
                running={running}
                busy={combinedBusy}
                onSaveGameplay={handleSaveGameplay}
                onDirtyChange={setGameplayDirty}
              />
            </div>

            <div hidden={tab !== "hud"}>
              <DeadlockHpBarsPane
                key={paneResetGen.hud}
                api={api}
                detail={detail}
                active={!appSettingsOpen && tab === "hud"}
                running={running}
                busy={combinedBusy}
                initialTask={initialHudTask}
                onSaveHpBars={handleSaveHpBars}
                onSaveCrosshair={handleSaveCrosshair}
                onInstallGameBanana={handleInstallGameBanana}
                onInstallGameBananaMany={handleInstallGameBananaMany}
                onReorderMods={handleReorderMods}
                onOpenInstalledMods={() => {
                  setModsTask("installed");
                  openTab("mods");
                }}
                onDirtyChange={setHpBarsDirty}
              />
            </div>

            <div hidden={tab !== "sounds"}>
              <DeadlockSoundsPane
                key={paneResetGen.sounds}
                api={api}
                detail={detail}
                active={!appSettingsOpen && tab === "sounds"}
                running={running}
                busy={combinedBusy}
                onSaveHitsounds={handleSaveHitsounds}
                onInstallGameBanana={handleInstallGameBanana}
                onInstallGameBananaMany={handleInstallGameBananaMany}
                onOpenInstalledMods={() => {
                  setModsTask("installed");
                  openTab("mods");
                }}
                onDirtyChange={setSoundsDirty}
              />
            </div>

            <div hidden={tab !== "mods"}>
              <DeadlockModsPane
                api={api}
                active={!appSettingsOpen && tab === "mods"}
                install={install}
                library={library}
                detail={detail}
                running={running}
                busy={combinedBusy}
                task={modsTask}
                onTaskChange={setModsTask}
                onImportMod={handleImportMod}
                onToggleMod={handleToggleMod}
                onReorderMods={handleReorderMods}
                onRemoveMod={handleRemoveMod}
                onInstallGameBanana={handleInstallGameBanana}
                onInstallGameBananaMany={handleInstallGameBananaMany}
                onAdoptLiveGameinfo={handleAdoptLiveGameinfo}
                onResetGameinfoToStock={handleResetGameinfoToStock}
                onChangeInstall={() => guardExit(onChangeInstall)}
                onBeforeSetupReplace={guardExit}
                onSetupImported={handleSetupImported}
                onSetupImportFailed={() => void refreshState()}
              />
            </div>

            <div hidden={tab !== "files"}>
              <DeadlockFilesPane
                key={paneResetGen.files}
                detail={detail}
                active={!appSettingsOpen && tab === "files"}
                running={running}
                busy={combinedBusy}
                onSaveFile={handleSaveCfgFile}
                onDeleteFile={handleDeleteCfgFile}
                onDirtyChange={setFilesDirty}
              />
            </div>

            <div hidden={tab !== "launch"}>
              <DeadlockLaunchDraftBoundary
                store={settingsDraftStore}
                profile={detail.id}
                active={!appSettingsOpen && tab === "launch"}
                blocked={running || combinedBusy}
                onOpen={() => openTab("launch")}
                onDiscard={() => setLaunchDirty(false)}
              >
                <DeadlockLaunchPane
                  detail={detail}
                  active={!appSettingsOpen && tab === "launch"}
                  launchSync={launchSync}
                  running={running}
                  busy={combinedBusy}
                  onSaveLaunchOptions={handleSaveLaunchOptions}
                  onAdoptSteamLaunchOptions={handleAdoptSteamLaunchOptions}
                  onRefreshLaunchSync={refreshLaunchSync}
                  onDirtyChange={setLaunchDirty}
                />
              </DeadlockLaunchDraftBoundary>
            </div>
          </div>

          {appSettingsOpen ? appSettingsContent : null}

          <DeadlockStagedVpkModal
            open={!appSettingsOpen}
            prompt={stagedPrompt}
            locked={combinedBusy}
            running={running}
            onConfirm={handleConfirmStaged}
            onCancel={handleCancelStaged}
          />
        </WorkspaceShell>
      ) : appSettingsOpen && appSettingsContent ? (
        <div className="settings-scroll">
          <div className="settings-content">{appSettingsContent}</div>
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          {!library && loadFailed ? (
            <>
              <h1 className="t-pane">Could not load profiles</h1>
              <button
                type="button"
                data-testid="deadlock-load-retry"
                onClick={() => {
                  clearErrors();
                  setLoadFailed(false);
                  void refreshState();
                }}
                className="btn btn-primary mt-6"
              >
                Retry
              </button>
            </>
          ) : !library ? (
            <p className="t-meta" role="status">
              <Loading>Loading profiles…</Loading>
            </p>
          ) : library.profiles.length > 0 ? (
            <>
              <p className="eyebrow">No active profile</p>
              <h1 className="t-pane mt-3">Choose a profile</h1>
              <p className="t-body mt-3 max-w-md text-ink-muted">
                {running
                  ? "Close Deadlock before switching to a saved profile."
                  : "Switching profiles replaces your installed Deadlock addons and cfg files."}
              </p>
              <button
                type="button"
                onClick={() => setProfileMenuRequest((r) => r + 1)}
                disabled={combinedBusy}
                className="btn btn-primary mt-6"
              >
                Choose profile
              </button>
            </>
          ) : (
            <div className="flex w-full max-w-lg flex-col items-center">
              <p className="eyebrow">Profile library</p>
              <h1 className="t-pane mt-3">Save your first profile</h1>
              <p className="t-body mt-2 max-w-md text-ink-muted">
                {library.liveAddonCount} live addon VPK(s) found in game/citadel/addons.
              </p>

              {gameinfo?.pgiMismatch ? (
                <Alert tone="warn" testId="deadlock-pgi-mismatch" className="mt-4 w-full text-left">
                  <span>
                    Deadlock updated gameinfo.gi (live PGIVersion{" "}
                    <code className="font-mono text-ink">
                      {gameinfo.livePgiVersion ?? "unknown"}
                    </code>
                    ).
                  </span>
                </Alert>
              ) : null}

              <div className="mt-5 flex w-full flex-wrap items-center justify-center gap-2">
                <label className="sr-only" htmlFor="deadlock-first-profile-name">
                  Profile name
                </label>
                <input
                  id="deadlock-first-profile-name"
                  data-testid="deadlock-first-profile-name"
                  type="text"
                  maxLength={80}
                  disabled={running || combinedBusy}
                  value={setupName}
                  onChange={(event) => setSetupName(event.target.value)}
                  className="input min-w-52 flex-1"
                />
                <button
                  type="button"
                  data-testid="deadlock-first-capture"
                  disabled={!canCreateFirst}
                  onClick={() => void handleCaptureProfile(trimmedSetup)}
                  className="btn btn-primary"
                >
                  Save current setup
                </button>
                <button
                  type="button"
                  data-testid="deadlock-first-create-empty"
                  disabled={!canCreateFirst}
                  onClick={() => void handleCreateProfile(trimmedSetup)}
                  className="btn btn-ghost"
                >
                  <Plus size={14} aria-hidden="true" />
                  New empty profile
                </button>
              </div>
              <button
                type="button"
                data-testid="deadlock-change-install"
                onClick={onChangeInstall}
                disabled={combinedBusy || running}
                className="btn btn-quiet mt-4"
              >
                Change install
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
