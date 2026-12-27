import { useEffect, useMemo, useRef, useState } from "react";
import { GameBananaBrowser } from "./components/GameBananaBrowser";
import { ModContentAudit } from "./components/ModContentAudit";
import { ModImport } from "./components/ModImport";
import { ModList } from "./components/ModList";
import { Alert } from "./components/ui/Alert";
import { ApplyBar } from "./components/ui/ApplyBar";
import { BeforeAfterPreview } from "./components/ui/BeforeAfterPreview";
import { Modal } from "./components/ui/Modal";
import { Loading } from "./components/ui/Spinner";
import { Switch } from "./components/ui/Switch";
import { useAppStatus, useCanWrite } from "./hooks/useAppStatus";
import { useExplicitDraft } from "./hooks/useExplicitDraft";
import { useModManagement } from "./hooks/useModManagement";
import { draftRecordKey, useSeededDraft } from "./hooks/useSeededDraft";
import type { Api } from "./lib/api";
import type {
  CatalogAddon,
  GameBananaMod,
  GameBananaSection,
  ModRecord,
  ModsCatalog,
  ParticleSource,
  PreloaderReport,
  PreloaderStatusPayload,
} from "./lib/bridge";
import { fileCheckFindings, packAuditNotes, packsCasualState } from "./lib/mod-audit-ui";
import {
  ADDON_BENEFITS,
  canPreferParticleProvider,
  DIRECT_BURNING_OVERLAY_ID,
  DIRECT_DEVELOPER_TEXTURES_ID,
  DIRECT_FLAT_TEXTURES_ID,
  DIRECT_SENTRY_OVERLAY_ID,
  formatModBytes,
  installedModSelection,
  type ModInstallResult,
  type ModSelection,
  modDomId,
  modsApplyEnabled,
  modsStatusLine,
  particleConflicts,
  particleSkipAdvice,
  preferParticleProvider,
  REPAIR_TIMEOUT_MS,
  type RepairState,
  repairActionDisabled,
  repairPollDelay,
  repairReadyForConfirmation,
  repairStateAfterBackendRead,
  selectionDirty,
  serializeModSelection,
  summarizeReport,
  toggleName,
  visibleModSelection,
} from "./lib/mods-ui";
import { useKeptPackPictures } from "./lib/pack-pictures";
import { CASUAL_ADDON_PREVIEWS } from "./lib/tf2-previews";
import { Page, PageColumn, PageColumns } from "./scene/panel/Page";
import { PanelGroup, PanelItem, PanelRows, PanelSwitch } from "./scene/panel/Panel";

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
  onToggleBypass: (enabled: boolean) => void;
  onTogglePreload: (enabled: boolean) => void;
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
  onToggleBypass,
  onTogglePreload,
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
  useKeptPackPictures(api, mods);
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
  const { addons, particleMods, profileParticleMods } = selection;
  const directIds = [
    DIRECT_FLAT_TEXTURES_ID,
    DIRECT_DEVELOPER_TEXTURES_ID,
    DIRECT_BURNING_OVERLAY_ID,
    DIRECT_SENTRY_OVERLAY_ID,
  ];
  const directAddons = catalog?.addons.filter((addon) => directIds.includes(addon.id)) ?? [];
  const savedLibraryAddons = installed.addons
    .filter((id) => !directIds.includes(id))
    .map(
      (id) =>
        catalog?.addons.find((addon) => addon.id === id) ?? {
          id,
          name: id,
          kind: "",
          description: "",
          fileCount: 0,
          bytes: 0,
          hasSound: false,
        },
    );
  const savedLibraryParticles = installed.particleMods.map(
    (name) =>
      catalog?.particleMods.find((mod) => mod.name === name) ?? {
        name,
        pcfFiles: [],
        fileCount: 0,
        bytes: 0,
      },
  );
  // Same queue order as the native planner, so the named winner is the one Apply writes.
  const particleOverlaps = particleConflicts(
    selection,
    [...savedLibraryParticles, ...(catalog?.particleMods ?? [])],
    particleSources,
  );
  const [task, setTask] = useState<ModsTask>("browse");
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
  const [openAddonPreview, setOpenAddonPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!active || task !== "casual") setOpenAddonPreview(null);
  }, [active, task]);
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
  const selected = [
    ...addons.map((id) => ({
      id: `addon-${id}`,
      name: catalog?.addons.find((addon) => addon.id === id)?.name ?? id,
      kind: "Add-on",
    })),
    ...particleMods.map((name) => ({
      id: `particle-${name}`,
      name: name.replace(/_/g, " "),
      kind: "Particles",
    })),
    ...profileParticleMods.map((id) => ({
      id: `profile-${id}`,
      name: particleSources.find((source) => source.modId === id)?.name ?? id,
      kind: "Particles",
    })),
  ];
  const skipped = report?.skipped ?? status?.skipped ?? [];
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
  const anythingInstalled =
    (status?.patchedFiles.length ?? 0) > 0 ||
    (status?.addons.length ?? 0) > 0 ||
    status?.customVpkPresent === true ||
    status?.gameinfoBypassed === true;

  const sharesFiles = fileCheckFindings(payload?.contentAudit) > 0;
  const fileCheck = <ModContentAudit payload={payload} mods={mods} />;

  return (
    <Page
      title="Mods"
      testId="settings-mods"
      actions={
        <ModImport
          active={active}
          locked={locked}
          onImportArchive={onImportArchive}
          onImportFolder={onImportFolder}
        />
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
      {status?.gameinfoBypassWanted && !status.gameinfoBypassed && task !== "casual" ? (
        <Alert tone="warn" className="mt-4">
          <span className="flex flex-wrap items-center justify-between gap-3">
            <span>Material bypass is off, probably after a TF2 update.</span>
            <button type="button" className="btn btn-ghost" onClick={() => setTask("casual")}>
              Open Casual setup
            </button>
          </span>
        </Alert>
      ) : null}
      {task !== "casual" && hasRepair ? (
        <p className="panel-note text-warn">
          {payload?.repairInProgress
            ? "Steam is checking TF2's files."
            : `${untracked.length} Casual ${untracked.length === 1 ? "file needs" : "files need"} a repair.`}{" "}
          <button
            type="button"
            data-testid="mods-repair-notice"
            className="panel-link"
            onClick={() => setTask("casual")}
          >
            Review
          </button>
        </p>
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
        <Alert tone="warn" testId="mods-recovery-required" className="mt-4">
          <span className="flex flex-wrap items-center justify-between gap-3">
            <span>
              A Casual setup change was interrupted. Finish it before you change anything else.
            </span>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={!canWrite || payload.repairInProgress === true}
              onClick={onRecover}
            >
              Finish it
            </button>
          </span>
        </Alert>
      ) : null}

      {status?.stale ? (
        <Alert tone="warn" testId="mods-stale" className="mt-4">
          <span className="flex flex-wrap items-center justify-between gap-3">
            <span>TF2 updated and removed your Casual setup. Apply again to put it back.</span>
            <button type="button" className="btn btn-ghost" onClick={() => setTask("casual")}>
              Open Casual setup
            </button>
          </span>
        </Alert>
      ) : null}
      {task === "casual" && hasRepair ? (
        <div data-testid="mods-repair" className="max-w-[62ch]">
          <PanelGroup
            title={
              repair === "confirming"
                ? "Checking that Steam has finished"
                : payload?.repairInProgress && untracked.length === 0
                  ? "Finish the repair"
                  : repair === "waiting"
                    ? "Waiting for Steam"
                    : `${untracked.length} particle ${untracked.length === 1 ? "file needs" : "files need"} a repair`
            }
          >
            <p className="panel-note">
              {repair === "confirming"
                ? "This takes a moment."
                : payload?.repairInProgress && untracked.length === 0
                  ? "Wait until Steam says it has finished, then confirm here."
                  : repair === "waiting"
                    ? "Keep TF2 closed. Confirm here once Steam says it has finished."
                    : repair === "timeout"
                      ? "Steam hasn't finished. Keep waiting, or close Steam and cancel the repair if you stopped it."
                      : "Changed by something else, and execs has no copy of TF2's own version. Steam checks TF2's files, then your choices are applied again."}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
              {payload?.repairInProgress && untracked.length === 0 ? (
                <button
                  type="button"
                  data-testid="mods-repair-complete"
                  className="btn btn-primary"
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
                  className="btn btn-primary"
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
            </div>
          </PanelGroup>
        </div>
      ) : null}
      {status && !status.gameinfoFound ? (
        <Alert tone="error" testId="mods-no-gameinfo" className="mt-4">
          gameinfo.txt not found — check the TF2 folder.
        </Alert>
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
        {status?.gameinfoBypassWanted && !status.gameinfoBypassed ? (
          <Alert tone="warn" testId="mods-bypass-reset" className="mt-4">
            <span className="flex flex-wrap items-center justify-between gap-3">
              <span className="min-w-56 flex-1">
                Material bypass is off, probably after a TF2 update.
              </span>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={locked || !status.gameinfoFound}
                onClick={() => onToggleBypass(true)}
              >
                Turn it back on
              </button>
            </span>
          </Alert>
        ) : null}
        {needsSteamLaunch ? (
          <Alert tone="warn" testId="mods-launch-warning" className="mt-4">
            <span className="flex flex-wrap items-center justify-between gap-3">
              <span className="min-w-56 flex-1">
                Steam doesn't have the launch option for Preload yet. Close Steam, then try again.
              </span>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={locked}
                onClick={() => onTogglePreload(true)}
              >
                Try again
              </button>
            </span>
          </Alert>
        ) : null}
        <p className="panel-note mt-4!">
          Casual setup changes TF2's own particle files and gameinfo.txt. execs keeps the originals.
        </p>
        <PageColumns>
          <PageColumn>
            <PanelGroup title="On Casual servers">
              <PanelSwitch
                label="Preload on launch"
                note="Your models and textures load. TF2 opens a map for a moment when it starts."
                on={payload?.profilePreload ?? false}
                disabled={locked || !payload}
                onChange={onTogglePreload}
              />
              <PanelSwitch
                label="Material bypass"
                note="Your packs' materials stay on during a match."
                on={status?.gameinfoBypassed ?? false}
                disabled={locked || !status?.gameinfoFound}
                onChange={onToggleBypass}
              />
            </PanelGroup>
            <PanelGroup
              title={!payload ? "Not read yet" : dirty ? "After you apply" : "In TF2 now"}
            >
              {selected.length > 0 ? (
                <PanelRows>
                  {selected.map(({ id, name, kind }) => (
                    <PanelItem key={id} name={name} note={kind} />
                  ))}
                </PanelRows>
              ) : (
                <p className="panel-note">
                  {payload ? "No add-ons or particles." : "Reading this profile's choices…"}
                </p>
              )}
              {status && status.patchedFiles.length > 0 ? (
                <p className="panel-note tnum" title={status.patchedFiles.join("\n")}>
                  {status.patchedFiles.length} of TF2's particle files{" "}
                  {status.patchedFiles.length === 1 ? "is" : "are"} changed.
                </p>
              ) : null}
              <button
                type="button"
                data-testid="mods-revert"
                className="panel-link mt-2"
                disabled={locked || !anythingInstalled}
                onClick={() => setConfirmRestore(true)}
              >
                Restore TF2's own files…
              </button>
            </PanelGroup>
            {report || skipped.length > 0 ? (
              <div data-testid={report ? "mods-report" : undefined}>
                <PanelGroup title={report ? "Last time you applied" : "Skipped last time"}>
                  {report ? (
                    <p className="panel-note" aria-live="polite">
                      {summarizeReport(report)}
                    </p>
                  ) : null}
                  {skipped.length > 0 ? (
                    <PanelRows>
                      {skipped.map((notice) => (
                        <PanelItem
                          key={`${notice.modName}-${notice.file}-${notice.reason}`}
                          name={`${notice.file}${notice.modName ? ` (${notice.modName})` : ""}`}
                          note={
                            <span title={notice.reason}>{particleSkipAdvice(notice.reason)}</span>
                          }
                        />
                      ))}
                    </PanelRows>
                  ) : null}
                </PanelGroup>
              </div>
            ) : null}
          </PageColumn>

          <PageColumn>
            {loading && !catalog ? (
              <p className="panel-note" role="status">
                <Loading>Reading add-ons…</Loading>
              </p>
            ) : null}
            {catalog || savedLibraryAddons.length > 0 ? (
              <div data-testid="mods-addons">
                <PanelGroup title="Add-ons" action={<Count of={addons.length} />}>
                  <PanelRows>
                    {[...directAddons, ...savedLibraryAddons].map((addon) => (
                      <AddonRow
                        key={addon.id}
                        addon={addon}
                        legacy={!directIds.includes(addon.id)}
                        checked={addons.includes(addon.id)}
                        previewOpen={openAddonPreview === addon.id}
                        onTogglePreview={() =>
                          setOpenAddonPreview((current) => (current === addon.id ? null : addon.id))
                        }
                        disabled={selectionLocked}
                        onToggle={() =>
                          setSelection((current) => ({
                            ...current,
                            addons: toggleName(current.addons, addon.id),
                          }))
                        }
                      />
                    ))}
                  </PanelRows>
                </PanelGroup>
              </div>
            ) : null}
          </PageColumn>

          <PageColumn>
            {/* Particles from saved library choices and the player's own packs: same patching, same Apply. */}
            <div data-testid="mods-particles">
              <PanelGroup
                title="Particles"
                action={<Count of={particleMods.length + profileParticleMods.length} />}
              >
                {savedLibraryParticles.length > 0 ? (
                  <PanelRows>
                    {savedLibraryParticles.map((mod) => (
                      <SavedParticleRow
                        key={mod.name}
                        name={mod.name}
                        checked={particleMods.includes(mod.name)}
                        disabled={selectionLocked}
                        onToggle={() =>
                          setSelection((current) => ({
                            ...current,
                            particleMods: toggleName(current.particleMods, mod.name),
                          }))
                        }
                      />
                    ))}
                  </PanelRows>
                ) : null}
                {particleSources.length > 0 ? (
                  <PanelRows testId="mods-profile-particles">
                    {particleSources.map((source) => (
                      <ProfileParticleRow
                        key={source.modId}
                        source={source}
                        checked={profileParticleMods.includes(source.modId)}
                        disabled={selectionLocked}
                        onToggle={() =>
                          setSelection((current) => ({
                            ...current,
                            profileParticleMods: toggleName(
                              current.profileParticleMods,
                              source.modId,
                            ),
                          }))
                        }
                      />
                    ))}
                  </PanelRows>
                ) : null}
                {savedLibraryParticles.length + particleSources.length === 0 ? (
                  <p className="panel-note">None of your mods has particle files.</p>
                ) : null}
              </PanelGroup>
            </div>
            {particleOverlaps.length > 0 ? (
              <PanelGroup title="Overlapping files">
                <PanelRows testId="mods-particle-conflicts">
                  {particleOverlaps.map((conflict) => {
                    const others = conflict.providers.filter(
                      (provider) => provider.key !== conflict.winner.key,
                    );
                    const preferable = others.filter((provider) =>
                      canPreferParticleProvider(conflict, provider),
                    );
                    return (
                      <PanelItem
                        key={conflict.file}
                        testId={`mods-particle-conflict-${conflict.file}`}
                        name={conflict.file}
                        note={
                          <>
                            <span className="text-ink">{conflict.winner.label}</span> wins over{" "}
                            {others.map((provider) => provider.label).join(", ")}
                            {preferable.length < others.length ? (
                              <span className="block">
                                Your own mod&apos;s particles always win.
                              </span>
                            ) : null}
                          </>
                        }
                      >
                        <div className="panel-actions">
                          {preferable.map((provider) => (
                            <button
                              key={provider.key}
                              type="button"
                              className="panel-link"
                              disabled={busy}
                              aria-label={`Use ${provider.label} for ${conflict.file}`}
                              onClick={() =>
                                setSelection((current) =>
                                  preferParticleProvider(current, provider.key),
                                )
                              }
                            >
                              Use {provider.label}
                            </button>
                          ))}
                        </div>
                      </PanelItem>
                    );
                  })}
                </PanelRows>
              </PanelGroup>
            ) : null}
            <ModContentAudit payload={payload} mods={mods} casual />
            <p className="panel-note">
              Based on{" "}
              <button type="button" className="panel-link" onClick={onOpenRepo}>
                casual-pre-loader
              </button>{" "}
              by cueki.
            </p>
          </PageColumn>
        </PageColumns>
        {showApply ? (
          <ApplyBar
            testId="mods-apply"
            status={
              <span data-testid="mods-apply-status">
                {modsStatusLine(payload, selection, payload?.profilePreload === false)}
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
            onApply={() => onApply(addons, particleMods, profileParticleMods)}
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

const LEGACY_NOTE = "From an older version of execs. Once off, it can't be turned on again.";

function Count({ of }: { of: number }) {
  return <span className="tnum text-[12.5px] text-ink-faint">{of} selected</span>;
}

function AddonRow({
  addon,
  legacy,
  checked,
  disabled,
  previewOpen,
  onTogglePreview,
  onToggle,
}: {
  addon: CatalogAddon;
  legacy: boolean;
  checked: boolean;
  disabled: boolean;
  previewOpen: boolean;
  onTogglePreview: () => void;
  onToggle: () => void;
}) {
  const preview = CASUAL_ADDON_PREVIEWS[addon.id];
  return (
    <PanelItem
      name={addon.name}
      note={
        <>
          {legacy ? LEGACY_NOTE : (ADDON_BENEFITS[addon.id] ?? addon.description)}
          {legacy ? null : ` ${formatModBytes(addon.bytes)}`}
          {addon.hasSound ? (
            <span className="block">Its sounds may not play on Casual.</span>
          ) : null}
        </>
      }
      end={
        <Switch
          checked={checked}
          disabled={disabled}
          label={addon.name}
          testId={`mods-addon-${modDomId(addon.id)}`}
          onChange={onToggle}
        />
      }
    >
      {preview ? (
        <div className="panel-actions">
          <button
            type="button"
            data-testid={`mods-addon-preview-toggle-${preview.id}`}
            aria-expanded={previewOpen}
            onClick={onTogglePreview}
            className="panel-link"
          >
            {previewOpen ? "Hide preview" : "Preview"}
          </button>
        </div>
      ) : null}
      {preview && previewOpen ? (
        <div className="mt-2">
          <BeforeAfterPreview
            testId={`mods-addon-preview-${preview.id}`}
            beforeLabel={preview.beforeLabel}
            afterLabel={preview.afterLabel}
            media={preview.media}
          />
        </div>
      ) : null}
    </PanelItem>
  );
}

/** A particle choice from the library as it was; new ones can't be made. */
function SavedParticleRow({
  name,
  checked,
  disabled,
  onToggle,
}: {
  name: string;
  checked: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  const label = name.replace(/_/g, " ");
  return (
    <PanelItem
      name={label}
      note={LEGACY_NOTE}
      end={
        <Switch
          checked={checked}
          disabled={disabled}
          label={label}
          testId={`mods-particle-${modDomId(name)}`}
          onChange={onToggle}
        />
      }
    />
  );
}

function ProfileParticleRow({
  source,
  checked,
  disabled,
  onToggle,
}: {
  source: ParticleSource;
  checked: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  const count = source.pcfFiles.length;
  return (
    <PanelItem
      name={source.name}
      note={
        <>
          {count} particle {count === 1 ? "file" : "files"}
          {source.unavailableReason ? (
            <span className="block text-warn">{source.unavailableReason}</span>
          ) : null}
        </>
      }
      end={
        <Switch
          checked={checked}
          disabled={disabled || (!checked && !!source.unavailableReason)}
          label={source.name}
          testId={`mods-profile-particle-${modDomId(source.modId)}`}
          onChange={onToggle}
        />
      }
    />
  );
}
