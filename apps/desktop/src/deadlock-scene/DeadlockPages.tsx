import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { DeadlockBindsPane } from "../components/deadlock/DeadlockBindsPane";
import { DeadlockFilesPane } from "../components/deadlock/DeadlockFilesPane";
import { DeadlockGameplayPage } from "../components/deadlock/DeadlockGameplayPage";
import { DeadlockLaunchPane } from "../components/deadlock/DeadlockLaunchPane";
import { DeadlockModsPane } from "../components/deadlock/DeadlockModsPane";
import { DeadlockSoundsPane } from "../components/deadlock/DeadlockSoundsPane";
import { SettingsDraftBoundary } from "../components/SettingsDraftBoundary";
import type { Api } from "../lib/api";
import type {
  DeadlockBindsConfig,
  DeadlockInstall,
  DeadlockLaunchSyncStatus,
  DeadlockLibrary,
  DeadlockProfileDetail,
  DeadlockSetupImportResult,
  GameBananaSection,
} from "../lib/bridge";
import { useAddChecks, useSettled } from "../lib/checks";
import { deadlockBindParts, deadlockBindsFromParts } from "../lib/deadlock-binds-ui";
import { gameplayChange } from "../lib/deadlock-gameplay-ui";
import { deadlockModChecks } from "../lib/deadlock-mod-checks";
import { perfChange, perfFromParts, perfParts } from "../lib/deadlock-perf-ui";
import { cloneHitsoundConfig } from "../lib/deadlock-sounds-ui";
import {
  type DeadlockModsTask,
  type DeadlockTab,
  deadlockPanel,
  draftPage,
} from "../lib/deadlock-ui";
import type { ModInstallResult } from "../lib/mods-ui";
import type { SettingsDraftStore } from "../lib/settings-drafts";
import { browserStorage, type SettingsTab } from "../lib/settings-ui";
import { nextStepId, type useSceneUndo } from "../scene/useSceneUndo";
import { DeadlockHome } from "./DeadlockHome";
import { type DeadlockDownloads, DownloadsContext } from "./downloads";
import { type HomeMemory, type HomeView, readHomeMemory, writeHomeMemory } from "./memory";
import type { DeadlockPageHost } from "./panel/host";
import { RemoveMod } from "./RemoveMod";
import { type SaveDetail, useConfigDraft } from "./useConfigDraft";
import { useDeadlockMods } from "./useDeadlockMods";
import { useDeadlockScene } from "./useDeadlockScene";

const CLOSE_DEADLOCK = "Close Deadlock to change this.";

export type DeadlockPagesProps = {
  api: Api;
  active: boolean;
  store: SettingsDraftStore;
  install: DeadlockInstall;
  library: DeadlockLibrary;
  detail: DeadlockProfileDetail;
  launchSync: DeadlockLaunchSyncStatus | null;
  running: boolean;
  /** Another profile, or something of the app itself, is on its way. */
  switching: boolean;
  /** Something other than a page's own save goes on, such as an install. */
  busy: boolean;
  tab: DeadlockTab;
  onTab: (tab: DeadlockTab) => void;
  view: HomeView;
  onView: (at: HomeView["at"]) => void;
  undo: ReturnType<typeof useSceneUndo>;
  /** The save queue, as one page's changes are named in it. */
  saveFor: (tab: SettingsTab, failure?: string) => SaveDetail;
  write: DeadlockPageHost["write"];
  modsTask: DeadlockModsTask;
  onModsTask: (task: DeadlockModsTask) => void;
  /** Raised when what is written in Files has to start afresh. */
  filesReset: number;
  onDiscardFiles: () => void;
  onInstall: (
    id: number,
    fileIds: number[],
    section: GameBananaSection,
  ) => Promise<ModInstallResult>;
  onImport: () => Promise<void>;
  onSaveLaunchOptions: (options: string, writeSteam: boolean) => Promise<boolean>;
  onAdoptSteamLaunchOptions: () => Promise<boolean>;
  onRefreshLaunchSync: () => Promise<void>;
  onSaveCfgFile: (path: string, text: string) => Promise<boolean>;
  onDeleteCfgFile: (path: string) => Promise<boolean>;
  onRepairGameinfo: () => Promise<unknown>;
  /** The file that Files was last asked to open. */
  openFile: { path: string } | null;
  onOpenFile: (path: string) => void;
  onResetGameinfo: () => Promise<void>;
  onChangeInstall: () => void;
  onBeforeSetupReplace: (next: () => void) => void;
  onSetupImported: (result: DeadlockSetupImportResult) => void;
  onSetupImportFailed: () => void;
};

/** Files are saved with a button, so leaving asks about them. */
function useFilesDraft({
  store,
  profile,
  dirty,
  reset,
  onOpen,
  onDiscard,
}: {
  store: SettingsDraftStore;
  profile: string;
  dirty: boolean;
  reset: number;
  onOpen: () => void;
  onDiscard: () => void;
}) {
  const owner = `deadlock:files:${useId()}:${reset}`;
  const latest = useRef({ onOpen, onDiscard });
  latest.current = { onOpen, onDiscard };
  useEffect(
    () =>
      store.register(owner, () => {
        store.removeOwner(owner);
        latest.current.onDiscard();
      }),
    [store, owner],
  );
  useEffect(() => {
    store.report(
      {
        id: "deadlock:files",
        owner,
        profile,
        tab: "files",
        game: "deadlock",
        label: "Files",
        onOpen: () => latest.current.onOpen(),
      },
      dirty,
    );
  }, [store, owner, profile, dirty]);
}

/** Everything Deadlock's frame shows for the profile, over one set of drafts. */
export function DeadlockPages(props: DeadlockPagesProps) {
  const { api, store, install, library, detail, launchSync, running, busy } = props;
  const { tab, onTab, view, onView, undo, saveFor } = props;
  const locked = running || props.switching;
  const profileId = detail.id;

  const hpBars = useConfigDraft({
    profileId,
    tab: "hud",
    seed: detail.hpBars,
    locked,
    save: saveFor("hud"),
    write: api.setDeadlockHpBarsConfig,
    name: () => "HP bars",
  });
  const crosshair = useConfigDraft({
    profileId,
    tab: "crosshair",
    seed: detail.crosshair,
    locked,
    save: saveFor("crosshair"),
    write: api.setDeadlockCrosshairConfig,
    name: () => "crosshair",
  });
  const gameplay = useConfigDraft({
    profileId,
    tab: "gameplay",
    seed: detail.gameplay,
    locked,
    save: saveFor("gameplay"),
    write: api.setDeadlockGameplayConfig,
    name: gameplayChange,
  });
  const performance = useConfigDraft({
    profileId,
    tab: "comfig",
    seed: detail.performance,
    split: perfParts,
    join: perfFromParts,
    locked,
    save: saveFor("comfig"),
    write: api.setDeadlockPerfConfig,
    name: perfChange,
  });
  const binds = useConfigDraft<DeadlockBindsConfig>({
    profileId,
    tab: "binds",
    seed: detail.binds,
    split: deadlockBindParts,
    join: deadlockBindsFromParts,
    locked,
    save: saveFor("binds"),
    write: api.setDeadlockBindsConfig,
    name: () => "bind",
  });
  const hitsounds = useMemo(() => cloneHitsoundConfig(detail.hitsounds), [detail.hitsounds]);
  const sounds = useConfigDraft({
    profileId,
    tab: "sounds",
    seed: hitsounds,
    locked,
    save: saveFor("sounds"),
    write: api.setDeadlockHitsoundsConfig,
    name: () => "sound",
  });

  const panel = deadlockPanel(tab);
  const onHome = props.active && (tab === "home" || panel !== null);
  const scene = useDeadlockScene(api, onHome || (props.active && tab === "mods"), detail);
  const mods = useDeadlockMods({
    api,
    detail,
    undo,
    save: saveFor("mods", "Could not change the mod"),
    onInstall: props.onInstall,
    onImport: props.onImport,
  });

  const settled = useSettled();
  useAddChecks(
    "2:deadlock-mods",
    deadlockModChecks(profileId, mods.list, detail.conflicts, {
      change: mods.change,
      isSettled: (key) => settled.keys.includes(key),
      settle: settled.settle,
      unsettle: settled.unsettle,
    }),
  );

  const [memory, setMemory] = useState<HomeMemory>(() => readHomeMemory(browserStorage()));
  useEffect(() => writeHomeMemory(browserStorage(), memory), [memory]);
  const onMemory = useCallback(
    (update: Partial<HomeMemory>) => setMemory((current) => ({ ...current, ...update })),
    [],
  );

  const [filesDirty, setFilesDirty] = useState(false);
  useFilesDraft({
    store,
    profile: profileId,
    dirty: filesDirty,
    reset: props.filesReset,
    onOpen: () => onTab("files"),
    onDiscard: () => {
      setFilesDirty(false);
      props.onDiscardFiles();
    },
  });

  const host: DeadlockPageHost = {
    api,
    detail,
    scene: scene.state,
    portraitOf: scene.portraitOf,
    write: props.write,
    undo: (step) => undo.add({ ...step, id: nextStepId() }),
    blocked: running ? CLOSE_DEADLOCK : null,
    hpBars,
    crosshair,
    gameplay,
    performance,
    mods,
    onNavigate: onTab,
  };
  const openInstalled = () => {
    props.onModsTask("installed");
    onTab("mods");
  };

  return (
    <>
      <div hidden={!onHome} className="h-full">
        <DeadlockHome
          host={host}
          active={onHome}
          running={running}
          error={scene.error}
          current={scene.current}
          onRetry={scene.retry}
          memory={memory}
          onMemory={onMemory}
          view={view}
          onView={onView}
          panel={panel}
        />
      </div>
      <div hidden={tab !== "binds"}>
        <DeadlockBindsPane detail={detail} draft={binds} active={tab === "binds"} busy={busy} />
      </div>
      <div hidden={tab !== "gameplay"}>
        <DeadlockGameplayPage host={host} />
      </div>
      <div hidden={tab !== "sounds"}>
        <DeadlockSoundsPane
          api={api}
          detail={detail}
          draft={sounds}
          active={tab === "sounds"}
          running={running}
          busy={busy}
          onInstallGameBanana={(id, fileId, section, name) =>
            mods.install({ id, section, name }, [fileId])
          }
          onInstallGameBananaMany={(id, fileIds, section, name) =>
            mods.install({ id, section, name }, fileIds)
          }
          onOpenInstalledMods={openInstalled}
        />
      </div>
      <div hidden={tab !== "mods"}>
        <DeadlockModsPane
          host={host}
          active={tab === "mods"}
          install={install}
          library={library}
          task={props.modsTask}
          onTaskChange={props.onModsTask}
          onHero={(hero) => {
            onMemory({ hero });
            onView("looks");
          }}
          onResetGameinfo={props.onResetGameinfo}
          onOpenGameinfo={() => props.onOpenFile("gameinfo.gi")}
          onChangeInstall={props.onChangeInstall}
          onBeforeSetupReplace={props.onBeforeSetupReplace}
          onSetupImported={props.onSetupImported}
          onSetupImportFailed={props.onSetupImportFailed}
        />
      </div>
      <div hidden={tab !== "files"}>
        <DeadlockFilesPane
          key={props.filesReset}
          detail={detail}
          active={tab === "files"}
          running={running}
          busy={busy}
          onSaveFile={props.onSaveCfgFile}
          onDeleteFile={props.onDeleteCfgFile}
          onDirtyChange={setFilesDirty}
          open={props.openFile}
          onRepairGameinfo={props.onRepairGameinfo}
          onResetGameinfo={props.onResetGameinfo}
        />
      </div>
      <div hidden={tab !== "launch"}>
        <DeadlockLaunchPane
          detail={detail}
          active={tab === "launch"}
          launchSync={launchSync}
          running={running}
          busy={busy}
          onSaveLaunchOptions={props.onSaveLaunchOptions}
          onAdoptSteamLaunchOptions={props.onAdoptSteamLaunchOptions}
          onRefreshLaunchSync={props.onRefreshLaunchSync}
        />
      </div>
      <RemoveMod mods={mods} blocked={host.blocked} />
    </>
  );
}

/** `DeadlockPages` in the one place that keeps, saves and drops its drafts. */
export function DeadlockSurface({
  active,
  downloads,
  ...props
}: DeadlockPagesProps & { downloads: DeadlockDownloads }) {
  const open = useRef(props.onTab);
  open.current = props.onTab;
  const describe = useCallback((from: SettingsTab) => {
    const { page, label } = draftPage(from);
    return { game: "deadlock" as const, label, onOpen: () => open.current(page) };
  }, []);
  return (
    <SettingsDraftBoundary
      store={props.store}
      profile={props.detail.id}
      tab="home"
      active={active}
      blocked={props.switching}
      describe={describe}
    >
      <DownloadsContext.Provider value={downloads}>
        <DeadlockPages {...props} active={active} />
      </DownloadsContext.Provider>
    </SettingsDraftBoundary>
  );
}
