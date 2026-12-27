import { ArrowSquareOut, Copy, FolderOpen, Info } from "@phosphor-icons/react";
import { type ReactNode, useState } from "react";
import {
  AppSettingsPage,
  SettingsAction,
  SettingsActions,
  SettingsChoice,
  SettingsGroup,
  SettingsNote,
  SettingsSwitch,
  SettingsText,
} from "./components/AppSettingsParts";
import { InstallHealthPanel } from "./components/InstallHealth";
import { StorageUsage } from "./components/StorageUsage";
import { UninstallSection } from "./components/UninstallSection";
import { Alert } from "./components/ui/Alert";
import { PaneHeader } from "./components/ui/PaneHeader";
import { Loading, Spinner } from "./components/ui/Spinner";
import { useToast } from "./components/ui/Toast";
import type { AppPreferencesState } from "./hooks/useAppPreferences";
import type { AppUpdateState } from "./hooks/useAppUpdate";
import { useCopyFeedback } from "./hooks/useCopyFeedback";
import type { Api } from "./lib/api";
import {
  APP_NOTICES_URL,
  APP_RELEASES_URL,
  APP_SUPPORT_URL,
  type AppPreferences,
  MOTION_OPTIONS,
} from "./lib/app-settings-ui";
import { invokeErrorMessage } from "./lib/bridge";
import { copyButtonLabel } from "./lib/copy-ui";
import { GAME_LABELS, type GameId } from "./lib/game";
import { releaseVersionCopy, updateProgressCopy } from "./lib/updater-ui";
import { Page, PageColumn, PageColumns } from "./scene/panel/Page";

export type AppSettingsPaneProps = {
  api: Api;
  game?: GameId;
  settings: AppPreferencesState;
  update: AppUpdateState;
  confirmedRoot: string | null;
  onChangeInstall: () => void;
  changeInstallDisabled?: boolean;
  changeInstallReason?: string | null;
  backAction?: ReactNode;
  /** Preference writes wait for the native close listener. Reads remain usable. */
  ready?: boolean;
  /** Absent in contexts that cannot uninstall (tests, first-run shells). */
  onUninstall?: (deleteData: boolean, onError: (message: string) => void) => void;
  /** Replays the first-run welcome tour; absent before a profile is active. */
  onShowWelcome?: () => void;
  uninstallBlockedReason?: string | null;
  tidyBlockedReason?: string | null;
  onTidyUp?: (run: () => Promise<void>) => void;
};

/** App-wide controls stay outside profile/gameplay settings and their write lock. */
export function AppSettingsPane({
  api,
  game = "tf2",
  settings,
  update,
  confirmedRoot,
  onChangeInstall,
  changeInstallDisabled = false,
  changeInstallReason = null,
  backAction,
  ready = true,
  onUninstall,
  onShowWelcome,
  uninstallBlockedReason = null,
  tidyBlockedReason,
  onTidyUp,
}: AppSettingsPaneProps) {
  const gameLabels = GAME_LABELS[game];
  const installation = useCopyFeedback();
  const storage = useCopyFeedback();
  const diagnostics = useCopyFeedback();
  const toast = useToast();
  const [actionError, setActionError] = useState<string | null>(null);
  const [readingDiagnostics, setReadingDiagnostics] = useState(false);
  const preferences = settings.data?.preferences;
  // Persistence never disables the focused preference control. The hook
  // serializes quick edits, so keyboard focus and the latest choice survive.
  const preferencesDisabled = !ready || !preferences || settings.loading;

  async function persistPreferences(write: () => Promise<void>) {
    if (!ready) return;
    toast.startSave("app:preferences");
    try {
      await write();
      toast.finishSave("App settings saved", "app:preferences");
    } catch (err) {
      toast.failSave(err, "Could not save app settings", "app:preferences");
    }
  }

  function savePreferences(patch: Partial<AppPreferences>) {
    void persistPreferences(() => settings.save(patch));
  }

  async function openLink(url: string) {
    try {
      await api.openExternal(url);
      setActionError(null);
    } catch (err) {
      setActionError(invokeErrorMessage(err));
    }
  }

  async function copyDiagnostics() {
    setReadingDiagnostics(true);
    try {
      const text = await api.getDiagnostics();
      await diagnostics.copy(text);
      setActionError(null);
    } catch (err) {
      setActionError(invokeErrorMessage(err));
    } finally {
      setReadingDiagnostics(false);
    }
  }

  const version = update.version ? `execs ${releaseVersionCopy(update.version)}` : "execs";
  const problems = (
    <>
      {settings.error ? (
        <Alert className={game === "tf2" ? "mt-4" : "mb-6"} testId="app-settings-error">
          <span className="flex flex-wrap items-center justify-between gap-3">
            <span>{settings.error}</span>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() =>
                settings.data ? void persistPreferences(settings.retry) : void settings.retry()
              }
              disabled={settings.loading || settings.saving || (!ready && !!settings.data)}
            >
              {game === "tf2" ? "Try again" : "Retry app settings"}
            </button>
          </span>
        </Alert>
      ) : null}
      {actionError ? (
        <Alert className={game === "tf2" ? "mt-4" : "mb-6"}>{actionError}</Alert>
      ) : null}
    </>
  );

  const appearance = (
    <SettingsGroup title="Appearance">
      <SettingsChoice
        label="Motion"
        options={MOTION_OPTIONS}
        value={preferences?.motion ?? "system"}
        disabled={preferencesDisabled}
        testIdPrefix="app-motion"
        onChange={(motion) => savePreferences({ motion })}
      />
    </SettingsGroup>
  );
  const updateStatus = update.progress
    ? `${updateProgressCopy(update.progress)} update…`
    : update.checkMessage ||
      (update.available
        ? `execs ${releaseVersionCopy(update.available.version)} is available. Install when you’re ready.`
        : null);
  const updates = (
    <SettingsGroup title="Updates">
      <SettingsSwitch
        label="Check for updates on startup"
        checked={preferences?.checkForUpdatesOnStartup ?? true}
        disabled={preferencesDisabled}
        testId="app-startup-updates"
        onChange={(checkForUpdatesOnStartup) => savePreferences({ checkForUpdatesOnStartup })}
      />
      <SettingsActions>
        <SettingsAction
          data-testid="app-settings-update-check"
          disabled={update.checking || update.progress !== null}
          onClick={() => void update.check()}
        >
          {update.checking ? <Loading>Checking for updates…</Loading> : "Check for updates"}
        </SettingsAction>
        <SettingsAction
          trail={<ArrowSquareOut size={15} aria-hidden="true" />}
          onClick={() => void openLink(APP_RELEASES_URL)}
        >
          Release notes
        </SettingsAction>
      </SettingsActions>
      <SettingsNote aria-live="polite" data-testid="app-settings-update-status">
        {updateStatus}
      </SettingsNote>
    </SettingsGroup>
  );
  const install = (
    <SettingsGroup title={gameLabels.installSection}>
      <SettingsText data-testid="app-install-location">
        {confirmedRoot ?? gameLabels.noInstall}
      </SettingsText>
      <SettingsActions>
        <SettingsAction
          icon={<FolderOpen size={16} aria-hidden="true" />}
          data-testid="app-change-install"
          disabled={changeInstallDisabled}
          aria-describedby={changeInstallReason ? "app-change-install-reason" : undefined}
          onClick={onChangeInstall}
        >
          {!confirmedRoot
            ? gameLabels.findAction
            : game === "tf2"
              ? "Change TF2 folder"
              : "Change install"}
        </SettingsAction>
        <SettingsAction
          icon={<Copy size={15} aria-hidden="true" />}
          disabled={!confirmedRoot}
          onClick={() => confirmedRoot && void installation.copy(confirmedRoot)}
        >
          <span aria-live="polite">
            {copyButtonLabel(
              installation.feedback,
              game === "tf2" ? "Copy TF2 folder path" : "Copy install location",
            )}
          </span>
        </SettingsAction>
      </SettingsActions>
      {changeInstallReason ? (
        <SettingsNote id="app-change-install-reason">{changeInstallReason}</SettingsNote>
      ) : null}
    </SettingsGroup>
  );
  const appData = (
    <SettingsGroup title="App data">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <SettingsText data-testid="app-data-location">
          {settings.data?.dataDirectory ??
            (settings.loading ? (
              <Loading>Reading app data location…</Loading>
            ) : (
              "App data location unavailable."
            ))}
        </SettingsText>
        <SettingsAction
          icon={<Copy size={15} aria-hidden="true" />}
          disabled={!settings.data?.dataDirectory}
          onClick={() => settings.data && void storage.copy(settings.data.dataDirectory)}
        >
          <span aria-live="polite">{copyButtonLabel(storage.feedback, "Copy data location")}</span>
        </SettingsAction>
      </div>
      <StorageUsage
        key={`${game}:${confirmedRoot}`}
        api={api}
        ready={ready}
        backupsEnabled={game === "tf2" && Boolean(confirmedRoot)}
        tidyBlockedReason={tidyBlockedReason}
        onTidyUp={onTidyUp}
      />
    </SettingsGroup>
  );
  const support = (
    <SettingsGroup title="Support">
      <SettingsActions first>
        <SettingsAction
          icon={readingDiagnostics ? <Spinner size={15} /> : <Copy size={15} aria-hidden="true" />}
          disabled={readingDiagnostics}
          onClick={() => void copyDiagnostics()}
        >
          <span aria-live="polite">
            {readingDiagnostics
              ? "Reading diagnostics…"
              : copyButtonLabel(diagnostics.feedback, "Copy diagnostics")}
          </span>
        </SettingsAction>
        <SettingsAction
          trail={<ArrowSquareOut size={15} aria-hidden="true" />}
          onClick={() => void openLink(APP_SUPPORT_URL)}
        >
          Report a bug
        </SettingsAction>
        {onShowWelcome ? (
          <SettingsAction data-testid="app-show-welcome" onClick={onShowWelcome}>
            Show the welcome tour
          </SettingsAction>
        ) : null}
      </SettingsActions>
      <SettingsNote>
        Diagnostics include your {game === "tf2" ? "TF2 folder's path" : "install path"} and profile
        name.
      </SettingsNote>
    </SettingsGroup>
  );
  const credits = (
    <SettingsGroup title="Credits">
      <SettingsNote className="">
        {game === "deadlock"
          ? "Built with the Deadlock modding community, GameBanana, and comfig.app."
          : "Built with the TF2 community: mastercomfig, hud-db, TF2HUD.Editor, casual-pre-loader by cueki, GameBanana and comfig.app. Previously built viewmodel packs used CompVMInstaller; previously installed Venom Crosshairs and TF2Hitsounds remain credited."}
      </SettingsNote>
      {game === "tf2" ? (
        <SettingsNote className="mt-3">
          Casual setup's add-ons: Flat Textures by flewvar, with textures by JarateKing. Developer
          Textures Overhaul by FPS_Engineer, from ayrtonSilna's reupload. Square Series by ghytd.
        </SettingsNote>
      ) : null}
      <SettingsNote className="mt-3">
        Inter by Rasmus Andersson. Icons by Phosphor. execs is a fan project and is not affiliated
        with Valve or Steam.
      </SettingsNote>
      <SettingsActions>
        <SettingsAction
          trail={<ArrowSquareOut size={15} aria-hidden="true" />}
          onClick={() => void openLink(APP_NOTICES_URL)}
        >
          Read full notices
        </SettingsAction>
      </SettingsActions>
    </SettingsGroup>
  );
  const uninstall = onUninstall ? (
    <SettingsGroup title="Uninstall">
      <UninstallSection
        api={api}
        game={game}
        blockedReason={!ready ? "Wait for execs to finish starting." : uninstallBlockedReason}
        onUninstall={onUninstall}
      />
    </SettingsGroup>
  ) : null;
  const trademarks = `Not affiliated with Valve. ${
    game === "deadlock" ? "Deadlock" : "Team Fortress"
  } and Steam are trademarks of Valve Corporation.`;

  if (game === "tf2") {
    return (
      <AppSettingsPage.Provider value={true}>
        <Page title="App settings" note={version} actions={backAction} testId="app-settings">
          {problems}
          <PageColumns>
            <PageColumn>
              {appearance}
              {updates}
              {install}
              {support}
              {credits}
              <p className="panel-note">{trademarks}</p>
            </PageColumn>
            <PageColumn>{appData}</PageColumn>
            <PageColumn>
              <SettingsGroup title="Health">
                <InstallHealthPanel api={api} />
              </SettingsGroup>
              {uninstall}
            </PageColumn>
          </PageColumns>
        </Page>
      </AppSettingsPage.Provider>
    );
  }
  return (
    <div data-testid="app-settings" className="min-w-0 text-left">
      <PaneHeader
        title="App settings"
        actions={
          <>
            <span className="t-meta mr-2 flex items-center gap-2">
              <Info size={16} aria-hidden="true" />
              {version}
            </span>
            {backAction}
          </>
        }
      />
      {problems}
      <div className="space-y-5" aria-busy={settings.loading || settings.saving}>
        {appearance}
        {updates}
        {install}
        {appData}
        {support}
        {credits}
        {uninstall}
      </div>
      <p className="t-meta mt-6">{trademarks}</p>
    </div>
  );
}
