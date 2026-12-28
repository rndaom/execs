import { CheckCircle } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { formatInstallLabel } from "../lib/finder-ui";
import { Page, PageColumn, PageColumns } from "../scene/panel/Page";
import { PanelGroup, PanelRow, PanelRows } from "../scene/panel/Panel";
import { SetupFrame } from "./SetupFrame";
import { Loading } from "./ui/Spinner";

/** Choose the folder the game is in. Nothing is saved before the main button. */
export function FindTf2({
  game = "TF2",
  gameSwitcher,
  scanning,
  installs,
  selected,
  busy,
  confirmed = false,
  waitingFor = null,
  missing = null,
  onSelect,
  onBrowse,
  onConfirm,
  onRetryMissing,
  onKeepCurrent,
}: {
  game?: string;
  gameSwitcher?: ReactNode;
  scanning: boolean;
  installs: readonly { path: string }[];
  selected: string | null;
  busy: boolean;
  /** The selected folder is saved; setup continues after a short beat. */
  confirmed?: boolean;
  /** The read setup is still waiting for once that beat has passed. */
  waitingFor?: string | null;
  /** The saved folder when it no longer holds the game, such as a disconnected drive. */
  missing?: string | null;
  onSelect: (path: string) => void;
  onBrowse: () => void;
  onConfirm: () => void;
  onRetryMissing?: () => void;
  /** Set while the folder is being changed: goes back to the one before. */
  onKeepCurrent?: () => void;
}) {
  const empty = !scanning && installs.length === 0;
  return (
    <SetupFrame
      gameSwitcher={gameSwitcher}
      actions={
        confirmed ? (
          <>
            {waitingFor ? (
              <p className="t-meta">
                <Loading>{waitingFor}</Loading>
              </p>
            ) : null}
            <p role="status" className="setup-status">
              <CheckCircle size={18} weight="fill" className="text-ok" aria-hidden="true" />
              Folder saved
            </p>
          </>
        ) : (
          <>
            {onKeepCurrent ? (
              <button
                type="button"
                data-testid="finder-keep-current"
                onClick={onKeepCurrent}
                disabled={busy}
                className="btn btn-ghost"
              >
                Keep current folder
              </button>
            ) : null}
            <button
              type="button"
              onClick={onBrowse}
              disabled={busy}
              className={`btn ${empty ? "btn-primary" : "btn-ghost"}`}
            >
              Choose folder…
            </button>
            {empty ? null : (
              <button
                type="button"
                onClick={onConfirm}
                disabled={!selected || busy || scanning}
                className="btn btn-primary"
              >
                Use this folder
              </button>
            )}
          </>
        )
      }
    >
      <Page
        title={missing && !confirmed ? `${game} isn't where it was` : `Find ${game}`}
        note="Nothing is written until you confirm."
      >
        <PageColumns>
          <PageColumn>
            {missing && !confirmed ? (
              <PanelGroup
                title="Not found"
                action={
                  <button
                    type="button"
                    className="panel-link"
                    onClick={onRetryMissing}
                    disabled={busy}
                  >
                    Try again
                  </button>
                }
              >
                <div data-testid="finder-missing" className="setup-folders">
                  <p className="[overflow-wrap:anywhere]">{missing}</p>
                  <p className="panel-note">{`Connect the drive, or choose where ${game} is now.`}</p>
                </div>
              </PanelGroup>
            ) : null}
            <PanelGroup title={`${game} folder`}>
              {scanning ? (
                <p role="status" className="panel-note">
                  <Loading>Looking in your Steam libraries…</Loading>
                </p>
              ) : empty ? (
                <p className="panel-note">{`${game} wasn't found. Choose its folder.`}</p>
              ) : (
                <div className="setup-folders">
                  <PanelRows testId="finder-folders">
                    {installs.map(({ path }) => (
                      <PanelRow
                        key={path}
                        name={formatInstallLabel(path)}
                        note={path}
                        on={path === selected}
                        blocked={busy || confirmed ? "Wait for the current step to finish." : null}
                        onPick={() => onSelect(path)}
                      />
                    ))}
                  </PanelRows>
                </div>
              )}
            </PanelGroup>
          </PageColumn>
        </PageColumns>
      </Page>
    </SetupFrame>
  );
}
