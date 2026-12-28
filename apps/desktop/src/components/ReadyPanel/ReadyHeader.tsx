import { Play } from "@phosphor-icons/react";
import { type ReactNode, useId } from "react";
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
  launchWarning,
  launchLabel = "Launch TF2",
  launchTestId = "launch-tf2",
  launchWarningTitle = "Choose which launch options to use before launching TF2.",
  launchWarningShort = "Options",
  launchWarningAction,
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
  /** Shown beside Launch TF2 when Steam's launch options differ from the profile. */
  launchWarning?: string | null;
  launchLabel?: string;
  launchTestId?: string;
  launchWarningTitle?: string;
  /** What is left of the warning in a narrow window beside Undo. */
  launchWarningShort?: string;
  launchWarningAction?: { label: string; onClick: () => void };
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

      {/* Quiet save progress sits just before the launch controls. The launch
          note steps aside while a message shows. */}
      <SaveStatusSlot className="mr-1 ml-auto" />

      {/* A pane can place its own action beside Launch TF2. */}
      <div data-header-action="" className="contents" />

      {running ? (
        <div className="t-meta flex shrink-0 items-center gap-2">
          <span className="size-2 rounded-full bg-warn" aria-hidden="true" />
          <span className="hidden sm:inline">Game running</span>
        </div>
      ) : (
        <div className="flex min-w-0 items-center justify-end gap-2 max-sm:flex-none">
          {launchWarning && !launching && !disabled ? (
            <p
              data-testid="launch-sync-warning"
              className="t-meta flex min-w-0 items-center gap-1.5 text-warn group-has-[.save-status]/header:hidden"
              title={`${launchWarning}. ${launchWarningTitle}`}
            >
              <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-warn" />
              {/* Undo is the only way back, so in a narrow window this one shortens. */}
              <span className="truncate max-[1240px]:group-has-[.scene-undo]/header:sr-only">
                {launchWarning}
              </span>
              <span
                aria-hidden="true"
                className="hidden max-[1240px]:group-has-[.scene-undo]/header:inline"
              >
                {launchWarningShort}
              </span>
            </p>
          ) : null}
          {launchWarning && launchWarningAction && !launching && !disabled ? (
            <button
              type="button"
              data-testid="launch-warning-action"
              className="panel-link mr-2 shrink-0 text-[13px]! underline underline-offset-4 group-has-[.save-status]/header:hidden"
              onClick={launchWarningAction.onClick}
            >
              {launchWarningAction.label}
            </button>
          ) : null}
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
