import { useEffect, useMemo, useRef, useState } from "react";
import { CasualActions, CasualSetup } from "./components/CasualSetup";
import { GameBananaBrowser } from "./components/GameBananaBrowser";
import { ModContentAudit } from "./components/ModContentAudit";
import { ModImport } from "./components/ModImport";
import { ModList } from "./components/ModList";
import { Alert } from "./components/ui/Alert";
import { ApplyBar } from "./components/ui/ApplyBar";
import { Modal } from "./components/ui/Modal";
import { Loading } from "./components/ui/Spinner";
import { useAppStatus, useCanWrite } from "./hooks/useAppStatus";
import { useExplicitDraft } from "./hooks/useExplicitDraft";
import { useModManagement } from "./hooks/useModManagement";
import { draftRecordKey, useSeededDraft } from "./hooks/useSeededDraft";
import type { Api } from "./lib/api";
import type {
  GameBananaMod,
  GameBananaSection,
  ModRecord,
  ModsCatalog,
  PreloaderReport,
  PreloaderStatusPayload,
} from "./lib/bridge";
import { casualState } from "./lib/casual-ui";
import { fileCheckFindings, packAuditNotes, packsCasualState } from "./lib/mod-audit-ui";
import {
  installedModSelection,
  type ModInstallResult,
  type ModSelection,
  modsApplyEnabled,
  modsStatusLine,
  REPAIR_TIMEOUT_MS,
  type RepairState,
  repairActionDisabled,
  repairPollDelay,
  repairReadyForConfirmation,
  repairStateAfterBackendRead,
  selectionDirty,
  serializeModSelection,
  visibleModSelection,
} from "./lib/mods-ui";
import { useKeptPackPictures, useKeptWidePictures } from "./lib/pack-pictures";
import { Page, PageLine } from "./scene/panel/Page";

export type ModsPaneProps = {
  api: Api;
  /** Whether the retained Mods pane is the visible pane. */
  active: boolean;
  previewData?: boolean;
  /** Active profile; draft selection is remembered per profile. */
  profileId: string | null;
  payload: PreloaderStatusPayload | null;
  catalog: ModsCatalog | null;
  /** The active profile's own packs; absent on an older backend. */
  mods: ModRecord[];
  loading: boolean;
  report: PreloaderReport | null;
  onApply: (addons: string[], particleMods: string[], profileParticleMods: string[]) => void;
  /** Both parts at once: loading mods when TF2 starts, and gameinfo.txt. */
  onShowInCasual: (show: boolean) => void;
  /** Adds the launch option that Steam didn't take. */
  onRetryPreload: () => void;
  /** Puts gameinfo.txt back and leaves the rest. */
  onPutGameinfoBack: () => void;
  onRevert: () => void;
  /** Finish a crash-interrupted preloader transaction without changing selection. */
  onRecover: () => void;
  /** Start Steam's verify; the pane polls `onRefreshStatus` until it finishes. */
  onRepair: () => Promise<void>;
  /** User-confirmed completion; backend also requires a stable clean interval. */
  onCompleteRepair: (selection: ModSelection) => Promise<boolean>;
  /** Escape a cancelled verify only after Steam and TF2 are both closed. */
  onCancelRepair: () => Promise<boolean>;
  onRefreshStatus: () => Promise<void>;
  onOpenRepo: () => void;
  onImportArchive: () => void;
  onImportFolder: () => void;
  onRemoveMod: (id: string) => void;
  onSetModEnabled?: (id: string, enabled: boolean) => void;
  onCopyMod?: (id: string, targetProfileId: string) => Promise<boolean>;
  /** Resolves once the install and the profile reload behind it finished. */
  onInstallGameBananaMod: (
    id: number,
    fileId: number,
    section: GameBananaSection,
    name: string,
  ) => Promise<ModInstallResult>;
  /** Prepares a GameBanana hit or kill sound and opens it in Sounds. */
  onUseGameBananaSound?: (mod: GameBananaMod, fileId: number) => Promise<true | { failed: string }>;
  /** Installs a GameBanana HUD listing as the profile's HUD. */
  onInstallGameBananaHud?: (mod: GameBananaMod, fileId: number) => Promise<ModInstallResult>;
  /** The profile's HUD: its folder id and the name to show for it. */
  installedHud?: { id: string; name: string } | null;
  /** A refused mod payload that must use the HUD replacement review. */
  hudImportRequired?: string | null;
  onReviewHudImport?: () => void;
  onDismissHudImport?: () => void;
  /** A pack another pane asked to show; a new `key` opens Custom packs on it. */
  packFocus?: { pack: string; key: number } | null;
  /** Navigate from Viewmodels directly to the shared Casual preload control. */
  casualOpenRequest?: number;
};

type ModsTask = "browse" | "installed" | "casual";

export function ModsPane({
  api,
  active,
  previewData = false,
  profileId,
  payload,
  catalog,
  mods,
  loading,
  report,
  onApply,
  onShowInCasual,
  onRetryPreload,
  onPutGameinfoBack,
  onRevert,
  onRecover,
  onRepair,
  onCompleteRepair,
  onCancelRepair,
  onRefreshStatus,
  onOpenRepo,
  onImportArchive,
  onImportFolder,
  onRemoveMod,
  onSetModEnabled,
  onCopyMod,
  onInstallGameBananaMod,
  onUseGameBananaSound,
  onInstallGameBananaHud,
  installedHud,
  hudImportRequired,
  onReviewHudImport,
  onDismissHudImport,
  packFocus = null,
  casualOpenRequest,
}: ModsPaneProps) {
  const { running, busy } = useAppStatus();
  const canWrite = useCanWrite();
  const status = payload?.status ?? null;
  // A profile reload and its preloader status arrive independently. Never
  // offer an old status row after the active profile's own mod list changes.
  const particleSources = useMemo(
    () =>
      (payload?.profileParticleSources ?? []).filter((source) =>
        mods.some((mod) => mod.id === source.modId),
      ),
    [mods, payload],
  );
  const [task, setTask] = useState<ModsTask>("browse");
  useKeptPackPictures(api, mods);
  useKeptWidePictures(
    api,
    useMemo(
      () => mods.filter((mod) => particleSources.some((source) => source.modId === mod.id)),
      [mods, particleSources],
    ),
    active && task === "casual",
  );
  const installed = useMemo<ModSelection>(
    () => visibleModSelection(installedModSelection(payload), particleSources),
    [payload, particleSources],
  );
  const [draft, setSelection] = useSeededDraft(
    installed,
    serializeModSelection,
    draftRecordKey(profileId, "mods"),
  );
  // Removing a pack takes its rows with it; a pick left behind would keep Apply
  // lit over something nothing on screen can switch off.
  const selection = visibleModSelection(draft, particleSources);
  const management = useModManagement(
    api,
    active && task === "installed",
    profileId,
    JSON.stringify(mods.map((mod) => [mod.id, mod.installedAt, mod.inactivePack])),
  );
  useEffect(() => {
    if (casualOpenRequest) setTask("casual");
  }, [casualOpenRequest]);
  // The highlight lasts until the player picks another task themselves.
  const [focusedPack, setFocusedPack] = useState<{ pack: string; key: number } | null>(null);
  const packFocusKey = packFocus?.key ?? 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new request, not a re-render with the same one, opens Custom packs.
  useEffect(() => {
    if (!packFocus) return;
    setFocusedPack(packFocus);
    setTask("installed");
  }, [packFocusKey]);
  const [confirmRestore, setConfirmRestore] = useState(false);
  // Steam's verify runs outside the app; while it does, poll the status and,
  // once every stale file reads as stock again, put the selection back.
  const [repair, setRepair] = useState<RepairState>("idle");
  const repairStarted = useRef(0);
  const repairStartPending = useRef(false);
  const repairSelection = useRef<ModSelection>(installed);
  const locked =
    !canWrite ||
    payload?.repairInProgress === true ||
    payload?.recoveryRequired === true ||
    repair === "waiting";
  const canApply = modsApplyEnabled(payload, selection);
  const dirty = selectionDirty(payload, selection);
  useExplicitDraft(dirty);
  const showApply = dirty || status?.stale === true;
  const untracked = status?.untrackedModified ?? [];
  const hasRepair = untracked.length > 0 || payload?.repairInProgress || repair === "waiting";
  const selectionLocked =
    !payload || busy || payload.repairInProgress === true || payload.recoveryRequired === true;
  const shown = casualState(payload);
  const reset = shown === "half" && status?.gameinfoBypassWanted === true;
  const needsSteamLaunch = payload?.profilePreload && !payload.preloadLaunchInSteam;
  useEffect(() => {
    if (!active || task !== "casual") setConfirmRestore(false);
  }, [active, task]);

  // The backend owns verification state so navigation/remounts cannot unlock
  // the app while Steam is still mutating game files.
  useEffect(() => {
    if (payload?.repairInProgress && repair === "idle") {
      repairStarted.current = Date.now();
      repairSelection.current = installed;
      setRepair("waiting");
    }
  }, [installed, payload?.repairInProgress, repair]);

  useEffect(() => {
    if (!payload) {
      return;
    }
    const reconciled = repairStateAfterBackendRead(
      repair,
      payload.repairInProgress === true,
      repairStartPending.current,
    );
    if (reconciled !== repair) {
      setRepair(reconciled);
    }
  }, [payload, repair]);

  useEffect(() => {
    const delay = repairPollDelay(repair);
    if (delay === null) {
      return;
    }
    if (repairReadyForConfirmation(payload)) {
      // A clean scan is only readiness for explicit confirmation. Steam can
      // restore the affected VPK before its external verify job has ended.
      return;
    }
    let timer = 0;
    let live = true;
    // A read that fails changes nothing here, so the next one is scheduled
    // without waiting for a new status.
    const schedule = () => {
      if (!live) return;
      if (repair === "waiting" && Date.now() - repairStarted.current > REPAIR_TIMEOUT_MS) {
        setRepair("timeout");
        return;
      }
      timer = window.setTimeout(() => {
        void onRefreshStatus()
          .catch(() => {})
          .finally(schedule);
      }, delay);
    };
    schedule();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [repair, payload, onRefreshStatus]);

  async function startRepair() {
    repairStartPending.current = true;
    repairStarted.current = Date.now();
    repairSelection.current = selection;
    setRepair("waiting");
    try {
      await onRepair();
    } catch {
      setRepair("idle");
    } finally {
      repairStartPending.current = false;
    }
  }

  async function finishRepair() {
    setRepair("confirming");
    try {
      const want = visibleModSelection(repairSelection.current, particleSources);
      if (!(await onCompleteRepair(want))) {
        setRepair("waiting");
        return;
      }
      setRepair("done");
    } catch {
      // A lost response may follow a successful backend clear. The refreshed
      // payload reconciles this to waiting again only if the marker remains.
      setRepair("idle");
    }
  }

  async function cancelRepair() {
    try {
      if (await onCancelRepair()) {
        setRepair("idle");
      }
    } catch {
      // SettingsHost presents the structured reason (usually SteamRunning).
      setRepair("idle");
    }
  }
  // Until something is changed, the page itself says what comes with it.
  const touched = (status?.patchedFiles.length ?? 0) > 0 || status?.gameinfoBypassed === true;
  const repairReady = payload?.repairInProgress === true && untracked.length === 0;
  const anythingInstalled =
    (status?.patchedFiles.length ?? 0) > 0 ||
    (status?.addons.length ?? 0) > 0 ||
    status?.customVpkPresent === true ||
    status?.gameinfoBypassed === true;

  const sharesFiles = fileCheckFindings(payload?.contentAudit) > 0;
  const fileCheck = <ModContentAudit payload={payload} />;

  return (
    <Page
      title="Mods"
      testId="settings-mods"
      inline
      actions={
        task === "casual" ? (
          <CasualActions
            active={active}
            payload={payload}
            locked={locked}
            canRestore={anythingInstalled}
            onShow={onShowInCasual}
            onRestore={() => setConfirmRestore(true)}
            onOpenRepo={onOpenRepo}
          />
        ) : (
          <ModImport
            active={active}
            locked={locked}
            onImportArchive={onImportArchive}
            onImportFolder={onImportFolder}
          />
        )
      }
      tabs={[
        { id: "browse", label: "Browse" },
        { id: "installed", label: `Custom packs (${mods.length})` },
        { id: "casual", label: dirty ? "Casual setup (draft)" : "Casual setup" },
      ]}
      tab={task}
      onTab={(next) => {
        setFocusedPack(null);
        setTask(next as ModsTask);
      }}
    >
      {reset && task !== "casual" ? (
        <PageLine
          problem
          actions={
            <button type="button" className="panel-link" onClick={() => setTask("casual")}>
              Open Casual setup
            </button>
          }
        >
          A TF2 update turned off part of Show mods in Casual.
        </PageLine>
      ) : null}
      {task !== "casual" && hasRepair ? (
        <PageLine
          problem
          actions={
            <button
              type="button"
              data-testid="mods-repair-notice"
              className="panel-link"
              onClick={() => setTask("casual")}
            >
              Review
            </button>
          }
        >
          {payload?.repairInProgress
            ? "Steam is checking TF2's files."
            : `${untracked.length} Casual ${untracked.length === 1 ? "file needs" : "files need"} a repair.`}
        </PageLine>
      ) : null}

      {hudImportRequired ? (
        <Alert tone="warn" testId="mods-hud-import-required" className="mt-4">
          <span className="block font-medium">This pack needs HUD review</span>
          <span className="mt-1 block">{hudImportRequired}</span>
          <span className="t-meta mt-1 block">Import it again from HUD.</span>
          <span className="mt-3 flex flex-wrap gap-2">
            {onReviewHudImport ? (
              <button type="button" className="btn btn-ghost" onClick={onReviewHudImport}>
                Review in HUD
              </button>
            ) : null}
            {onDismissHudImport ? (
              <button type="button" className="btn btn-quiet" onClick={onDismissHudImport}>
                Dismiss
              </button>
            ) : null}
          </span>
        </Alert>
      ) : null}

      {task !== "casual" && dirty ? (
        <p className="panel-note">
          Your Casual selection has unapplied changes.{" "}
          <button type="button" className="panel-link" onClick={() => setTask("casual")}>
            Review selection
          </button>
        </p>
      ) : null}

      {payload?.recoveryRequired ? (
        <PageLine
          problem
          testId="mods-recovery-required"
          actions={
            <button
              type="button"
              className="panel-link"
              disabled={!canWrite || payload.repairInProgress === true}
              onClick={onRecover}
            >
              Finish it
            </button>
          }
        >
          A Casual setup change was interrupted. Finish it before you change anything else.
        </PageLine>
      ) : null}

      {/* On Casual setup itself, the bar with Apply says this. */}
      {status?.stale && task !== "casual" ? (
        <PageLine
          problem
          testId="mods-stale"
          actions={
            <button type="button" className="panel-link" onClick={() => setTask("casual")}>
              Open Casual setup
            </button>
          }
        >
          TF2 updated and removed your Casual setup. Apply again to put it back.
        </PageLine>
      ) : null}
      {task === "casual" && hasRepair ? (
        <PageLine
          problem
          testId="mods-repair"
          actions={
            <>
              {repairReady ? (
                <button
                  type="button"
                  data-testid="mods-repair-complete"
                  className="panel-link"
                  disabled={running || repair === "confirming"}
                  onClick={() => void finishRepair()}
                >
                  {repair === "confirming" ? (
                    <Loading>Checking…</Loading>
                  ) : (
                    "Steam says it’s finished"
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="mods-repair-button"
                  className="panel-link"
                  disabled={repairActionDisabled(
                    running,
                    busy,
                    payload?.repairInProgress === true,
                    repair,
                  )}
                  onClick={() => void startRepair()}
                >
                  {payload?.repairInProgress || repair === "waiting" ? (
                    <Loading>Repairing…</Loading>
                  ) : (
                    "Repair"
                  )}
                </button>
              )}
              {payload?.repairInProgress ? (
                <button
                  type="button"
                  data-testid="mods-repair-cancel"
                  className="panel-link"
                  disabled={running || repair === "confirming"}
                  onClick={() => void cancelRepair()}
                >
                  Cancel repair
                </button>
              ) : null}
            </>
          }
        >
          {repair === "confirming"
            ? "Checking that Steam has finished."
            : repairReady
              ? "Wait until Steam says it has finished checking TF2's files, then confirm here."
              : repair === "waiting"
                ? "Steam is checking TF2's files. Keep TF2 closed."
                : repair === "timeout"
                  ? "Steam hasn't finished. Keep waiting, or close Steam and cancel the repair if you stopped it."
                  : `Something else changed ${untracked.length} of TF2's particle files. Steam can put ${untracked.length === 1 ? "it" : "them"} back, then your choices are applied again.`}
        </PageLine>
      ) : null}
      {status && !status.gameinfoFound ? (
        <PageLine problem testId="mods-no-gameinfo">
          gameinfo.txt not found — check the TF2 folder.
        </PageLine>
      ) : null}
      {task === "casual" && shown === "half" ? (
        <PageLine
          problem
          testId="mods-half-on"
          actions={
            <button
              type="button"
              className="panel-link"
              disabled={locked || !status?.gameinfoFound}
              onClick={() => onShowInCasual(true)}
            >
              {reset ? "Turn it back on" : "Turn it on"}
            </button>
          }
        >
          {reset
            ? "A TF2 update turned off the part that keeps your mods' textures on in a match."
            : "The part that keeps your mods' textures on in a match is off."}
        </PageLine>
      ) : null}
      {task === "casual" && needsSteamLaunch ? (
        <PageLine
          problem
          testId="mods-launch-warning"
          actions={
            <button type="button" className="panel-link" disabled={locked} onClick={onRetryPreload}>
              Try again
            </button>
          }
        >
          Steam doesn't have the launch option for this yet. Close Steam, then try again.
        </PageLine>
      ) : null}

      <div hidden={task !== "browse"}>
        <GameBananaBrowser
          api={api}
          active={active && task === "browse"}
          installed={mods}
          locked={locked}
          running={running}
          previewData={previewData}
          onInstall={onInstallGameBananaMod}
          onUseInSounds={onUseGameBananaSound}
          onInstallHud={onInstallGameBananaHud}
          installedHud={installedHud}
          onOpenHud={onReviewHudImport}
          onManageInstalled={() => setTask("installed")}
        />
      </div>

      <div hidden={task !== "installed"}>
        <div className="packs">
          <div className="packs-main">
            <ModList
              key={profileId}
              focus={focusedPack}
              active={active && task === "installed"}
              mods={mods}
              locked={locked}
              running={running}
              onRemove={onRemoveMod}
              onSetEnabled={onSetModEnabled}
              onCopy={onCopyMod}
              profiles={management.profiles}
              updates={management.updates}
              checking={management.loading}
              managementError={management.error}
              onCheckUpdates={management.refresh}
              selectedParticleMods={installed.profileParticleMods}
              casualNotes={packAuditNotes(mods, payload)}
              casualState={packsCasualState(mods, payload)}
              fileCheck={sharesFiles ? null : fileCheck}
              onManageParticles={() => setTask("casual")}
              onBrowse={() => setTask("browse")}
            />
          </div>
          {sharesFiles ? <div className="packs-check">{fileCheck}</div> : null}
        </div>
      </div>

      <div hidden={task !== "casual"}>
        <CasualSetup
          payload={payload}
          catalog={catalog}
          loading={loading}
          report={report}
          records={mods}
          sources={particleSources}
          installed={installed}
          selection={selection}
          locked={selectionLocked}
          busy={busy}
          onSelect={setSelection}
          onPutBack={
            shown === "off" && status?.gameinfoBypassed && !locked ? onPutGameinfoBack : null
          }
        />
        {showApply ? (
          <ApplyBar
            testId="mods-apply"
            status={
              <span data-testid="mods-apply-status">
                {modsStatusLine(payload, selection, payload?.profilePreload === false && touched)}
              </span>
            }
            actionLabel="Apply changes"
            lockedLabel="Close TF2 to apply"
            running={running}
            locked={locked || !canApply}
            dirty
            extra={
              dirty ? (
                <button
                  type="button"
                  data-testid="mods-discard"
                  className="panel-link"
                  disabled={busy}
                  onClick={() => setSelection(installed)}
                >
                  Discard changes
                </button>
              ) : null
            }
            onApply={() =>
              onApply(selection.addons, selection.particleMods, selection.profileParticleMods)
            }
          />
        ) : null}
      </div>
      <Modal
        open={confirmRestore && active && task === "casual"}
        role="alertdialog"
        testId="mods-restore-confirm"
        title="Restore TF2's own files?"
        description="This puts back TF2's particle files and gameinfo.txt and removes the add-ons. Your mods stay."
        className="fixed top-24 left-1/2 z-50 w-[min(460px,calc(100vw-2.5rem))] -translate-x-1/2"
        onClose={() => setConfirmRestore(false)}
      >
        <div className="mt-5 flex justify-end gap-2 border-t border-edge pt-4">
          <button type="button" className="btn btn-ghost" onClick={() => setConfirmRestore(false)}>
            Cancel
          </button>
          <button
            type="button"
            data-testid="mods-restore-confirm-yes"
            className="btn btn-primary"
            disabled={locked || !anythingInstalled}
            onClick={() => {
              if (locked || !anythingInstalled) return;
              setConfirmRestore(false);
              onRevert();
            }}
          >
            Restore
          </button>
        </div>
      </Modal>
    </Page>
  );
}
