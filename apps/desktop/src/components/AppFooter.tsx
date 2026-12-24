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

/** Version line, Check for updates, Report a bug, Copy diagnostics, and the
 * not-affiliated disclaimer. */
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

  return (
    <div
      className={
        pinned
          ? // Pinned, not min-height: this bar sits next to a flex-1 sibling
            // and must never take height from the pane above it.
            "flex min-h-8 shrink-0 grow-0 items-center justify-between gap-4 border-t border-edge bg-panel px-4 py-1 text-[11px] text-ink-muted"
          : "mt-12 flex max-w-md flex-col items-center gap-2 text-center"
      }
    >
      {/* A failed get_app_version must not cost the user their only way to
          check for updates — only the version string is optional. */}
      <p
        className={
          pinned ? "flex shrink-0 items-center gap-1 text-[11px] text-ink-muted" : "t-meta"
        }
      >
        {update.version ? (
          <>
            <span data-testid="app-version" title={`execs ${releaseVersionCopy(update.version)}`}>
              {appVersionCopy(update.version)}
            </span>
            {" · "}
          </>
        ) : null}
        <button
          type="button"
          data-testid="app-update-check"
          onClick={() => void update.check()}
          disabled={update.checking || update.progress !== null}
          className={`${LINK_CLASS} disabled:opacity-40`}
        >
          {update.checking ? (
            <Loading size={12}>Checking…</Loading>
          ) : (
            updateCheckButtonLabel(update.checkMessage)
          )}
        </button>
        {" · "}
        <button
          type="button"
          data-testid="app-report-bug"
          onClick={() => void openLink(ISSUES_URL)}
          className={LINK_CLASS}
        >
          Report a bug
        </button>
        {" · "}
        <button
          type="button"
          data-testid="app-copy-diagnostics"
          onClick={() => void copyDiagnostics()}
          className={LINK_CLASS}
        >
          {copyButtonLabel(diagnostics.feedback, "Copy diagnostics")}
        </button>
        {onSettings ? (
          <>
            {" · "}
            <button type="button" className={LINK_CLASS} onClick={onSettings}>
              App settings
            </button>
          </>
        ) : null}
      </p>
      <p
        className={
          pinned ? "hidden min-w-0 truncate text-[11px] text-ink-muted md:block" : "t-meta"
        }
      >
        {pinned ? SHORT_DISCLAIMER : longDisclaimer(game)}
      </p>
    </div>
  );
}
