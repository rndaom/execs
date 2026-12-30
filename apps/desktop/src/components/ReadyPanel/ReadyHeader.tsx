import { Play } from "@phosphor-icons/react";
import { type ReactNode, useId } from "react";
import { ChecksChip } from "../checks/Checks";
import { SaveStatusSlot, useSaveActivity } from "../ui/Toast";

/**
 * The app chrome: wordmark, profile switcher, and either a Launch TF2 button
 * or the game-running dot.
 */
export function ReadyHeader({
  running,
  launching,
  disabled,
  blockedReason,
  blockedAction,
  onBlocked,
  launchLabel = "Launch TF2",
  launchTestId = "launch-tf2",
  gameSwitcher,
  menu,
  onLaunch,
  onCancelLaunch,
}: {
  running: boolean;
  launching: boolean;
  disabled: boolean;
  blockedReason?: string | null;
  blockedAction?: string;
  onBlocked?: () => void;
  launchLabel?: string;
  launchTestId?: string;
  gameSwitcher?: ReactNode;
  menu: ReactNode;
  onLaunch: () => void;
  onCancelLaunch: () => void;
}) {
  const activity = useSaveActivity();
  const reasonId = useId();

  return (
    <header
      data-reveal="header"
      className="group/header relative z-40 flex h-14 shrink-0 items-center gap-4 border-b border-edge bg-panel px-4 max-sm:h-auto max-sm:min-h-14 max-sm:flex-wrap max-sm:gap-y-2 max-sm:py-2 sm:px-6"
    >
      <div data-wordmark="" className="mr-1 flex shrink-0 items-center gap-2">
        {/* A fresh node per completed save replays the pop exactly once. */}
        <span
          key={`dot-${activity.saved}`}
          aria-hidden="true"
          data-saving={activity.kind === "saving" ? "true" : undefined}
          data-pop={activity.saved > 0 ? "true" : undefined}
          data-wordmark-dot=""
          className="brand-dot size-2.5 rounded-full bg-brand"
        />
        <span className="text-[18px] font-semibold tracking-tight text-ink">execs</span>
      </div>

      {gameSwitcher}

      {/* In a narrow window the active profile's label and long name give way before Undo. */}
      <div className="min-w-0 max-[1080px]:[&_summary_.badge]:hidden max-[1080px]:[&_summary>span:first-child]:hidden">
        {menu}
      </div>

      {/* Quiet save progress sits just before the launch controls. */}
      <SaveStatusSlot className="mr-1 ml-auto" />

      {/* A pane can place its own action beside Launch TF2. */}
      <div data-header-action="" className="contents" />

      <ChecksChip />

      {running ? (
        <div className="t-meta flex shrink-0 items-center gap-2">
          <span className="size-2 rounded-full bg-warn" aria-hidden="true" />
          <span className="hidden sm:inline">Game running</span>
        </div>
      ) : (
        <div className="flex min-w-0 items-center justify-end gap-2 max-sm:flex-none">
          <button
            type="button"
            data-testid={launchTestId}
            onClick={launching ? onCancelLaunch : onLaunch}
            disabled={launching ? false : disabled}
            aria-describedby={!launching && disabled && blockedReason ? reasonId : undefined}
            className="btn btn-ghost shrink-0 gap-1.5 border-brand/70 text-[13px]"
            title={
              launching
                ? "Cancel any queued launch in Steam first. Releasing this wait does not cancel Steam; waiting ends after ten minutes."
                : (blockedReason ?? undefined)
            }
          >
            <Play size={13} weight="fill" className="text-brand" />
            {launching ? "Release launch wait" : launchLabel}
          </button>
          {!launching && disabled && blockedReason ? (
            <>
              {onBlocked && blockedAction ? (
                <button
                  type="button"
                  className="btn btn-ghost max-sm:whitespace-nowrap"
                  onClick={onBlocked}
                >
                  {blockedAction}
                </button>
              ) : null}
              <p id={reasonId} role="status" className="sr-only">
                {blockedReason}
              </p>
            </>
          ) : null}
        </div>
      )}
    </header>
  );
}
