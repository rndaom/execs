import { type ComponentProps, type ReactNode, useRef, useState } from "react";
import { useAppStatus } from "../../hooks/useAppStatus";
import type { ProfileLibraryState } from "../../hooks/useProfileLibrary";
import type { SwitchProgressController } from "../../hooks/useSwitchProgress";
import type { LibraryMoveReview, ProfileExportReview, TidyReport } from "../../lib/bridge";
import { libraryStatusCopy } from "../../lib/library-ui";
import type { ProfileComparison } from "../../lib/switch-compare-ui";
import { Page } from "../../scene/panel/Page";
import { PanelGroup, PanelItem, PanelRows } from "../../scene/panel/Panel";
import { ProfileDeleteDialog } from "../ProfileDeleteDialog";
import { ProfileImportDialog } from "../ProfileImportDialog";
import { RestorePointsDialog } from "../RestorePointsDialog";
import { SetupPage } from "../SetupFrame";
import { SwitchCompareDialog } from "../SwitchCompareDialog";
import { SwitchProgressList } from "../SwitchProgressList";
import { TidyUpNotice } from "../TidyUpNotice";
import { Modal } from "../ui/Modal";
import { OperationError } from "../ui/OperationError";
import { Loading } from "../ui/Spinner";
import { SaveAlertSlot } from "../ui/Toast";
import { FolderRepair } from "./FolderRepair";
import { LibraryMove } from "./LibraryMove";
import { PackPrompt } from "./PackPrompt";
import { ProfileMenu } from "./ProfileMenu";
import { ReadyHeader } from "./ReadyHeader";

/** The main surface once a profile exists: chrome, prompts and the settings host. */
export function ReadyPanel({
  profiles,
  progress,
  draftName,
  launching,
  recoveryTargetId,
  launchBlockReason,
  launchBlockAction,
  launchWarning,
  onLaunchBlocked,
  gameSwitcher,
  settings,
  onDraftName,
  onSave,
  onCreateNew,
  onChangeInstall,
  onLaunch,
  onCancelLaunch,
  onReviewFiles,
  onInspectExport,
  onCompareSwitch,
  restoreApi,
  onReviewLibraryMove,
  onMoveLibrary,
  tidyReport = null,
  onDismissTidy,
  onVerifyTidy,
}: {
  profiles: ProfileLibraryState;
  progress: SwitchProgressController;
  draftName: string;
  launching: boolean;
  recoveryTargetId: string | null;
  launchBlockReason?: string | null;
  launchBlockAction?: string;
  launchWarning?: string | null;
  onLaunchBlocked?: () => void;
  gameSwitcher?: ReactNode;
  settings?: ReactNode;
  onDraftName: (name: string) => void;
  onSave: () => void;
  onCreateNew: () => void;
  onChangeInstall: () => void;
  onLaunch: () => void;
  onCancelLaunch: () => void;
  onReviewFiles: () => void;
  onInspectExport: (id: string) => Promise<ProfileExportReview>;
  /** Read-only switch preview; the menu offers it only when provided. */
  onCompareSwitch?: (id: string) => Promise<ProfileComparison>;
  /** Local restore points; the menu offers them only when provided. */
  restoreApi?: ComponentProps<typeof RestorePointsDialog>["api"];
  /** Profiles saved for another TF2 folder can move here when provided. */
  onReviewLibraryMove?: () => Promise<LibraryMoveReview | null>;
  onMoveLibrary?: () => Promise<void>;
  /** What the automatic tidy-up after an update changed, shown once. */
  tidyReport?: TidyReport | null;
  onDismissTidy?: () => void;
  onVerifyTidy?: () => void;
}) {
  const { error, dismissError, busy, running } = useAppStatus();
  const [profileMenuRequest, setProfileMenuRequest] = useState(0);
  const [compareTargetId, setCompareTargetId] = useState<string | null>(null);
  const [restoreProfileId, setRestoreProfileId] = useState<string | null>(null);
  const [exportTargetId, setExportTargetId] = useState<string | null>(null);
  const [exportReview, setExportReview] = useState<ProfileExportReview | null>(null);
  const [exportReviewError, setExportReviewError] = useState<string | null>(null);
  const exportReviewVersion = useRef(0);
  const closeExport = () => {
    exportReviewVersion.current += 1;
    setExportTargetId(null);
  };
  const reviewExport = (id: string) => {
    const version = ++exportReviewVersion.current;
    setExportTargetId(id);
    setExportReview(null);
    setExportReviewError(null);
    void onInspectExport(id)
      .then((review) => {
        if (version === exportReviewVersion.current) setExportReview(review);
      })
      .catch((error: unknown) => {
        if (version === exportReviewVersion.current) {
          setExportReviewError(
            error instanceof Error ? error.message : "Could not review this profile.",
          );
        }
      });
  };
  const controlsBusy = busy || progress.state.active;
  // App knows which work Launch TF2 can wait for by itself.
  const launchBusy = launchBlockReason === undefined && controlsBusy;
  const visibleExportPacks = exportReview?.customPacks.slice(0, 50) ?? [];
  const { library } = profiles;
  const hasInactiveLibrary =
    library?.initialized &&
    library.usable &&
    !library.rootMismatch &&
    !library.activeProfileId &&
    !library.pendingSwitchProfileId &&
    recoveryTargetId === null &&
    library.profiles.length > 0;
  const recoveryTarget = library?.profiles.find((profile) => profile.id === recoveryTargetId);
  const unsafeActive = library?.profiles.find(
    (profile) =>
      profile.id === library.activeProfileId && (profile.unsafeCustomFolders?.length ?? 0) > 0,
  );

  return (
    <section className="flex min-h-0 w-full flex-1 flex-col overflow-hidden">
      <ReadyHeader
        running={running}
        launching={launching}
        disabled={
          launchBusy ||
          !!launchBlockReason ||
          recoveryTargetId !== null ||
          unsafeActive !== undefined
        }
        blockedReason={
          launchBlockReason ??
          (launchBusy
            ? "Wait for the current operation to finish."
            : recoveryTargetId
              ? "Finish the interrupted profile switch before launching TF2."
              : unsafeActive
                ? "Repair this profile's custom folder names before launching TF2."
                : undefined)
        }
        blockedAction={launchBlockAction}
        launchWarning={launchWarning}
        onBlocked={onLaunchBlocked}
        onLaunch={onLaunch}
        onCancelLaunch={onCancelLaunch}
        gameSwitcher={gameSwitcher}
        menu={
          <ProfileMenu
            library={library}
            draftName={draftName}
            running={running}
            controlsBusy={controlsBusy}
            openRequest={profileMenuRequest}
            recoveryTargetId={recoveryTargetId}
            onDraftName={onDraftName}
            onSave={onSave}
            onSwitch={(id) => void profiles.switchProfile(id)}
            onCompare={onCompareSwitch ? setCompareTargetId : undefined}
            onRestorePoints={restoreApi ? setRestoreProfileId : undefined}
            onExport={reviewExport}
            onDelete={profiles.reviewDelete}
            onRename={profiles.renameProfile}
            onDuplicate={profiles.duplicateProfile}
            onImport={() => void profiles.importProfile()}
            onRepair={(id) => void profiles.reviewFolderRepair(id)}
            onCreateNew={onCreateNew}
            onChangeInstall={onChangeInstall}
          />
        }
      />
      <SaveAlertSlot />
      {tidyReport && onDismissTidy && onVerifyTidy ? (
        <TidyUpNotice
          report={tidyReport}
          running={running}
          onVerify={onVerifyTidy}
          onDismiss={onDismissTidy}
        />
      ) : null}

      {unsafeActive ? (
        <div
          role="alert"
          className="t-body flex items-center justify-between gap-4 border-b border-warn/50 bg-warn/10 px-5 py-2 text-ink"
        >
          <span>
            TF2 can’t load this profile’s folders: {unsafeActive.unsafeCustomFolders?.join(", ")}.
          </span>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={controlsBusy || running || recoveryTargetId !== null}
            onClick={() => void profiles.reviewFolderRepair(unsafeActive.id)}
          >
            Repair folder names
          </button>
        </div>
      ) : null}
      {restoreApi ? (
        <RestorePointsDialog
          api={restoreApi}
          profileId={restoreProfileId}
          library={library}
          running={running}
          busy={controlsBusy || recoveryTargetId !== null}
          onRestored={profiles.setLibrary}
          onClose={() => setRestoreProfileId(null)}
        />
      ) : null}
      {onCompareSwitch ? (
        <SwitchCompareDialog
          targetId={compareTargetId}
          activeId={library?.activeProfileId ?? null}
          switchDisabled={
            running ||
            controlsBusy ||
            recoveryTargetId !== null ||
            (library?.profiles.find((profile) => profile.id === compareTargetId)
              ?.unsafeCustomFolders?.length ?? 0) > 0
          }
          onCompare={onCompareSwitch}
          onSwitch={(id) => void profiles.switchProfile(id)}
          onClose={() => setCompareTargetId(null)}
        />
      ) : null}
      <FolderRepair
        review={profiles.folderRepair}
        busy={controlsBusy || running}
        error={profiles.folderRepair?.error ?? null}
        onRepair={() => void profiles.repairFolders()}
        onCancel={profiles.cancelFolderRepair}
      />

      {recoveryTargetId ? (
        <div
          role="alert"
          data-testid="switch-recovery-pending"
          className="t-body shrink-0 border-b border-warn/50 bg-warn/10 px-5 py-2 text-ink"
        >
          A profile switch was interrupted. Switch to{" "}
          {recoveryTarget?.name ?? "the pending profile"} to finish recovery.
        </div>
      ) : null}

      <OperationError message={error} onDismiss={dismissError} />

      {profiles.importError ? (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-3 border-b border-error/50 bg-error/10 px-5 py-2 text-ink"
        >
          <p className="t-body flex-1">{profiles.importError}</p>
          <button type="button" className="btn btn-ghost" onClick={profiles.dismissImport}>
            Dismiss
          </button>
        </div>
      ) : null}

      <ProfileImportDialog profiles={profiles} running={running} />
      <ProfileDeleteDialog
        profiles={{
          ...profiles,
          exportProfile: async (id) => reviewExport(id),
        }}
        running={running}
        busy={controlsBusy}
      />

      <Modal
        open={exportTargetId !== null}
        title="Export profile"
        description="May contain server passwords. Check it before you share it."
        onClose={closeExport}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
      >
        {exportReview === null && !exportReviewError ? (
          <p className="t-meta mt-4" role="status">
            <Loading>Checking this profile’s files…</Loading>
          </p>
        ) : null}
        {exportReviewError ? (
          <p className="t-meta mt-4 text-error" role="alert">
            {exportReviewError}
          </p>
        ) : null}
        {exportReview && exportReview.credentialLocations.length > 0 ? (
          <PanelGroup title="Possible passwords">
            <PanelRows>
              {exportReview.credentialLocations.map((location) => (
                <PanelItem key={location} name={<span className="text-warn">{location}</span>} />
              ))}
            </PanelRows>
          </PanelGroup>
        ) : null}
        {exportReview ? (
          <PanelGroup title={`Custom packs in this ZIP: ${exportReview.customPacks.length}`}>
            {visibleExportPacks.length > 0 ? (
              <PanelRows>
                {visibleExportPacks.map((pack) => (
                  <PanelItem
                    key={pack.path}
                    name={pack.path}
                    note={
                      <>
                        {pack.fileCount} {pack.fileCount === 1 ? "file" : "files"}
                        {pack.kind === "crosshairScripts" ? (
                          <span className="block">May hold changed copies of TF2’s own files.</span>
                        ) : null}
                        {pack.kind === "viewmodels" ? (
                          <span className="block">
                            May hold TF2’s models and another creator’s animations.
                          </span>
                        ) : null}
                      </>
                    }
                  />
                ))}
              </PanelRows>
            ) : (
              <p className="panel-note">None.</p>
            )}
            {exportReview.customPacks.length > visibleExportPacks.length ? (
              <p className="panel-note">
                And {exportReview.customPacks.length - visibleExportPacks.length} more.
              </p>
            ) : null}
          </PanelGroup>
        ) : null}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" className="btn btn-ghost" onClick={closeExport}>
            Cancel
          </button>
          {library?.activeProfileId === exportTargetId ? (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                closeExport();
                if (profiles.deleteTarget) profiles.cancelDelete();
                onReviewFiles();
              }}
            >
              Open Files
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-primary"
            disabled={exportReview === null}
            onClick={() => {
              const id = exportTargetId;
              closeExport();
              if (id && exportReview) void profiles.exportProfile(id, exportReview.revision);
            }}
          >
            Export ZIP…
          </button>
        </div>
      </Modal>

      <PackPrompt
        profileName={
          library?.profiles.find((profile) => profile.id === library.activeProfileId)?.name ??
          "Active profile"
        }
        onRefresh={profiles.refreshPackPrompt}
        delta={
          running ||
          profiles.importing ||
          profiles.importStage === "done" ||
          profiles.switchHandoff !== null ||
          profiles.packPromptDeferred
            ? null
            : profiles.packPrompt
        }
        busy={busy}
        onChoice={(choice) => void profiles.answerPackPrompt(choice)}
        onDefer={profiles.deferPackPrompt}
      />

      <Modal
        open={profiles.switchHandoff !== null}
        role="alertdialog"
        testId="switch-handoff-prompt"
        title={
          profiles.switchHandoff?.kind === "kept"
            ? "Add these packs to the profile?"
            : "Save this setup first?"
        }
        description={profiles.switchHandoff?.message ?? ""}
        onClose={profiles.dismissSwitchHandoff}
      >
        <div className="mt-5 flex flex-wrap gap-2">
          {profiles.switchHandoff?.kind === "kept" ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || running}
              onClick={() => void profiles.captureKeptPacks()}
            >
              Add to profile
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                profiles.dismissSwitchHandoff();
                setProfileMenuRequest((request) => request + 1);
              }}
            >
              Open profiles
            </button>
          )}
          <button type="button" className="btn btn-ghost" onClick={profiles.dismissSwitchHandoff}>
            Cancel
          </button>
        </div>
      </Modal>

      <Modal
        open={profiles.retiredCasualReview !== null}
        role="alertdialog"
        testId="retired-casual-review"
        title="Remove mods from this profile?"
        description={`${profiles.retiredCasualReview?.name ?? "This profile"} uses mods that execs no longer downloads.`}
        onClose={() => {
          if (!profiles.retiredCasualInFlight) profiles.cancelRetiredCasualReview();
        }}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
      >
        {profiles.retiredCasualInFlight ? (
          <p className="t-body text-ink-muted" role="status">
            Removing them from this profile. Please wait.
          </p>
        ) : (
          <p className="t-body text-ink-muted">
            They aren’t on this computer either. Remove them from the profile to switch to it, or
            cancel to keep it as it is.
          </p>
        )}
        {profiles.retiredCasualReview?.addonsToRemove.length ? (
          <div className="mt-4">
            <p className="t-row">Add-ons to remove</p>
            <ul className="t-meta mt-2 list-disc pl-5">
              {profiles.retiredCasualReview.addonsToRemove.map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {profiles.retiredCasualReview?.particleModsToRemove.length ? (
          <div className="mt-4">
            <p className="t-row">Particle collections to remove</p>
            <ul className="t-meta mt-2 list-disc pl-5">
              {profiles.retiredCasualReview.particleModsToRemove.map((name) => (
                <li key={name}>{name.replace(/_/g, " ")}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <p className="t-meta mt-4">
          Everything else stays, also its other add-ons (
          {profiles.retiredCasualReview?.directAddonsKept.length ?? 0}) and the particles of its
          installed mods ({profiles.retiredCasualReview?.profileParticleModsKept.length ?? 0}).
        </p>
        {profiles.retiredCasualReview?.error ? (
          <p className="t-meta mt-3 text-error" role="alert">
            {profiles.retiredCasualReview.error}
          </p>
        ) : null}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className="btn btn-ghost"
            disabled={profiles.retiredCasualInFlight}
            onClick={profiles.cancelRetiredCasualReview}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={controlsBusy || running || profiles.retiredCasualInFlight}
            onClick={() => void profiles.confirmRetiredCasualReview()}
          >
            {profiles.retiredCasualInFlight ? <Loading>Removing…</Loading> : "Remove and switch"}
          </button>
        </div>
      </Modal>

      {settings ??
        (hasInactiveLibrary ? (
          <SetupPage
            actions={
              <button
                type="button"
                onClick={() => setProfileMenuRequest((request) => request + 1)}
                disabled={controlsBusy}
                className="btn btn-primary"
              >
                Choose profile
              </button>
            }
          >
            <Page title="Choose a profile">
              <p className="mt-5 text-ink-muted">
                {running
                  ? "Close TF2 before switching to a saved profile."
                  : "Switching profiles replaces your installed TF2 setup."}
              </p>
            </Page>
          </SetupPage>
        ) : library?.rootMismatch && onReviewLibraryMove && onMoveLibrary ? (
          <LibraryMove
            running={running}
            busy={controlsBusy}
            onReview={onReviewLibraryMove}
            onMove={onMoveLibrary}
            onChangeInstall={onChangeInstall}
          />
        ) : (
          <SetupPage
            actions={
              <button
                type="button"
                onClick={onChangeInstall}
                disabled={controlsBusy}
                className="btn btn-ghost"
              >
                Change TF2 folder
              </button>
            }
          >
            <Page title="Profiles">
              <p className="mt-5 text-ink-muted">
                {library ? libraryStatusCopy(library) : <Loading>Loading profiles…</Loading>}
              </p>
            </Page>
          </SetupPage>
        ))}

      <SwitchProgressList
        switchStep={progress.state.visibleStep}
        active={progress.state.active}
        visible={progress.state.visible}
        detail={progress.state.completionDetail}
      />
    </section>
  );
}
