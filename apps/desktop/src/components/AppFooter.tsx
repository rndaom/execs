import { Fragment } from "react";
import type { AppUpdateState } from "../hooks/useAppUpdate";
import { useCopyFeedback } from "../hooks/useCopyFeedback";
import { useOpenLink } from "../hooks/useOpenLink";
import type { Api } from "../lib/api";
import { copyButtonLabel } from "../lib/copy-ui";
import type { GameId } from "../lib/game";
import { appVersionCopy, releaseVersionCopy, updateCheckButtonLabel } from "../lib/updater-ui";
import { Loading } from "./ui/Spinner";

const ISSUES_URL = "https://github.com/rndaom/execs/issues/new/choose";

function longDisclaimer(game: GameId): string {
  const gameTitle = game === "deadlock" ? "Deadlock" : "Team Fortress";
  return `execs is a fan project and is not affiliated with Valve Corporation or Steam. ${gameTitle} and Steam are trademarks of Valve Corporation.`;
}
const SHORT_DISCLAIMER = "Fan project — not affiliated with Valve or Steam.";

const LINK_CLASS = "text-ink underline decoration-edge underline-offset-2 hover:text-ink";

/** Version, updates, help and the not-affiliated line, for screens without the
 * App settings page beside them. */
export function AppFooter({
  api,
  game = "tf2",
  update,
  pinned,
  onSettings,
}: {
  api: Api;
  game?: GameId;
  update: AppUpdateState;
  /** Quiet words in the row below a setup page, instead of a centered block. */
  pinned: boolean;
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

  const linkClass = pinned ? undefined : LINK_CLASS;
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
      className={pinned ? undefined : `${LINK_CLASS} disabled:opacity-40`}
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
      className={linkClass}
    >
      Report a bug
    </button>,
    <button
      key="diagnostics"
      type="button"
      data-testid="app-copy-diagnostics"
      onClick={() => void copyDiagnostics()}
      className={linkClass}
    >
      {copyButtonLabel(diagnostics.feedback, "Copy diagnostics")}
    </button>,
    onSettings ? (
      <button key="settings" type="button" className={linkClass} onClick={onSettings}>
        App settings
      </button>
    ) : null,
  ].filter((part) => part !== null);

  if (pinned) {
    return (
      <div className="setup-links">
        <div>{parts}</div>
        <p>{SHORT_DISCLAIMER}</p>
      </div>
    );
  }
  return (
    <div className="mt-12 flex max-w-md flex-col items-center gap-2 text-center">
      <p className="t-meta">
        {parts.map((part, index) => (
          <Fragment key={part.key}>
            {index > 0 ? " · " : null}
            {part}
          </Fragment>
        ))}
      </p>
      <p className="t-meta">{longDisclaimer(game)}</p>
    </div>
  );
}
