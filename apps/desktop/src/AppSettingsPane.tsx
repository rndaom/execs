import { useState } from "react";
import {
  SettingsAction,
  SettingsActions,
  SettingsCard,
  SettingsLine,
  SettingsNote,
  SettingsRow,
  SettingsText,
} from "./components/AppSettingsParts";
import { InstallHealthPanel } from "./components/InstallHealth";
import { StorageUsage } from "./components/StorageUsage";
import { UninstallSection } from "./components/UninstallSection";
import { Alert } from "./components/ui/Alert";
import { Loading } from "./components/ui/Spinner";
import { Switch } from "./components/ui/Switch";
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
  installPlace,
} from "./lib/app-settings-ui";
import { invokeErrorMessage } from "./lib/bridge";
import { copyButtonLabel } from "./lib/copy-ui";
import { GAME_LABELS, type GameId } from "./lib/game";
import { releaseVersionCopy, updateProgressCopy } from "./lib/updater-ui";
import { Page } from "./scene/panel/Page";

export type AppSettingsPaneProps = {
  api: Api;
  game?: GameId;
  settings: AppPreferencesState;
  update: AppUpdateState;
  confirmedRoot: string | null;
  onChangeInstall: () => void;
  changeInstallDisabled?: boolean;
  changeInstallReason?: string | null;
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
  ready = true,
  onUninstall,
  onShowWelcome,
  uninstallBlockedReason = null,
  tidyBlockedReason,
  onTidyUp,
}: AppSettingsPaneProps) {
  const gameLabels = GAME_LABELS[game];
  const { shortName } = gameLabels;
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

  const problems = (
    <>
      {settings.error ? (
        <Alert className="mt-4" testId="app-settings-error">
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
              Try again
            </button>
          </span>
        </Alert>
      ) : null}
      {actionError ? <Alert className="mt-4">{actionError}</Alert> : null}
    </>
  );

  const updateStatus = update.progress
    ? `${updateProgressCopy(update.progress)} update…`
    : update.checkMessage ||
      (update.available
        ? `execs ${releaseVersionCopy(update.available.version)} is available. Install when you’re ready.`
        : null);

  return (
    <Page title="App settings" testId="app-settings">
      <div className="app-settings">
        {problems}
        <SettingsCard>
          <SettingsLine
            name="Version"
            value={update.version ? releaseVersionCopy(update.version) : null}
          >
            <SettingsAction onClick={() => void openLink(APP_RELEASES_URL)}>
              Release notes
            </SettingsAction>
            <SettingsAction
              data-testid="app-settings-update-check"
              disabled={update.checking || update.progress !== null}
              onClick={() => void update.check()}
            >
              {update.checking ? <Loading>Checking for updates…</Loading> : "Check for updates"}
            </SettingsAction>
            <p aria-live="polite" data-testid="app-settings-update-status">
              {updateStatus}
            </p>
          </SettingsLine>
          <SettingsLine name="Check for updates on startup">
            <Switch
              label="Check for updates on startup"
              checked={preferences?.checkForUpdatesOnStartup ?? true}
              disabled={preferencesDisabled}
              testId="app-startup-updates"
              onChange={(checkForUpdatesOnStartup) => savePreferences({ checkForUpdatesOnStartup })}
            />
          </SettingsLine>
          <SettingsLine name="Reduce motion">
            <Switch
              label="Reduce motion"
              checked={preferences?.motion === "reduce"}
              disabled={preferencesDisabled}
              testId="app-reduce-motion"
              onChange={(reduce) => savePreferences({ motion: reduce ? "reduce" : "system" })}
            />
          </SettingsLine>
        </SettingsCard>
        <SettingsCard>
          <SettingsRow
            name={gameLabels.installSection}
            value={confirmedRoot ? installPlace(confirmedRoot) : "Not found"}
            warn={!confirmedRoot}
            startOpen={!confirmedRoot}
          >
            <SettingsText data-testid="app-install-location">
              {confirmedRoot ?? gameLabels.noInstall}
            </SettingsText>
            <SettingsActions>
              <SettingsAction
                data-testid="app-change-install"
                disabled={changeInstallDisabled}
                aria-describedby={changeInstallReason ? "app-change-install-reason" : undefined}
                onClick={onChangeInstall}
              >
                {confirmedRoot ? `Change ${shortName} folder` : gameLabels.findAction}
              </SettingsAction>
              <SettingsAction
                disabled={!confirmedRoot}
                onClick={() => confirmedRoot && void installation.copy(confirmedRoot)}
              >
                <span aria-live="polite">
                  {copyButtonLabel(installation.feedback, `Copy ${shortName} folder path`)}
                </span>
              </SettingsAction>
            </SettingsActions>
            {changeInstallReason ? (
              <SettingsNote id="app-change-install-reason">{changeInstallReason}</SettingsNote>
            ) : null}
          </SettingsRow>
          <StorageUsage
            key={`${game}:${confirmedRoot}`}
            api={api}
            ready={ready}
            backupsEnabled={game === "tf2" && Boolean(confirmedRoot)}
            tidyBlockedReason={tidyBlockedReason}
            onTidyUp={onTidyUp}
          >
            <div className="mb-3 flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
              <SettingsText data-testid="app-data-location">
                {settings.data?.dataDirectory ??
                  (settings.loading ? (
                    <Loading>Reading app data location…</Loading>
                  ) : (
                    "App data location unavailable."
                  ))}
              </SettingsText>
              <SettingsAction
                disabled={!settings.data?.dataDirectory}
                onClick={() => settings.data && void storage.copy(settings.data.dataDirectory)}
              >
                <span aria-live="polite">
                  {copyButtonLabel(storage.feedback, "Copy data location")}
                </span>
              </SettingsAction>
            </div>
          </StorageUsage>
          {game === "tf2" ? <InstallHealthPanel api={api} /> : null}
        </SettingsCard>
        <SettingsCard>
          {onShowWelcome ? (
            <SettingsRow name="Welcome tour" testId="app-show-welcome" onPick={onShowWelcome} />
          ) : null}
          <SettingsRow name="Report a bug">
            <SettingsActions first>
              <SettingsAction onClick={() => void openLink(APP_SUPPORT_URL)}>
                Open GitHub Issues
              </SettingsAction>
              <SettingsAction disabled={readingDiagnostics} onClick={() => void copyDiagnostics()}>
                <span aria-live="polite">
                  {readingDiagnostics
                    ? "Reading diagnostics…"
                    : copyButtonLabel(diagnostics.feedback, "Copy diagnostics")}
                </span>
              </SettingsAction>
            </SettingsActions>
            <SettingsNote>
              {`Diagnostics include your ${shortName} folder's path and profile name.`}
            </SettingsNote>
          </SettingsRow>
          <SettingsRow name="Credits">
            <SettingsText>
              {game === "deadlock"
                ? "Built with the Deadlock modding community, GameBanana, and comfig.app."
                : "Built with the TF2 community: mastercomfig, hud-db, TF2HUD.Editor, casual-pre-loader by cueki, GameBanana and comfig.app."}
            </SettingsText>
            <SettingsNote>Inter by Rasmus Andersson. Icons by Phosphor.</SettingsNote>
            <SettingsNote>
              {`Not affiliated with Valve. ${
                game === "deadlock" ? "Deadlock" : "Team Fortress"
              } and Steam are trademarks of Valve Corporation.`}
            </SettingsNote>
            <SettingsActions>
              <SettingsAction onClick={() => void openLink(APP_NOTICES_URL)}>
                Read full notices
              </SettingsAction>
            </SettingsActions>
          </SettingsRow>
          {onUninstall ? (
            <SettingsRow name="Uninstall">
              <UninstallSection
                api={api}
                game={game}
                blockedReason={
                  !ready ? "Wait for execs to finish starting." : uninstallBlockedReason
                }
                onUninstall={onUninstall}
              />
            </SettingsRow>
          ) : null}
        </SettingsCard>
      </div>
    </Page>
  );
}
