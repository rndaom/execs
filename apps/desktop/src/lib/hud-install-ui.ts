import type { HudInstallProgress, HudInstallStep } from "./bridge";

/**
 * A HUD on its way. Its steps are the backend's own events
 * (`hud-install-progress`); nothing here invents a stage or a percentage.
 */
export type HudInstallRun = {
  id: string;
  /** Null until the backend reports its first step. */
  step: HudInstallStep | null;
};

const HUD_INSTALL_ORDER: readonly HudInstallStep[] = ["downloading", "checking", "installing"];

function stepIndex(step: HudInstallStep | null): number {
  return step ? HUD_INSTALL_ORDER.indexOf(step) : -1;
}

/** Apply a backend step to the matching HUD. Steps never go back. */
export function applyHudInstallProgress(
  run: HudInstallRun | null,
  progress: HudInstallProgress,
): HudInstallRun | null {
  if (!run || run.id.toLowerCase() !== progress.id.toLowerCase()) return run;
  if (stepIndex(progress.step) <= stepIndex(run.step)) return run;
  return { ...run, step: progress.step };
}

export function hudInstallLabel(run: HudInstallRun): string {
  switch (run.step) {
    case null:
    case "downloading":
      return "Downloading";
    case "checking":
      return "Checking";
    case "installing":
      return "Saving";
  }
}
