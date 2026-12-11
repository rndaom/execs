import type {
  DeadlockBindsConfig,
  DeadlockCrosshairConfig,
  DeadlockGameplayConfig,
  DeadlockImportCfgEntry,
  DeadlockImportModEntry,
  DeadlockImportModStatus,
  DeadlockImportProfileOption,
  DeadlockImportSourceKind,
  DeadlockSetupImportReview,
  DeadlockSetupImportSelection,
} from "./bridge";

export type DeadlockImportReviewDraft = {
  targetMode: "new" | "active";
  profileName: string;
  activateNew: boolean;
  selectedProfileKey: string | null;
  selectedModKeys: string[];
  enabledModKeys: string[];
  importCrosshair: boolean;
  importPerf: boolean;
  importGameplay: boolean;
  importBinds: boolean;
  selectedCfgPaths: string[];
};

export function isImportModSelectable(status: DeadlockImportModStatus): boolean {
  return status === "local" || status === "gameBananaExact" || status === "gameBananaUpgraded";
}

export function importModStatusLabel(status: DeadlockImportModStatus): {
  text: string;
  tone: "neutral" | "accent" | "warn";
} {
  switch (status) {
    case "local":
      return { text: "Local VPK", tone: "neutral" };
    case "gameBananaExact":
      return { text: "GameBanana", tone: "accent" };
    case "gameBananaUpgraded":
      return { text: "Latest upload", tone: "warn" };
    case "gameBananaPending":
      return { text: "Pending lookup", tone: "neutral" };
    case "missing":
      return { text: "Missing file", tone: "warn" };
    case "unresolvable":
      return { text: "Unavailable", tone: "warn" };
  }
}

export function importSourceKindLabel(kind: DeadlockImportSourceKind): string {
  switch (kind) {
    case "deadlockModManager":
      return "Deadlock Mod Manager";
    case "grimoire":
      return "Grimoire";
    case "modInterchange":
      return "Mod interchange";
    case "portableProfile":
      return "Portable profile";
    case "communitySetup":
      return "Community setup";
  }
}

export function formatImportBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${bytes} B`;
}

export function activeProfileOption(
  review: DeadlockSetupImportReview,
  selectedProfileKey: string | null,
): DeadlockImportProfileOption | null {
  const list = review.profiles ?? [];
  if (list.length === 0) return null;
  if (selectedProfileKey) {
    const found = list.find((p) => p.key === selectedProfileKey);
    if (found) return found;
  }
  return list.find((p) => p.active) ?? list[0] ?? null;
}

export function effectiveReviewCrosshair(
  review: DeadlockSetupImportReview,
  selectedProfileKey: string | null,
): DeadlockCrosshairConfig | null {
  const prof = activeProfileOption(review, selectedProfileKey);
  return prof?.crosshair ?? review.crosshair ?? null;
}

export function effectiveReviewCfgFiles(
  review: DeadlockSetupImportReview,
  selectedProfileKey: string | null,
): DeadlockImportCfgEntry[] {
  const base = review.cfgFiles ?? [];
  const prof = activeProfileOption(review, selectedProfileKey);
  if (!prof?.autoexecCommands || prof.autoexecCommands.length === 0) {
    return base;
  }
  const rest = base.filter((c) => c.path.toLowerCase() !== "autoexec.cfg");
  const lines = prof.autoexecCommands.map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return rest;
  return [
    ...rest,
    {
      path: "autoexec.cfg",
      text: `${lines.join("\n")}\n`,
      lineCount: lines.length,
    },
  ];
}

export function createInitialImportDraft(
  review: DeadlockSetupImportReview,
  hasActiveProfile: boolean,
): DeadlockImportReviewDraft {
  const selectedProfile = activeProfileOption(review, review.selectedProfileKey ?? null);
  const selectableMods = review.mods.filter((m) => isImportModSelectable(m.status));
  const selectableSet = new Set(selectableMods.map((m) => m.key));

  let selectedModKeys: string[];
  let enabledModKeys: string[];
  if (selectedProfile && selectedProfile.modKeys.length > 0) {
    selectedModKeys = selectedProfile.modKeys.filter((k) => selectableSet.has(k));
    enabledModKeys = selectedModKeys.filter((k) => selectedProfile.modEnabled[k] ?? true);
  } else {
    selectedModKeys = selectableMods.map((m) => m.key);
    enabledModKeys = selectableMods.filter((m) => m.enabled).map((m) => m.key);
  }

  const crosshair = effectiveReviewCrosshair(review, selectedProfile?.key ?? null);
  const cfgFiles = effectiveReviewCfgFiles(review, selectedProfile?.key ?? null);

  return {
    targetMode: "new",
    profileName: review.suggestedProfileName || "Imported profile",
    activateNew: true,
    selectedProfileKey: selectedProfile?.key ?? null,
    selectedModKeys,
    enabledModKeys,
    importCrosshair: crosshair !== null,
    importPerf: review.perfReview != null,
    importGameplay: review.gameplay != null,
    importBinds: review.binds != null,
    // Config / autoexec files are always explicit opt-in so commands are reviewed first.
    selectedCfgPaths: cfgFiles.length > 0 && hasActiveProfile ? [] : [],
  };
}

export function applySourceProfileChoice(
  review: DeadlockSetupImportReview,
  draft: DeadlockImportReviewDraft,
  profileKey: string,
): DeadlockImportReviewDraft {
  const prof = activeProfileOption(review, profileKey);
  if (!prof) return draft;
  const selectableSet = new Set(
    review.mods.filter((m) => isImportModSelectable(m.status)).map((m) => m.key),
  );
  const selectedModKeys =
    prof.modKeys.length > 0
      ? prof.modKeys.filter((k) => selectableSet.has(k))
      : review.mods.filter((m) => isImportModSelectable(m.status)).map((m) => m.key);
  const enabledModKeys =
    prof.modKeys.length > 0
      ? selectedModKeys.filter((k) => prof.modEnabled[k] ?? true)
      : review.mods.filter((m) => isImportModSelectable(m.status) && m.enabled).map((m) => m.key);
  const nextCrosshair = effectiveReviewCrosshair(review, prof.key);
  return {
    ...draft,
    selectedProfileKey: prof.key,
    profileName: prof.name || draft.profileName,
    selectedModKeys,
    enabledModKeys,
    importCrosshair: nextCrosshair !== null,
    selectedCfgPaths: [],
  };
}

export function countGameplayOverrides(cfg: DeadlockGameplayConfig | null | undefined): number {
  if (!cfg) return 0;
  return Object.values(cfg).filter((v) => v !== undefined && v !== null).length;
}

export function countBindsOverrides(cfg: DeadlockBindsConfig | null | undefined): {
  actions: number;
  consoleBinds: number;
  modes: number;
} {
  if (!cfg) return { actions: 0, consoleBinds: 0, modes: 0 };
  const actions = Object.keys(cfg.actions ?? {}).length;
  const consoleBinds = Object.keys(cfg.consoleBinds ?? {}).length;
  const modes = [
    cfg.abilityQuickCast1,
    cfg.abilityQuickCast2,
    cfg.abilityQuickCast3,
    cfg.abilityQuickCast4,
    cfg.itemQuickCast,
    cfg.altCastMode,
  ].filter((v) => v !== undefined && v !== null).length;
  return { actions, consoleBinds, modes };
}

export function hasAnythingSelected(
  review: DeadlockSetupImportReview,
  draft: DeadlockImportReviewDraft,
): boolean {
  const crosshair = effectiveReviewCrosshair(review, draft.selectedProfileKey);
  return (
    draft.selectedModKeys.length > 0 ||
    (draft.importCrosshair && crosshair !== null) ||
    (draft.importPerf && review.perfReview != null) ||
    (draft.importGameplay && review.gameplay != null) ||
    (draft.importBinds && review.binds != null) ||
    draft.selectedCfgPaths.length > 0
  );
}

export function buildImportSelection(
  review: DeadlockSetupImportReview,
  draft: DeadlockImportReviewDraft,
): DeadlockSetupImportSelection {
  const prof = activeProfileOption(review, draft.selectedProfileKey);
  const crosshair = effectiveReviewCrosshair(review, draft.selectedProfileKey);
  const target =
    draft.targetMode === "active"
      ? ({ kind: "activeProfile" } as const)
      : ({
          kind: "createNew",
          name: draft.profileName.trim() || review.suggestedProfileName || "Imported profile",
          activate: draft.activateNew,
        } as const);

  return {
    stagingId: review.stagingId,
    target,
    selectedModKeys: draft.selectedModKeys,
    enabledModKeys: draft.enabledModKeys,
    importCrosshair: draft.importCrosshair && crosshair !== null,
    crosshairOverride: draft.importCrosshair ? crosshair : null,
    importPerf: draft.importPerf && review.perfReview != null,
    importGameplay: draft.importGameplay && review.gameplay != null,
    importBinds: draft.importBinds && review.binds != null,
    selectedCfgPaths: draft.selectedCfgPaths,
    autoexecCommandsOverride:
      prof?.autoexecCommands && prof.autoexecCommands.length > 0 ? prof.autoexecCommands : null,
  };
}

export function orderedReviewMods(
  review: DeadlockSetupImportReview,
  selectedProfileKey: string | null,
): DeadlockImportModEntry[] {
  const prof = activeProfileOption(review, selectedProfileKey);
  if (!prof || prof.modKeys.length === 0) {
    return review.mods;
  }
  const rank = new Map(prof.modKeys.map((k, idx) => [k, idx]));
  return [...review.mods].sort((a, b) => {
    const ra = rank.get(a.key);
    const rb = rank.get(b.key);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return a.order - b.order;
  });
}
