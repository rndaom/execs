import type { AppUpdateState } from "../hooks/useAppUpdate";
import { useCopyFeedback } from "../hooks/useCopyFeedback";
import { useOpenLink } from "../hooks/useOpenLink";
import type { Api } from "../lib/api";
import { copyButtonLabel } from "../lib/copy-ui";
import { appVersionCopy, releaseVersionCopy, updateCheckButtonLabel } from "../lib/updater-ui";
import { Loading } from "./ui/Spinner";

const ISSUES_URL = "https://github.com/rndaom/execs/issues/new/choose";

const DISCLAIMER = "Fan project — not affiliated with Valve or Steam.";

/** Version, updates, help and the not-affiliated line, in the row below a setup page. */
export function AppFooter({
  api,
  update,
  onSettings,
}: {
  api: Api;
  update: AppUpdateState;
  onSettings?: () => void;
}) {
  const openLink = useOpenLink();
  const diagnostics = useCopyFeedback();

  async function copyDiagnostics() {
    let text: string;
    try {
      text = await api.getDiagnostics();
    } catch {
      text = `execs ${update.version || "unknown"}\n(diagnostics could not be read)\n`;
    }
    await diagnostics.copy(text);
  }

  // A failed get_app_version must not cost the user their only way to check
  // for updates, so only the version string is optional.
  const parts = [
    update.version ? (
      <span
        key="version"
        data-testid="app-version"
        title={`execs ${releaseVersionCopy(update.version)}`}
      >
        {appVersionCopy(update.version)}
      </span>
    ) : null,
    <button
      key="update"
      type="button"
      data-testid="app-update-check"
      onClick={() => void update.check()}
      disabled={update.checking || update.progress !== null}
    >
      {update.checking ? (
        <Loading size={12}>Checking…</Loading>
      ) : (
        updateCheckButtonLabel(update.checkMessage)
      )}
    </button>,
    <button
      key="report"
      type="button"
      data-testid="app-report-bug"
      onClick={() => void openLink(ISSUES_URL)}
    >
      Report a bug
    </button>,
    <button
      key="diagnostics"
      type="button"
      data-testid="app-copy-diagnostics"
      onClick={() => void copyDiagnostics()}
    >
      {copyButtonLabel(diagnostics.feedback, "Copy diagnostics")}
    </button>,
    onSettings ? (
      <button key="settings" type="button" onClick={onSettings}>
        App settings
      </button>
    ) : null,
  ].filter((part) => part !== null);

  return (
    <div className="setup-links">
      <div>{parts}</div>
      <p>{DISCLAIMER}</p>
    </div>
  );
}
