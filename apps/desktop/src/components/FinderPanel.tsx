import { WarningCircle } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import type { Tf2Install } from "../lib/bridge";
import { formatInstallLabel } from "../lib/finder-ui";
import { OnboardingFrame } from "./OnboardingFrame";
import { OperationError } from "./ui/OperationError";
import { Loading } from "./ui/Spinner";

/**
 * Find Deadlock's install. Flat rows separated by hairlines — the install
 * list is a list, not a card — inside the shared onboarding frame.
 */
export function FinderPanel({
  gameSwitcher,
  scanning,
  installs,
  selected,
  error,
  onDismissError,
  canConfirm,
  busy,
  onSelect,
  onBrowse,
  onConfirm,
  missing = null,
  onRetryMissing,
  onKeepCurrent,
}: {
  gameSwitcher?: ReactNode;
  scanning: boolean;
  installs: Tf2Install[];
  selected: string | null;
  error: string | null;
  onDismissError?: () => void;
  canConfirm: boolean;
  busy: boolean;
  onSelect: (path: string) => void;
  onBrowse: () => void;
  onConfirm: () => void;
  /** The saved folder when it no longer holds the game, such as a disconnected drive. */
  missing?: string | null;
  onRetryMissing?: () => void;
  /** Set while Change install is open: goes back to the install it left. */
  onKeepCurrent?: () => void;
}) {
  return (
    <OnboardingFrame
      title="Find your Deadlock install"
      headerRight={gameSwitcher}
      steps={[
        { label: "Find Deadlock", state: selected ? "complete" : "current" },
        { label: "Confirm folder", state: selected ? "current" : "upcoming" },
        { label: "Ready", state: "upcoming" },
      ]}
    >
      {missing ? (
        <div
          data-testid="finder-missing"
          className="surface mb-4 flex flex-wrap items-start justify-between gap-3 px-5 py-4"
        >
          <p className="t-body flex min-w-0 flex-1 items-start gap-2 text-ink-muted">
            <WarningCircle
              aria-hidden="true"
              size={16}
              weight="fill"
              className="mt-1 shrink-0 text-warn"
            />
            <span className="min-w-0">
              execs can't find Deadlock at <span className="break-all text-ink">{missing}</span>.
              Connect the drive and retry, or choose where Deadlock is now.
            </span>
          </p>
          <button type="button" onClick={onRetryMissing} disabled={busy} className="btn btn-ghost">
            Retry
          </button>
        </div>
      ) : null}
      <div className="surface px-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-edge py-4">
          <h2 className="t-section">Deadlock location</h2>
          <p className="t-meta">Nothing is written until you confirm.</p>
        </div>
        {scanning ? (
          <p role="status" className="t-meta py-5">
            <Loading>Scanning Steam libraries…</Loading>
          </p>
        ) : installs.length === 0 ? (
          <p className="t-meta py-5">No install found. Use Browse to choose the Deadlock folder.</p>
        ) : (
          <ul className="flex flex-col">
            {installs.map((install, index) => {
              const active = install.path === selected;
              return (
                <li
                  key={install.path}
                  className="finder-row border-b border-edge last:border-b-0"
                  style={{ animationDelay: `${120 + index * 60}ms` }}
                >
                  <button
                    type="button"
                    onClick={() => onSelect(install.path)}
                    disabled={busy}
                    aria-pressed={active}
                    data-selected={active ? "true" : "false"}
                    className="flex min-h-11 w-full items-start gap-3 py-4 text-left transition-[background-color,opacity] duration-150 hover:bg-panel-raised disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span
                      aria-hidden="true"
                      className={`brand-dot mt-1.5 size-2 shrink-0 rounded-full ${
                        active ? "bg-brand" : "bg-edge-strong"
                      }`}
                    />
                    <span className="min-w-0">
                      <span className="t-row block">{formatInstallLabel(install.path)}</span>
                      <span className="mt-0.5 block break-all text-[12.5px] text-ink-faint">
                        {install.path}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-edge py-4">
          {onKeepCurrent ? (
            <button
              type="button"
              data-testid="finder-keep-current"
              onClick={onKeepCurrent}
              disabled={busy}
              className="btn btn-ghost mr-auto"
            >
              Keep current install
            </button>
          ) : null}
          <button type="button" onClick={onBrowse} disabled={busy} className="btn btn-ghost">
            Browse…
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={!canConfirm || busy || scanning}
            className="btn btn-primary"
          >
            Confirm install
          </button>
        </div>
      </div>

      <OperationError message={error} onDismiss={onDismissError} className="mt-4" />
    </OnboardingFrame>
  );
}
