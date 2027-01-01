import { BookOpen, GearSix, VideoCamera } from "@phosphor-icons/react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { DeadlockSurface } from "../deadlock-scene/DeadlockPages";
import { DeadlockDownloads } from "../deadlock-scene/downloads";
import { type HomeView, readOpen, writeOpen } from "../deadlock-scene/memory";
import type { DeadlockPageHost } from "../deadlock-scene/panel/host";
import type { SaveDetail } from "../deadlock-scene/useConfigDraft";
import { AppStatusProvider } from "../hooks/useAppStatus";
import { useCommitted } from "../hooks/useCommitted";
import { useOpenLink } from "../hooks/useOpenLink";
import { useReadOnReturn } from "../hooks/useReadOnReturn";
import type { Api } from "../lib/api";
import {
  BridgeError,
  type DeadlockInstall,
  type DeadlockLaunchSyncStatus,
  type DeadlockLibrary,
  type DeadlockModInstallOutcome,
  type DeadlockProfileDetail,
  type DeadlockSetupImportResult,
  type GameBananaSection,
  invokeErrorMessage,
  parseInvokeError,
} from "../lib/bridge";
import { useAddChecks, useChecks, useSettled } from "../lib/checks";
import { gameinfoChecks, gameinfoFix } from "../lib/deadlock-gameinfo-ui";
import { searchDeadlock } from "../lib/deadlock-search";
import {
  DEADLOCK_PANELS,
  DEADLOCK_TAB_GROUPS,
  DEADLOCK_TAB_LABELS,
  type DeadlockModsTask,
  type DeadlockTab,
  deadlockPanel,
  draftPage,
  keptMessage,
} from "../lib/deadlock-ui";
import { guideUrl } from "../lib/guide";
import { launchCheck } from "../lib/launch-checks";
import type { ModInstallResult } from "../lib/mods-ui";
import { SettingsBusyQueue } from "../lib/settings-busy-ui";
import { createSettingsDraftStore, type SettingsDraftStore } from "../lib/settings-drafts";
import type { SettingsTab } from "../lib/settings-ui";
import { type FrameGame, GameFrame } from "../SettingsLayout";
import { Page } from "../scene/panel/Page";
import { UndoButton } from "../scene/UndoButton";
import { UndoContext, useSceneUndo } from "../scene/useSceneUndo";
import { ChecksPanel } from "./checks/Checks";
import { DeadlockProfileMenu } from "./deadlock/DeadlockProfileMenu";
import {
  type DeadlockStagedPrompt,
  DeadlockStagedVpkModal,
} from "./deadlock/DeadlockStagedVpkModal";
import { DownloadBar } from "./deadlock/DownloadBar";
import { ReadyHeader } from "./ReadyPanel/ReadyHeader";
import { SetupPage } from "./SetupFrame";
import { OperationError } from "./ui/OperationError";
import { Loading } from "./ui/Spinner";
import { SaveAlertSlot, useToast } from "./ui/Toast";
import { SETTINGS_TAB_ICONS } from "./ui/tabIcons";

const DEADLOCK: FrameGame<DeadlockTab> = {
  home: "home",
  start: { at: "hero", label: "Hero" },
  row: DEADLOCK_PANELS,
  panel: deadlockPanel,
  labels: DEADLOCK_TAB_LABELS,
  groups: DEADLOCK_TAB_GROUPS,
  icons: {
    ...SETTINGS_TAB_ICONS,
    camera: VideoCamera,
    graphics: SETTINGS_TAB_ICONS.comfig,
  },
  search: searchDeadlock,
  keepScroll: ["app"],
  testId: "deadlock-tab",
};

/** The file editor undoes its own steps. */
const OWN_UNDO: ReadonlySet<DeadlockTab> = new Set(["files"]);
/** The backend's code for a write that was meant for another profile. */
const PROFILE_CHANGED = "ProfileChanged";
/** The backend's code for a write that Steam's own update is in the way of. */
const DEADLOCK_UPDATING = "DeadlockUpdating";
const STEAM_UPDATES = "Deadlock is being updated by Steam";
const STILL_SAVING = "another change is still saving";

const noError = () => {};

function sessionMemory(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

type Copy = {
  source: string;
  success?: string;
  failure?: string;
  quiet?: boolean;
} & Target;

type Target = {
  /** The profile a change was made in, when that can be another than the one open by now. */
  profile?: string | null;
  /** What was changed, for when it could not be saved in that profile. */
  what?: string;
};

/** Deadlock once its install is confirmed: the header, and the frame TF2 has too. */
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
  initialTab,
  initialModsTask = "installed",
  settingsDraftStore,
  requestExit,
  onBusyChange,
  launching = false,
  launchWaits = false,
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
  initialModsTask?: DeadlockModsTask;
  settingsDraftStore?: SettingsDraftStore;
  requestExit?: (next: () => void | Promise<void>, native?: boolean, onCancel?: () => void) => void;
  onBusyChange?: (busy: boolean) => void;
  launching?: boolean;
  /** Launch was clicked and waits for the last change to be saved. */
  launchWaits?: boolean;
  /** Launches once what was just changed is saved and `ready` says that nothing else is in the way. */
  onLaunch: (ready: () => Promise<boolean>) => void;
  onCancelLaunch?: () => void;
  onChangeInstall: () => void;
  onOpenAppSettings: () => void;
  onCloseAppSettings: () => void;
}) {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const committed = useCommitted();
  const openLink = useOpenLink();
  const [opened] = useState(() =>
    initialTab
      ? { tab: initialTab, view: { at: deadlockPanel(initialTab) ? "eye" : "hero" } as HomeView }
      : readOpen(sessionMemory()),
  );
  const [tab, setTab] = useState<DeadlockTab>(opened.tab);
  const [view, setView] = useState<HomeView>(opened.view);
  useEffect(() => writeOpen(sessionMemory(), tab, view), [tab, view]);
  const [modsTask, setModsTask] = useState<DeadlockModsTask>(initialModsTask);
  const [library, setLibrary] = useState<DeadlockLibrary | null>(null);
  const [detail, setDetail] = useState<DeadlockProfileDetail | null>(null);
  const [launchSync, setLaunchSync] = useState<DeadlockLaunchSyncStatus | null>(null);
  const [saving, setSaving] = useState(false);
  const [queue] = useState(() => new SettingsBusyQueue(setSaving));
  /** What goes on besides a page's own saves; a switch also takes the drafts' profile away. */
  const [going, setGoing] = useState({ others: 0, switches: 0 });
  const [localError, setLocalError] = useState<string | null>(null);
  const [downloads] = useState(() => new DeadlockDownloads(setLocalError));
  const downloading = useSyncExternalStore(downloads.subscribe, downloads.busy);
  const [loadFailed, setLoadFailed] = useState(false);
  const [profileMenuRequest, setProfileMenuRequest] = useState(0);
  const [setupName, setSetupName] = useState("Main");
  const [filesReset, setFilesReset] = useState(0);
  const [openFile, setOpenFile] = useState<{ path: string } | null>(null);
  const [ownDrafts] = useState(createSettingsDraftStore);
  const drafts = settingsDraftStore ?? ownDrafts;
  const waiting = useSyncExternalStore(drafts.subscribe, drafts.getSnapshot);
  const [stagedPrompt, setStagedPrompt] = useState<DeadlockStagedPrompt | null>(null);
  const stagedPromptRef = useRef<DeadlockStagedPrompt | null>(null);
  stagedPromptRef.current = stagedPrompt;
  const stagedResolverRef = useRef<
    ((outcome: "installed" | "cancelled" | { failed: string }) => void) | null
  >(null);
  const stagedInFlightRef = useRef(false);
  /** The profile that the staged files were picked for. */
  const stagedForRef = useRef<string | null>(null);
  const installKeptRef = useRef<string | null>(null);
  /** What a read during a write found in the game folder and kept. */
  const foundRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const launchSyncSeqRef = useRef(0);
  const stateSeqRef = useRef(0);
  const refreshingRef = useRef(false);
  /** The last read failed, so what is shown may be older than what the profile holds. */
  const staleRef = useRef(false);
  const refreshDueRef = useRef(false);
  const apiRef = useRef(api);
  apiRef.current = api;

  const detailRef = useRef(detail);
  detailRef.current = detail;
  const outside = useRef(busy);
  outside.current = busy;

  useEffect(() => {
    onBusyChange?.(saving || downloading || stagedPrompt !== null);
  }, [saving, downloading, stagedPrompt, onBusyChange]);

  useEffect(() => {
    return () => {
      onBusyChange?.(false);
    };
  }, [onBusyChange]);

  useEffect(() => {
    return drafts.registerWriteGuard(
      () => queue.active || downloads.busy() || stagedPromptRef.current !== null,
      downloads,
    );
  }, [drafts, downloads, queue]);

  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    void api
      .onGameBananaInstallProgress((event) => downloads.progress(event))
      .then((unlisten) => {
        if (disposed) unlisten();
        else stop = unlisten;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      stop?.();
    };
  }, [api, downloads]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      void downloads.stopAll().catch(() => {});
      const pending = stagedPromptRef.current;
      if (pending) {
        stagedPromptRef.current = null;
        void apiRef.current.cancelDeadlockStagedMod(pending.stagingId).catch(() => {});
        stagedResolverRef.current?.("cancelled");
        stagedResolverRef.current = null;
      }
    };
  }, [downloads]);

  const readLaunchSync = useCallback(
    async (active: boolean) => {
      const seq = ++launchSyncSeqRef.current;
      const sync = active ? await api.getDeadlockLaunchSyncStatus().catch(() => null) : null;
      if (mountedRef.current && launchSyncSeqRef.current === seq) setLaunchSync(sync);
    },
    [api],
  );

  const reading = useReadOnReturn({
    blocked: running || busy || saving || !library,
    saving: () => queue.active,
    read: () => void refreshState(true),
  });

  /**
   * Reads the profile again; "replaced" when a later read or write took its place.
   * With `quiet` a failure isn't told, because nothing was asked for or changed.
   */
  const wasRunningRef = useRef(running);
  /** Says what execs saved on its own. During a write, the write says it in place of its own line. */
  const tellKept = useCallback(
    (kept: string | null) => {
      if (queue.active) foundRef.current ??= kept;
      else if (kept) {
        toastRef.current.startSave("deadlock:found");
        toastRef.current.finishSave(kept, "deadlock:found");
      }
    },
    [queue],
  );
  const finishRef = useRef((_from: DeadlockProfileDetail) => {});
  const refreshState = useCallback(
    async (quiet = false): Promise<"read" | "failed" | "replaced"> => {
      reading();
      const seq = ++stateSeqRef.current;
      refreshingRef.current = true;
      refreshDueRef.current = false;
      try {
        const [nextLib, nextDetail] = await Promise.all([
          api.getDeadlockLibrary(),
          api.getDeadlockProfileDetail(),
        ]);
        if (!mountedRef.current) return "failed";
        if (stateSeqRef.current !== seq) return "replaced";
        refreshingRef.current = false;
        staleRef.current = false;
        setLibrary(nextLib);
        setDetail(nextDetail);
        setLoadFailed(false);
        tellKept(keptMessage(nextLib) ?? keptMessage(nextDetail));
        const { unfinished, updating } = nextDetail?.gameinfo ?? {};
        if (unfinished && wasRunningRef.current)
          tellKept(`Finishing ${unfinished} once Deadlock is closed`);
        else if (nextDetail && unfinished && !updating && !queue.active)
          finishRef.current(nextDetail);
        // An update could replace them before the next change here saves them.
        else if (nextDetail && !unfinished && !queue.active && !wasRunningRef.current) {
          void api
            .takeInDeadlockEdits(nextDetail.id)
            .then((keptEdits) => mountedRef.current && tellKept(keptMessage({ keptEdits })))
            .catch(() => null);
        }
        // Nothing that waits for the profile has to wait for Steam's files too.
        void readLaunchSync(nextDetail !== null);
        return "read";
      } catch (err) {
        if (!mountedRef.current) return "failed";
        if (stateSeqRef.current !== seq) return "replaced";
        refreshingRef.current = false;
        if (quiet) return "failed";
        staleRef.current = true;
        setLocalError(invokeErrorMessage(err));
        setLoadFailed(true);
        return "failed";
      }
    },
    [api, readLaunchSync, reading, queue, tellKept],
  );

  const activeDetailId = detail?.id ?? null;
  const refreshLaunchSync = useCallback(
    () => readLaunchSync(activeDetailId !== null),
    [readLaunchSync, activeDetailId],
  );

  useEffect(() => {
    void install.path;
    void refreshState();
  }, [install.path, refreshState]);

  useEffect(() => {
    if (wasRunningRef.current && !running && library) refreshDueRef.current = true;
    wasRunningRef.current = running;
    if (refreshDueRef.current && !saving) void refreshState();
  }, [running, library, saving, refreshState]);

  useEffect(() => {
    if (tab !== "launch" || !activeDetailId) return;
    void refreshLaunchSync();
  }, [tab, activeDetailId, refreshLaunchSync]);

  const pending = useMemo(() => waiting.filter((entry) => entry.game === "deadlock"), [waiting]);
  const changedTabs = useMemo(
    () => new Set(pending.map((entry) => draftPage(entry.tab).page)),
    [pending],
  );

  const switching = busy || going.switches > 0;
  const otherBusy = switching || going.others > 0;
  const combinedBusy = busy || saving;
  const combinedError = error ?? localError;

  function clearErrors() {
    onDismissError();
    setLocalError(null);
  }

  const settingsOpen = useRef(appSettingsOpen);
  settingsOpen.current = appSettingsOpen;
  const closeSettings = useRef(onCloseAppSettings);
  closeSettings.current = onCloseAppSettings;
  const openTab = useCallback((next: DeadlockTab) => {
    if (settingsOpen.current) closeSettings.current();
    setTab(next);
    // A panel is beside your own view.
    if (deadlockPanel(next)) setView((now) => (now.at === "eye" ? now : { at: "eye" }));
  }, []);
  const openInFiles = useCallback(
    (path: string) => {
      setOpenFile({ path });
      openTab("files");
    },
    [openTab],
  );
  const showHome = useCallback((at: HomeView["at"]) => {
    if (settingsOpen.current) closeSettings.current();
    setTab((now) => (at === "eye" && deadlockPanel(now) ? now : "home"));
    setView({ at });
  }, []);

  const undo = useSceneUndo(activeDetailId, (label, reason) =>
    toast.failSave(reason, `Could not undo ${label}`, "undo", false),
  );

  function guardExit(next: () => void | Promise<void>) {
    if (requestExit) requestExit(next);
    else void next();
  }

  async function guardExitBoolean(next: () => Promise<boolean>): Promise<boolean> {
    if (!requestExit || (drafts.getSnapshot().length === 0 && !drafts.isWriting())) return next();
    return new Promise((resolve) =>
      requestExit(
        async () => resolve(await next()),
        false,
        () => resolve(false),
      ),
    );
  }

  /** A read that started before a write would bring back the old values. */
  function dropRead() {
    stateSeqRef.current += 1;
    if (!refreshingRef.current) return;
    refreshingRef.current = false;
    refreshDueRef.current = true;
  }

  function count(kind: "other" | "switch", by: number) {
    setGoing(({ others, switches }) => ({
      others: others + (kind === "other" ? by : 0),
      switches: switches + (kind === "switch" ? by : 0),
    }));
  }

  /**
   * Runs `work` once every write before it is done and what it left is on screen, so
   * that it starts from the profile as it is by then. Only a switch may find another
   * profile than the one it was asked for. Every write names that profile, and the
   * backend refuses it for any other.
   */
  async function turn<T>(
    work: (profileId: string) => Promise<T>,
    kind: "other" | "switch" = "other",
    { profile = detailRef.current?.id ?? null, what }: Target = {},
  ): Promise<T> {
    const name = library?.profiles.find((entry) => entry.id === profile)?.name;
    const changed = what ?? (tab === "home" ? null : DEADLOCK_TAB_LABELS[tab]);
    try {
      return await queue.run(async () => {
        await committed();
        if (staleRef.current && kind !== "switch") {
          // Built on the values from before, this one would take the last write back.
          while (staleRef.current)
            if ((await refreshState()) === "failed") throw new Error("The profile can't be read.");
          await committed();
        }
        if (kind !== "switch" && (detailRef.current?.id ?? null) !== profile)
          throw new BridgeError("The active profile changed.", PROFILE_CHANGED);
        dropRead();
        return work(profile ?? "");
      });
    } catch (err) {
      if (kind === "switch" || parseInvokeError(err).code !== PROFILE_CHANGED) throw err;
      throw new BridgeError(
        `Your change${changed ? ` to ${changed}` : ""} was not saved in ${name ?? "its profile"}`,
        PROFILE_CHANGED,
      );
    }
  }

  /** Tells in one line that something was not saved. */
  function tellFailure(err: unknown, prefix: string, source: string, active = true) {
    const { code, message } = parseInvokeError(err);
    if (code === PROFILE_CHANGED) toast.failSave("", message, source, active);
    else toast.failSave(message || "Operation failed.", prefix, source, active);
  }

  /** A step of an install; the player may choose files between two of them. */
  async function step<T>(
    work: (profileId: string) => Promise<T>,
    profile?: string | null,
  ): Promise<T> {
    count("other", 1);
    try {
      return await turn(work, "other", { profile, what: DEADLOCK_TAB_LABELS.mods });
    } finally {
      count("other", -1);
    }
  }

  /** After a switch: without the new profile, the old one's pages would save into it. */
  async function readSwitched(active?: string | null) {
    let read = await refreshState();
    while (read === "replaced") read = await refreshState();
    if (read === "read") return;
    if (active !== undefined && active === detailRef.current?.id) return;
    setLibrary(null);
    setDetail(null);
  }

  /**
   * The one write path: writes wait for each other and tell in one place what
   * came of them. Resolves to null when it failed or there was nothing to do.
   */
  async function enqueue<T>(
    work: (profileId: string) => Promise<T | null>,
    copy: Copy,
    kind?: "other" | "switch",
  ): Promise<T | null> {
    if (outside.current) {
      toast.failSave(STILL_SAVING, copy.failure ?? "Could not save", copy.source, false);
      return null;
    }
    if (!copy.quiet) toast.startSave(copy.source);
    if (kind) count(kind, 1);
    try {
      const result = await turn(
        async (profileId) => {
          try {
            return await work(profileId);
          } catch (err) {
            // Part of it may be written, and mods from the game folder may have joined the profile.
            if (kind === "switch") await readSwitched();
            else await refreshState();
            throw err;
          }
        },
        kind,
        copy,
      );
      if (result === null) {
        if (!copy.quiet) toast.cancelSave(copy.source);
        return null;
      }
      const kept = keptMessage(result) ?? foundRef.current;
      foundRef.current = null;
      if (kept) {
        if (copy.quiet) toast.startSave(copy.source);
        toast.finishSave(kept, copy.source);
      } else if (copy.quiet) {
        toast.clearSource(copy.source);
        toast.noteQuietSave();
      } else toast.finishSave(copy.success, copy.source);
      return result;
    } catch (err) {
      tellFailure(err, copy.failure ?? "Could not save", copy.source, !copy.quiet);
      return null;
    } finally {
      if (kind) count(kind, -1);
    }
  }

  /** What is written comes back as the profile holds it; the rest is read once nothing waits. */
  function keep(next: DeadlockProfileDetail) {
    setDetail(next);
    refreshDueRef.current = true;
  }

  const saveFor = (tab: SettingsTab, failure?: string): SaveDetail => {
    const source = `${activeDetailId}:${tab}:save`;
    return async (action) => {
      let nothing = false;
      const saved = await enqueue(
        async () => {
          const next = await action();
          if (next) keep(next);
          else nothing = true;
          return next;
        },
        {
          source,
          profile: activeDetailId,
          what: draftPage(tab).label,
          quiet: true,
          failure: failure ?? `Could not save ${draftPage(tab).label}`,
        },
      );
      return saved !== null || nothing;
    };
  };

  const write: DeadlockPageHost["write"] = async (action, text) => {
    const saved = await enqueue(
      async () => {
        if ((await action()) === null) return null;
        await refreshState();
        return true;
      },
      { source: `${activeDetailId}:write`, profile: activeDetailId, ...text },
    );
    return saved !== null;
  };

  function runAction<T>(fn: (profileId: string) => Promise<T>, copy: Copy): Promise<T | null> {
    setLocalError(null);
    return enqueue(fn, copy, "other");
  }

  /** What can leave another profile active: its pages open once it is read. */
  async function switchTo(change: () => Promise<DeadlockLibrary>, copy: Copy): Promise<boolean> {
    setLocalError(null);
    const next = await enqueue(
      async () => {
        const changed = await change();
        // From the setup page, Home opens in one go once the profile is read.
        if (detailRef.current) setLibrary(changed);
        await readSwitched(changed.activeProfileId);
        return changed;
      },
      copy,
      "switch",
    );
    return next !== null;
  }

  /** An import that broke off can have left its new profile active. */
  async function handleSetupImportFailed() {
    count("switch", 1);
    try {
      await turn(() => readSwitched(), "switch");
    } finally {
      count("switch", -1);
    }
  }

  async function handleCaptureProfile(name: string): Promise<boolean> {
    return guardExitBoolean(() =>
      switchTo(() => api.captureDeadlockProfile(name), {
        source: "deadlock:profile-capture",
        failure: "Could not save the profile",
        success: "Profile saved",
      }),
    );
  }

  async function handleCreateProfile(name: string): Promise<boolean> {
    return guardExitBoolean(() =>
      switchTo(() => api.createDeadlockProfile(name, true), {
        source: "deadlock:profile-create",
        failure: "Could not create the profile",
        success: "Profile created",
      }),
    );
  }

  async function handleSwitchProfile(id: string): Promise<void> {
    guardExit(async () => {
      await switchTo(() => api.switchDeadlockProfile(id), {
        source: "deadlock:profile-switch",
        failure: "Could not switch profile",
        success: "Profile switched",
      });
    });
  }

  async function handleRenameProfile(id: string, name: string): Promise<boolean> {
    const next = await runAction(
      async () => {
        const renamed = await api.renameDeadlockProfile(id, name);
        setLibrary(renamed);
        await refreshState();
        return renamed;
      },
      {
        source: "deadlock:profile-rename",
        failure: "Could not rename the profile",
        success: "Profile renamed",
      },
    );
    return next !== null;
  }

  async function handleDeleteProfile(id: string): Promise<boolean> {
    const runDelete = () =>
      switchTo(() => api.deleteDeadlockProfile(id), {
        source: "deadlock:profile-delete",
        failure: "Could not delete the profile",
        success: "Profile deleted",
      });
    if (id === detail?.id) {
      return guardExitBoolean(runDelete);
    }
    return runDelete();
  }

  /** The profile as `change` left it, and what else that may have changed. */
  async function shownAfter(change: Promise<DeadlockProfileDetail>) {
    const next = await change;
    setDetail(next);
    await refreshState();
    return next;
  }

  /** Finishes a change that a crash or a power cut stopped halfway. */
  async function finishChange(from: DeadlockProfileDetail, failure?: string): Promise<boolean> {
    const to = from.gameinfo.unfinished;
    const copy: Copy = {
      source: "deadlock:finish",
      failure: failure ?? `Could not finish the change to ${to}`,
    };
    const finished = await enqueue(
      async () => {
        await api.finishDeadlockChange();
        await readSwitched();
        await committed();
        const now = detailRef.current;
        copy.success =
          now && now.id !== from.id
            ? `Finished the switch to ${now.name}`
            : `${now?.name ?? to} is in the game again`;
        return true;
      },
      copy,
      "switch",
    );
    return finished !== null;
  }
  finishRef.current = (from) => void finishChange(from);

  function handleRepairGameinfo(): Promise<boolean> {
    return repairGameinfo("Could not repair gameinfo.gi");
  }

  /** Before a launch an update by Steam is no failure, because Steam starts the game after it. */
  async function repairGameinfo(failure: string, launch = false): Promise<boolean> {
    const copy: Copy = {
      what: "gameinfo.gi",
      source: "deadlock:gameinfo-repair",
      failure,
      success: "Repaired gameinfo.gi",
    };
    const repaired = await runAction(async (profileId) => {
      const before = detailRef.current?.gameinfo;
      try {
        const next = await shownAfter(api.repairDeadlockGameinfo(profileId));
        const { modsOff, state, changes } = next.gameinfo;
        if (before?.modsOff && !modsOff) copy.success = "Your mods are back on";
        else if (before?.state !== "game" && state === "yours" && changes.length === 0)
          copy.success = "Your changes in gameinfo.gi are back";
        return next;
      } catch (err) {
        if (!launch || parseInvokeError(err).code !== DEADLOCK_UPDATING) throw err;
        copy.success = STEAM_UPDATES;
        await refreshState();
        return true;
      }
    }, copy);
    return repaired !== null;
  }

  /** What an update took out of gameinfo.gi is put back before Deadlock starts. */
  async function readyToLaunch(): Promise<boolean> {
    const now = detailRef.current;
    const fix = now && gameinfoFix(now.gameinfo);
    if (now && fix === "finish") {
      const failure = "Deadlock wasn't started: the last change isn't finished";
      return (await finishChange(now, failure)) && mountedRef.current;
    }
    if (fix === "wait") {
      toast.startSave("deadlock:gameinfo-repair");
      toast.finishSave(STEAM_UPDATES, "deadlock:gameinfo-repair");
    }
    if (fix !== "repair") return true;
    const repaired = await repairGameinfo(
      "Deadlock wasn't started: its gameinfo.gi can't be updated",
      true,
    );
    return repaired && mountedRef.current;
  }

  async function handleResetGameinfo() {
    await runAction((profileId) => shownAfter(api.resetDeadlockProfileGameinfoToStock(profileId)), {
      what: "gameinfo.gi",
      source: "deadlock:gameinfo-reset",
      success: "Using Deadlock's own gameinfo.gi",
    });
  }

  function waitForStagedPrompt(
    outcome: Extract<DeadlockModInstallOutcome, { kind: "chooseVpks" }>,
    profile: string | null,
  ): Promise<"installed" | "cancelled" | { failed: string }> {
    return new Promise((resolve) => {
      stagedResolverRef.current = resolve;
      stagedForRef.current = profile;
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
    downloads.phase("installing");
    setLocalError(null);
    if (!downloads.busy()) toast.startSave("deadlock:mod-install", "Installing selected mods…");
    try {
      const next = await step(async (profileId) => {
        const installed = await api.confirmDeadlockStagedMod(
          prompt.stagingId,
          selectedPaths,
          profileId,
        );
        setDetail(installed);
        return installed;
      }, stagedForRef.current);
      installKeptRef.current ??= keptMessage(next);
      stagedPromptRef.current = null;
      setStagedPrompt(null);
      stagedResolverRef.current?.("installed");
      stagedResolverRef.current = null;
    } catch (err) {
      const { code, message } = parseInvokeError(err);
      setLocalError(message);
      tellFailure(err, "Could not install", "deadlock:mod-install");
      void refreshState();
      if (["ImportReviewExpired", "InstallChanged", PROFILE_CHANGED].includes(code)) {
        // It can't go anywhere any more, so nothing of it stays on the disk.
        void api.cancelDeadlockStagedMod(prompt.stagingId).catch(() => {});
        stagedPromptRef.current = null;
        setStagedPrompt(null);
        stagedResolverRef.current?.({ failed: message });
        stagedResolverRef.current = null;
      }
    } finally {
      stagedInFlightRef.current = false;
      if (stagedPromptRef.current) {
        if (downloads.cancelled) void handleCancelStaged();
        else downloads.phase("choosing", handleCancelStaged);
      }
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
    const profile = detailRef.current?.id ?? null;
    try {
      const outcome = await step(async (profileId) => {
        const done = await api.importDeadlockModDialog(profileId);
        if (done?.kind === "installed") setDetail(done.detail);
        return done;
      }, profile);
      if (!outcome || !mountedRef.current) return;
      if (outcome.kind === "installed") {
        await refreshState();
        toast.finishSave(keptMessage(outcome.detail) ?? "Mod imported", "deadlock:mod-import");
        return;
      }
      const picked = await waitForStagedPrompt(outcome, profile);
      if (!mountedRef.current) return;
      if (picked === "installed") {
        await refreshState();
        toast.finishSave(installKeptRef.current ?? "Mod imported", "deadlock:mod-install");
      }
    } catch (err) {
      if (!mountedRef.current) return;
      const message = invokeErrorMessage(err);
      setLocalError(message);
      tellFailure(err, "Could not import", "deadlock:mod-import");
      void refreshState();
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
    const profile = detailRef.current?.id ?? null;
    let installedCount = 0;
    try {
      for (let index = 0; index < fileIds.length; index += 1) {
        if (!mountedRef.current || downloads.cancelled) break;
        const fileId = fileIds[index];
        downloads.file(fileId, index);
        const outcome = await step(async (profileId) => {
          if (downloads.cancelled) return { kind: "cancelled" } as const;
          downloads.phase("downloading", () => api.cancelDeadlockDownload(id, fileId, section));
          const done = await api.installDeadlockGameBananaMod(id, fileId, section, profileId);
          if (done.kind === "installed") setDetail(done.detail);
          return done;
        }, profile);
        if (!mountedRef.current || (downloads.cancelled && outcome.kind === "chooseVpks")) {
          if (outcome.kind === "chooseVpks") {
            await apiRef.current.cancelDeadlockStagedMod(outcome.stagingId).catch(() => {});
          }
          break;
        }
        if (outcome.kind === "cancelled") break;
        if (outcome.kind === "installed") {
          downloads.phase("installing");
          installKeptRef.current ??= keptMessage(outcome.detail);
          installedCount += 1;
          continue;
        }
        downloads.phase("choosing", handleCancelStaged);
        const picked = await waitForStagedPrompt(outcome, profile);
        if (!mountedRef.current) return true;
        if (picked === "installed") {
          installedCount += 1;
        } else if (typeof picked === "object") {
          if (installedCount > 0) await refreshState();
          return picked;
        }
      }
      if (!mountedRef.current) return true;
      downloads.phase("installing");
      if (installedCount > 0) {
        await refreshState();
        toast.finishSave(
          installKeptRef.current ??
            (installedCount > 1 ? `Installed ${installedCount} files` : "Mod installed"),
          "deadlock:mod-install",
        );
      }
      return installedCount > 0 ? true : "superseded";
    } catch (err) {
      if (!mountedRef.current) return { failed: invokeErrorMessage(err) };
      const message = invokeErrorMessage(err);
      setLocalError(message);
      tellFailure(err, "Could not install", "deadlock:mod-install");
      await refreshState();
      return { failed: message };
    }
  }

  async function handleSaveLaunchOptions(options: string, writeSteam: boolean): Promise<boolean> {
    setLocalError(null);
    if (writeSteam) toast.startSave("deadlock:launch-save");
    try {
      const res = await turn(
        async (profileId) => {
          const written = await api.setDeadlockLaunchOptions(options, writeSteam, profileId);
          setDetail((curr) => (curr ? { ...curr, launchOptions: written.launchOptions } : curr));
          await refreshState();
          return written;
        },
        "other",
        { what: DEADLOCK_TAB_LABELS.launch },
      );
      if (!writeSteam) {
        toast.clearSource("deadlock:launch-save");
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
      tellFailure(err, "Could not save", "deadlock:launch-save", writeSteam);
      void refreshState();
      return false;
    }
  }

  async function handleAdoptSteamLaunchOptions(): Promise<boolean> {
    const res = await runAction(
      async (profileId) => {
        const adopted = await api.adoptDeadlockSteamLaunchOptions(profileId);
        setDetail((curr) => (curr ? { ...curr, launchOptions: adopted.launchOptions } : curr));
        await refreshState();
        return adopted;
      },
      {
        what: DEADLOCK_TAB_LABELS.launch,
        source: "deadlock:launch-adopt",
        success: "Using Steam's options",
      },
    );
    return res !== null;
  }

  async function handleSaveCfgFile(path: string, text: string): Promise<boolean> {
    const files = await runAction(
      async (profileId) => {
        const cfgFiles = await api.saveDeadlockCfgFile(path, text, profileId);
        setDetail((curr) => (curr ? { ...curr, cfgFiles } : curr));
        // Some settings are kept in it.
        if (path === "gameinfo.gi") await refreshState();
        return cfgFiles;
      },
      { what: path, source: "deadlock:cfg-save", success: `Saved ${path}` },
    );
    return files !== null;
  }

  async function handleDeleteCfgFile(path: string): Promise<boolean> {
    const files = await runAction(
      async (profileId) => {
        const cfgFiles = await api.deleteDeadlockCfgFile(path, profileId);
        setDetail((curr) => (curr ? { ...curr, cfgFiles } : curr));
        return cfgFiles;
      },
      { what: path, source: "deadlock:cfg-delete", success: `Deleted ${path}` },
    );
    return files !== null;
  }

  function handleSetupImported(result: DeadlockSetupImportResult) {
    dropRead();
    setLibrary(result.library);
    if (result.library.activeProfileId === result.detail.id) {
      setDetail(result.detail);
      setFilesReset((times) => times + 1);
    } else {
      void refreshState();
    }
    const sections = result.appliedSections?.join(", ");
    const skipped = result.skippedMods?.length ?? 0;
    const summary = sections
      ? `Imported into ${result.detail.name}: ${sections}`
      : `Imported into ${result.detail.name}`;
    const imported = skipped > 0 ? `${summary} (${skipped} mod(s) skipped)` : summary;
    const kept = keptMessage(result.library);
    toast.finishSave(kept ? `${imported}. ${kept}` : imported, "deadlock:setup-import");
  }

  const { store: checks } = useChecks();
  const labels = (entries: typeof pending) =>
    [...new Set(entries.map((entry) => entry.label))].join(", ");
  const unsaved = pending.filter((entry) => entry.profile === activeDetailId);
  const failedLabels = labels(unsaved.filter((entry) => entry.save?.failed));
  // What only waits for its moment is saved by the launch itself.
  const needsReview = unsaved.some(({ save }) => !save || save.failed);
  const savingItself = unsaved.some(({ save }) => save?.saving);
  const launchBlock = downloading
    ? "Finish or cancel the downloads first."
    : launchWaits || (saving && !savingItself)
      ? "Saving…"
      : busy
        ? "Wait for the current operation to finish."
        : needsReview
          ? `${failedLabels || labels(unsaved)}: ${failedLabels ? "save failed" : "unsaved changes"}. Review changes before launching Deadlock.`
          : null;
  const review = needsReview && requestExit !== undefined;

  const settled = useSettled();
  const pickOptions = async (whose: "profile" | "steam") => {
    if (!detail) return null;
    const done =
      whose === "steam"
        ? await handleAdoptSteamLaunchOptions()
        : await handleSaveLaunchOptions(detail.launchOptions, true);
    if (!done) return null;
    return {
      said: whose === "steam" ? `${detail.name} has Steam's options` : "Steam has them now",
    };
  };
  const launch = detail && launchCheck(launchSync, detail.name, pickOptions, { game: "Deadlock" });
  useAddChecks(
    "1:deadlock",
    detail && {
      checks: gameinfoChecks(detail.gameinfo, detail, {
        onFinish: () => finishChange(detail),
        onRepair: () => handleRepairGameinfo(),
        onOpen: () => {
          checks.close();
          openInFiles("gameinfo.gi");
        },
        isSettled: (key) => settled.keys.includes(key),
        settle: settled.settle,
        unsettle: settled.unsettle,
      }),
    },
  );
  useAddChecks("3:deadlock-launch", launch ? { checks: [launch] } : null);

  const trimmedSetup = setupName.trim();
  const canCreateFirst =
    trimmedSetup.length > 0 && trimmedSetup.length <= 80 && !running && !combinedBusy;
  const inactive = (library?.profiles.length ?? 0) > 0;
  const found = library?.liveAddonCount ?? 0;

  return (
    <section
      data-testid="deadlock-workspace"
      className="flex min-h-0 w-full flex-1 flex-col overflow-hidden"
    >
      <ReadyHeader
        running={running}
        launching={launching}
        disabled={launchBlock !== null}
        blockedReason={launchBlock}
        blockedAction={review ? "Review changes" : undefined}
        onBlocked={review ? () => requestExit?.(() => {}) : undefined}
        launchLabel="Launch Deadlock"
        launchTestId="launch-deadlock"
        gameSwitcher={gameSwitcher}
        onLaunch={() => onLaunch(readyToLaunch)}
        onCancelLaunch={onCancelLaunch}
        menu={
          <DeadlockProfileMenu
            library={library}
            loadFailed={loadFailed}
            running={running}
            busy={combinedBusy || downloading}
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

      <DownloadBar downloads={downloads} />
      <SaveAlertSlot />
      <OperationError message={combinedError} onDismiss={clearErrors} />

      <div className="check-host">
        <AppStatusProvider value={{ error: null, setError: noError, busy: otherBusy, running }}>
          <ChecksPanel />
        </AppStatusProvider>
        {library && detail ? (
          <AppStatusProvider value={{ error: null, setError: noError, busy: otherBusy, running }}>
            <UndoContext.Provider value={undo}>
              {!appSettingsOpen && !OWN_UNDO.has(tab) ? <UndoButton /> : null}
              <GameFrame
                game={DEADLOCK}
                tab={tab}
                view={view}
                onView={(at) => showHome(at === "eye" ? "eye" : "hero")}
                onTab={openTab}
                onBack={onCloseAppSettings}
                onAppSettings={onOpenAppSettings}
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
                <div className="settings-profile" hidden={appSettingsOpen}>
                  <DeadlockSurface
                    downloads={downloads}
                    active={!appSettingsOpen}
                    api={api}
                    store={drafts}
                    install={install}
                    library={library}
                    detail={detail}
                    launchSync={launchSync}
                    running={running}
                    switching={switching}
                    busy={otherBusy}
                    tab={tab}
                    onTab={openTab}
                    view={view}
                    onView={showHome}
                    undo={undo}
                    saveFor={saveFor}
                    write={write}
                    modsTask={modsTask}
                    onModsTask={setModsTask}
                    filesReset={filesReset}
                    onDiscardFiles={() => setFilesReset((times) => times + 1)}
                    onInstall={handleInstallGameBananaMany}
                    onImport={handleImportMod}
                    onSaveLaunchOptions={handleSaveLaunchOptions}
                    onAdoptSteamLaunchOptions={handleAdoptSteamLaunchOptions}
                    onRefreshLaunchSync={refreshLaunchSync}
                    onSaveCfgFile={handleSaveCfgFile}
                    onDeleteCfgFile={handleDeleteCfgFile}
                    onRepairGameinfo={handleRepairGameinfo}
                    openFile={openFile}
                    onOpenFile={openInFiles}
                    onResetGameinfo={handleResetGameinfo}
                    onChangeInstall={() => guardExit(onChangeInstall)}
                    onBeforeSetupReplace={guardExit}
                    onSetupImported={handleSetupImported}
                    onSetupImportFailed={() => void handleSetupImportFailed()}
                  />
                </div>
                {appSettingsOpen ? appSettingsContent : null}
              </GameFrame>
              <DeadlockStagedVpkModal
                open={downloading || !appSettingsOpen}
                queued={<DownloadBar downloads={downloads} queuedOnly />}
                prompt={stagedPrompt}
                locked={combinedBusy}
                running={running}
                onConfirm={handleConfirmStaged}
                onCancel={handleCancelStaged}
              />
            </UndoContext.Provider>
          </AppStatusProvider>
        ) : appSettingsOpen && appSettingsContent ? (
          <div className="settings-scroll">
            <div className="settings-content">{appSettingsContent}</div>
          </div>
        ) : (
          <SetupPage
            actions={
              !library && loadFailed ? (
                <button
                  type="button"
                  data-testid="deadlock-load-retry"
                  onClick={() => {
                    clearErrors();
                    setLoadFailed(false);
                    void refreshState();
                  }}
                  className="btn btn-primary"
                >
                  Retry
                </button>
              ) : inactive ? (
                <button
                  type="button"
                  onClick={() => setProfileMenuRequest((request) => request + 1)}
                  disabled={combinedBusy}
                  className="btn btn-primary"
                >
                  Choose profile
                </button>
              ) : library ? (
                <button
                  type="button"
                  data-testid="deadlock-change-install"
                  onClick={onChangeInstall}
                  disabled={combinedBusy || running}
                  className="btn btn-ghost"
                >
                  Change Deadlock folder
                </button>
              ) : null
            }
          >
            {!library ? (
              <Page title="Profiles">
                <p className="mt-5 text-ink-muted" role="status">
                  {loadFailed ? "Could not load profiles." : <Loading>Loading profiles…</Loading>}
                </p>
              </Page>
            ) : inactive ? (
              <Page title="Choose a profile">
                <p className="mt-5 text-ink-muted">
                  {running
                    ? "Close Deadlock before switching to a saved profile."
                    : "Switching profiles replaces your installed Deadlock mods and cfg files."}
                </p>
              </Page>
            ) : (
              <Page title="Save your first profile">
                <p className="mt-5 text-ink-muted">
                  {found === 0
                    ? "No mods found in Deadlock's folder."
                    : `${found} ${found === 1 ? "mod" : "mods"} found in Deadlock's folder.`}
                </p>
                <div className="mt-5 flex max-w-xl flex-wrap items-center gap-2">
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
                    New empty profile
                  </button>
                </div>
              </Page>
            )}
          </SetupPage>
        )}
      </div>
    </section>
  );
}
