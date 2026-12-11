import { describe, expect, it } from "vitest";
import type { DeadlockSetupImportReview } from "./bridge";
import { stockDeadlockCrosshairConfig } from "./deadlock-crosshair-ui";
import {
  applySourceProfileChoice,
  buildImportSelection,
  createInitialImportDraft,
  effectiveReviewCfgFiles,
  hasAnythingSelected,
  isImportModSelectable,
} from "./deadlock-importers-ui";

function sampleReview(): DeadlockSetupImportReview {
  return {
    stagingId: "stage-1",
    sourceKind: "modInterchange",
    sourceLabel: "mod-interchange.json (Grimoire)",
    suggestedProfileName: "Ranked",
    profiles: [
      {
        key: "p-ranked",
        name: "Ranked",
        active: true,
        modKeys: ["m1", "m2"],
        modEnabled: { m1: true, m2: false },
        crosshair: { ...stockDeadlockCrosshairConfig(), enabled: true, color: "#00FF00" },
        autoexecCommands: ["fps_max 240"],
      },
      {
        key: "p-casual",
        name: "Casual",
        active: false,
        modKeys: ["m2"],
        modEnabled: { m2: true },
        crosshair: null,
        autoexecCommands: ["con_enable 1"],
      },
    ],
    selectedProfileKey: "p-ranked",
    mods: [
      {
        key: "m1",
        name: "Clean HUD",
        enabled: true,
        order: 0,
        status: "local",
        fileName: "pak01_dir.vpk",
      },
      {
        key: "m2",
        name: "Crisp Audio",
        enabled: false,
        order: 1,
        status: "gameBananaExact",
        fileName: "audio.zip",
      },
      {
        key: "m3",
        name: "Missing Mod",
        enabled: false,
        order: 2,
        status: "missing",
      },
    ],
    crosshair: { ...stockDeadlockCrosshairConfig(), enabled: true, color: "#00FF00" },
    cfgFiles: [{ path: "autoexec.cfg", text: "fps_max 240\n", lineCount: 1 }],
  };
}

describe("deadlock-importers-ui", () => {
  it("selects only installable mods and keeps cfg files opt-in by default", () => {
    const review = sampleReview();
    const draft = createInitialImportDraft(review, true);
    expect(draft.targetMode).toBe("new");
    expect(draft.profileName).toBe("Ranked");
    expect(draft.selectedModKeys).toEqual(["m1", "m2"]);
    expect(draft.enabledModKeys).toEqual(["m1"]);
    expect(draft.importCrosshair).toBe(true);
    expect(draft.selectedCfgPaths).toEqual([]);
    expect(isImportModSelectable("missing")).toBe(false);
    expect(isImportModSelectable("unresolvable")).toBe(false);
    expect(isImportModSelectable("gameBananaUpgraded")).toBe(true);
    expect(hasAnythingSelected(review, draft)).toBe(true);
  });

  it("updates mods, profile name, and autoexec commands when switching source profile", () => {
    const review = sampleReview();
    const initial = createInitialImportDraft(review, true);
    const switched = applySourceProfileChoice(review, initial, "p-casual");
    expect(switched.profileName).toBe("Casual");
    expect(switched.selectedModKeys).toEqual(["m2"]);
    expect(switched.enabledModKeys).toEqual(["m2"]);
    const cfgs = effectiveReviewCfgFiles(review, switched.selectedProfileKey);
    expect(cfgs[0]?.text).toContain("con_enable 1");

    const selection = buildImportSelection(review, {
      ...switched,
      selectedCfgPaths: ["autoexec.cfg"],
    });
    expect(selection.target).toEqual({ kind: "createNew", name: "Casual", activate: true });
    expect(selection.selectedCfgPaths).toEqual(["autoexec.cfg"]);
    expect(selection.autoexecCommandsOverride).toEqual(["con_enable 1"]);
  });
});
