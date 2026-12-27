import { describe, expect, it } from "vitest";
import { applyHudInstallProgress, type HudInstallRun, hudInstallLabel } from "./hud-install-ui";

describe("a HUD on its way", () => {
  it("follows the backend's steps forward only", () => {
    let run: HudInstallRun = { id: "rayshud", step: null };
    expect(hudInstallLabel(run)).toBe("Downloading");
    run = applyHudInstallProgress(run, { id: "RaysHUD", step: "checking" }) ?? run;
    expect(hudInstallLabel(run)).toBe("Checking");
    run = applyHudInstallProgress(run, { id: "rayshud", step: "installing" }) ?? run;
    expect(hudInstallLabel(run)).toBe("Saving");
    expect(applyHudInstallProgress(run, { id: "rayshud", step: "checking" })).toBe(run);
  });

  it("ignores another HUD's progress", () => {
    const run: HudInstallRun = { id: "rayshud", step: null };
    expect(applyHudInstallProgress(run, { id: "toonhud", step: "downloading" })).toBe(run);
    expect(applyHudInstallProgress(null, { id: "rayshud", step: "downloading" })).toBeNull();
  });
});
