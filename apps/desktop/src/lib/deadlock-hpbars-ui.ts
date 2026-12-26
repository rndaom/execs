import type {
  DeadlockCriticalPulse,
  DeadlockDamageTrailSpeed,
  DeadlockHeroNameMode,
  DeadlockHpBarConfig,
  DeadlockHpBarShape,
  DeadlockHpBarTickStyle,
  DeadlockHpValueMode,
  DeadlockModConflict,
} from "./bridge";

export const EXECS_DEADLOCK_HPBARS_MOD_ID = "execs-deadlock-hpbars";
export const DEADLOCK_HPBAR_MIN_WIDTH_PCT = 80;
export const DEADLOCK_HPBAR_MAX_WIDTH_PCT = 145;
export const DEADLOCK_HPBAR_MIN_HEIGHT_PCT = 70;
export const DEADLOCK_HPBAR_MAX_HEIGHT_PCT = 160;
export const DEADLOCK_HPBAR_MAX_BORDER_PX = 3;

export type DeadlockHpBarTab = "style" | "colors" | "feedback";
export type CombatStageBackdropId = "bright" | "dark" | "busy" | "neutral";
export type CombatStageViewMode = "lineup" | "closeup";
export type CombatStageHpPool = 900 | 3200;

export type CombatStageBackdrop = {
  id: CombatStageBackdropId;
  label: string;
  description: string;
};

export const COMBAT_STAGE_BACKDROPS: readonly CombatStageBackdrop[] = [
  {
    id: "bright",
    label: "Bright",
    description: "Bright daylight.",
  },
  {
    id: "dark",
    label: "Dim",
    description: "Cool shadows.",
  },
  {
    id: "busy",
    label: "Warm",
    description: "Warm side light.",
  },
  {
    id: "neutral",
    label: "Neutral",
    description: "Even white light.",
  },
];

export type DeadlockHpBarPresetId =
  "stock" | "jcstani" | "flat-clean" | "high-contrast" | "minimal" | "colorblind-safe";

export type DeadlockHpBarPreset = {
  id: DeadlockHpBarPresetId;
  label: string;
  detail: string;
  config: DeadlockHpBarConfig;
};

export function stockHpBarConfig(): DeadlockHpBarConfig {
  return {
    enabled: false,
    shape: "stock",
    flatFill: false,
    widthPct: 100,
    heightPct: 100,
    borderPx: 1,
    borderColor: "#100F12",
    enemyColor: "#FD4949",
    allyColor: "#FFEFD7",
    neutralColor: "#5BEFB5",
    shieldColor: "#FCB43D",
    damageDeltaColor: "#FFE55B",
    healingColor: "#5FFF80",
    missingBgColor: "#181518",
    tickAmount: 250,
    tickStyle: "stock",
    hpValueMode: "on_damage",
    showAllyHpValue: false,
    heroNameMode: "player",
    damageWiggle: true,
    damageTrailSpeed: "stock",
    criticalPulse: "stock",
    showStaminaPips: true,
  };
}

export const DEADLOCK_HPBAR_PRESETS: readonly DeadlockHpBarPreset[] = [
  {
    id: "stock",
    label: "Stock",
    detail: "Valve defaults. No addon pack.",
    config: stockHpBarConfig(),
  },
  {
    id: "flat-clean",
    label: "Flat clean",
    detail: "Crisp rectangle, solid fill, steady under fire.",
    config: {
      ...stockHpBarConfig(),
      enabled: true,
      shape: "flat",
      flatFill: true,
      widthPct: 108,
      heightPct: 100,
      borderPx: 1,
      borderColor: "#0D0C0F",
      enemyColor: "#F24949",
      allyColor: "#6CD99A",
      neutralColor: "#5BEFB5",
      shieldColor: "#F5B841",
      damageDeltaColor: "#FFF07C",
      healingColor: "#59F287",
      missingBgColor: "#171518",
      tickAmount: 250,
      tickStyle: "full",
      hpValueMode: "on_damage",
      showAllyHpValue: false,
      heroNameMode: "player",
      damageWiggle: false,
      damageTrailSpeed: "fast",
      criticalPulse: "steady",
      showStaminaPips: true,
    },
  },
  {
    id: "jcstani",
    label: "jcStani style",
    detail: "Yellow enemies, white allies, no ticks.",
    config: {
      ...stockHpBarConfig(),
      enabled: true,
      shape: "flat",
      flatFill: true,
      widthPct: 80,
      heightPct: 70,
      borderPx: 0,
      enemyColor: "#FFFF00",
      allyColor: "#FFFFFF",
      missingBgColor: "#000000",
      damageDeltaColor: "#E62020",
      tickStyle: "hidden",
      hpValueMode: "always",
    },
  },
  {
    id: "high-contrast",
    label: "High contrast",
    detail: "Bold frame, bright teams, 500 HP ticks.",
    config: {
      ...stockHpBarConfig(),
      enabled: true,
      shape: "beveled",
      flatFill: true,
      widthPct: 118,
      heightPct: 118,
      borderPx: 2,
      borderColor: "#070709",
      enemyColor: "#FF3B4E",
      allyColor: "#4EC3FF",
      neutralColor: "#63F5C8",
      shieldColor: "#FFD15C",
      damageDeltaColor: "#FFFFFF",
      healingColor: "#5CFF8D",
      missingBgColor: "#111014",
      tickAmount: 500,
      tickStyle: "full",
      hpValueMode: "always",
      showAllyHpValue: true,
      heroNameMode: "hero",
      damageWiggle: false,
      damageTrailSpeed: "fast",
      criticalPulse: "steady",
      showStaminaPips: true,
    },
  },
  {
    id: "minimal",
    label: "Minimal",
    detail: "Slim borderless bar, no ticks or shake.",
    config: {
      ...stockHpBarConfig(),
      enabled: true,
      shape: "flat",
      flatFill: true,
      widthPct: 96,
      heightPct: 82,
      borderPx: 0,
      borderColor: "#100F12",
      enemyColor: "#F05252",
      allyColor: "#EDE6DC",
      neutralColor: "#5FD6B2",
      shieldColor: "#F0B64B",
      damageDeltaColor: "#FFE88A",
      healingColor: "#6BE896",
      missingBgColor: "#1E1B1E",
      tickAmount: 0,
      tickStyle: "hidden",
      hpValueMode: "on_damage",
      showAllyHpValue: false,
      heroNameMode: "hidden",
      damageWiggle: false,
      damageTrailSpeed: "instant",
      criticalPulse: "off",
      showStaminaPips: false,
    },
  },
  {
    id: "colorblind-safe",
    label: "Colorblind safe",
    detail: "Vermilion enemies, sky-blue allies, bold outline.",
    config: {
      ...stockHpBarConfig(),
      enabled: true,
      shape: "rounded",
      flatFill: true,
      widthPct: 114,
      heightPct: 112,
      borderPx: 2,
      borderColor: "#0A0A0D",
      enemyColor: "#E85D04",
      allyColor: "#38B6FF",
      neutralColor: "#C77DFF",
      shieldColor: "#FFE14D",
      damageDeltaColor: "#FFFFFF",
      healingColor: "#9BF6FF",
      missingBgColor: "#141318",
      tickAmount: 250,
      tickStyle: "full",
      hpValueMode: "always",
      showAllyHpValue: true,
      heroNameMode: "hero",
      damageWiggle: false,
      damageTrailSpeed: "fast",
      criticalPulse: "steady",
      showStaminaPips: true,
    },
  },
];

export type ColorPalettePreset = {
  id: string;
  label: string;
  colors: Pick<
    DeadlockHpBarConfig,
    | "enemyColor"
    | "allyColor"
    | "neutralColor"
    | "shieldColor"
    | "damageDeltaColor"
    | "healingColor"
    | "missingBgColor"
  >;
};

export const HPBAR_COLOR_PALETTES: readonly ColorPalettePreset[] = [
  {
    id: "deadlock",
    label: "Deadlock",
    colors: {
      enemyColor: "#FD4949",
      allyColor: "#FFEFD7",
      neutralColor: "#5BEFB5",
      shieldColor: "#FCB43D",
      damageDeltaColor: "#FFE55B",
      healingColor: "#5FFF80",
      missingBgColor: "#181518",
    },
  },
  {
    id: "jade-coral",
    label: "Coral & jade",
    colors: {
      enemyColor: "#F24949",
      allyColor: "#6CD99A",
      neutralColor: "#5BEFB5",
      shieldColor: "#F5B841",
      damageDeltaColor: "#FFF07C",
      healingColor: "#59F287",
      missingBgColor: "#171518",
    },
  },
  {
    id: "deutan",
    label: "Red-green safe",
    colors: {
      enemyColor: "#E85D04",
      allyColor: "#38B6FF",
      neutralColor: "#C77DFF",
      shieldColor: "#FFE14D",
      damageDeltaColor: "#FFFFFF",
      healingColor: "#9BF6FF",
      missingBgColor: "#141318",
    },
  },
  {
    id: "tritan",
    label: "Blue-yellow safe",
    colors: {
      enemyColor: "#FF3B6B",
      allyColor: "#3CE0D0",
      neutralColor: "#F2E9E4",
      shieldColor: "#FFB703",
      damageDeltaColor: "#FFFFFF",
      healingColor: "#7BF1A8",
      missingBgColor: "#151419",
    },
  },
];

export const HPBAR_SHAPE_OPTIONS: readonly { value: DeadlockHpBarShape; label: string }[] = [
  { value: "stock", label: "Stock" },
  { value: "flat", label: "Flat" },
  { value: "beveled", label: "Beveled" },
  { value: "slanted", label: "Slanted" },
  { value: "rounded", label: "Rounded" },
];

export const HPBAR_TICK_AMOUNT_OPTIONS: readonly { value: number; label: string }[] = [
  { value: 0, label: "Off" },
  { value: 100, label: "100" },
  { value: 250, label: "250" },
  { value: 500, label: "500" },
  { value: 1000, label: "1000" },
];

export const HPBAR_TICK_STYLE_OPTIONS: readonly { value: DeadlockHpBarTickStyle; label: string }[] =
  [
    { value: "stock", label: "Stock" },
    { value: "full", label: "Full" },
    { value: "subtle", label: "Subtle" },
    { value: "hidden", label: "Hidden" },
  ];

export const HPBAR_VALUE_MODE_OPTIONS: readonly { value: DeadlockHpValueMode; label: string }[] = [
  { value: "on_damage", label: "On hit" },
  { value: "always", label: "Always" },
  { value: "hidden", label: "Hidden" },
];

export const HPBAR_NAME_MODE_OPTIONS: readonly { value: DeadlockHeroNameMode; label: string }[] = [
  { value: "player", label: "Player" },
  { value: "hero", label: "Hero" },
  { value: "hidden", label: "Hidden" },
];

export const HPBAR_TRAIL_SPEED_OPTIONS: readonly {
  value: DeadlockDamageTrailSpeed;
  label: string;
}[] = [
  { value: "stock", label: "Stock" },
  { value: "fast", label: "Fast" },
  { value: "instant", label: "Instant" },
];

export const HPBAR_CRITICAL_PULSE_OPTIONS: readonly {
  value: DeadlockCriticalPulse;
  label: string;
}[] = [
  { value: "stock", label: "Pulse" },
  { value: "steady", label: "Steady" },
  { value: "off", label: "Off" },
];

export function cloneHpBarConfig(config: DeadlockHpBarConfig): DeadlockHpBarConfig {
  return { ...config };
}

export function normalizeHexInput(raw: string): string | null {
  const trimmed = raw.trim();
  const hex = trimmed.startsWith("#") ? trimmed.slice(1) : trimmed;
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return null;
  return `#${hex.toUpperCase()}`;
}

export function hpBarConfigsEqual(a: DeadlockHpBarConfig, b: DeadlockHpBarConfig): boolean {
  if (!a.enabled && !b.enabled) return true;
  return (
    a.enabled === b.enabled &&
    a.shape === b.shape &&
    a.flatFill === b.flatFill &&
    a.widthPct === b.widthPct &&
    a.heightPct === b.heightPct &&
    a.borderPx === b.borderPx &&
    a.borderColor.toUpperCase() === b.borderColor.toUpperCase() &&
    a.enemyColor.toUpperCase() === b.enemyColor.toUpperCase() &&
    a.allyColor.toUpperCase() === b.allyColor.toUpperCase() &&
    a.neutralColor.toUpperCase() === b.neutralColor.toUpperCase() &&
    a.shieldColor.toUpperCase() === b.shieldColor.toUpperCase() &&
    a.damageDeltaColor.toUpperCase() === b.damageDeltaColor.toUpperCase() &&
    a.healingColor.toUpperCase() === b.healingColor.toUpperCase() &&
    a.missingBgColor.toUpperCase() === b.missingBgColor.toUpperCase() &&
    a.tickAmount === b.tickAmount &&
    a.tickStyle === b.tickStyle &&
    a.hpValueMode === b.hpValueMode &&
    a.showAllyHpValue === b.showAllyHpValue &&
    a.heroNameMode === b.heroNameMode &&
    a.damageWiggle === b.damageWiggle &&
    a.damageTrailSpeed === b.damageTrailSpeed &&
    a.criticalPulse === b.criticalPulse &&
    a.showStaminaPips === b.showStaminaPips
  );
}

export function matchingHpBarPresetId(config: DeadlockHpBarConfig): DeadlockHpBarPresetId | null {
  if (!config.enabled) return "stock";
  for (const preset of DEADLOCK_HPBAR_PRESETS) {
    if (hpBarConfigsEqual(config, preset.config)) {
      return preset.id;
    }
  }
  return null;
}

export function countHpBarGameinfoConvars(config: DeadlockHpBarConfig): number {
  if (!config.enabled) return 0;
  let count = 0;
  if (config.tickStyle === "hidden" || config.tickAmount === 0 || config.tickAmount !== 250) {
    count += 2;
  }
  if (config.damageTrailSpeed !== "stock") {
    count += 3;
  }
  if (config.heroNameMode !== "player") {
    count += 1;
  }
  if (config.hpValueMode === "hidden") {
    count += 2;
  }
  if (config.showAllyHpValue && config.hpValueMode !== "hidden") {
    count += 1;
  }
  if (config.criticalPulse === "off") {
    count += 1;
  }
  return count;
}

export function hpBarShapeLabel(shape: DeadlockHpBarShape): string {
  return HPBAR_SHAPE_OPTIONS.find((o) => o.value === shape)?.label ?? "Stock";
}

export function deadlockHpBarsSummary(
  config: DeadlockHpBarConfig,
  pakName?: string | null,
): string {
  if (!config.enabled) return "Stock";
  const presetId = matchingHpBarPresetId(config);
  const presetLabel =
    DEADLOCK_HPBAR_PRESETS.find((p) => p.id === presetId)?.label ?? hpBarShapeLabel(config.shape);
  const parts = [presetLabel];
  if (config.tickStyle === "hidden" || config.tickAmount === 0) {
    parts.push("No ticks");
  } else {
    parts.push(`${config.tickAmount} HP ticks`);
  }
  if (pakName) parts.push(pakName);
  return parts.join(" · ");
}

export function hpBarApplyStatus(
  draft: DeadlockHpBarConfig,
  saved: DeadlockHpBarConfig,
  outdated = false,
): string {
  if (hpBarConfigsEqual(draft, saved)) {
    if (outdated) return "This pack is out of date. Apply to rebuild it.";
    return draft.enabled ? "Active in this profile." : "Using stock Deadlock health bars.";
  }
  if (!draft.enabled) {
    return "Removes execs HP Bars pack and restores Valve defaults.";
  }
  const convarCount = countHpBarGameinfoConvars(draft);
  const shapeMasks = draft.shape === "beveled" || draft.shape === "slanted";
  const packDetail = shapeMasks
    ? "execs HP Bars pack (styles + shape masks)"
    : "execs HP Bars pack";
  if (convarCount === 0) {
    return `Writes ${packDetail}.`;
  }
  return `Writes ${packDetail} and ${convarCount} gameinfo.gi ${convarCount === 1 ? "ConVar" : "ConVars"}.`;
}

export type HpBarTickMark = {
  pct: number;
  major: boolean;
};

/** Compute normalized tick positions (0..100%) for a target's max HP pool. */
export function computeHpBarTicks(
  maxHp: number,
  tickAmount: number,
  tickStyle: DeadlockHpBarTickStyle,
): HpBarTickMark[] {
  if (tickStyle === "hidden" || tickAmount <= 0 || maxHp <= tickAmount) {
    return [];
  }
  const majorStep = Math.max(1000, tickAmount * 4);
  const marks: HpBarTickMark[] = [];
  for (let hp = tickAmount; hp < maxHp; hp += tickAmount) {
    const pct = (hp / maxHp) * 100;
    marks.push({
      pct,
      major: hp % majorStep === 0,
    });
    if (marks.length >= 48) break;
  }
  return marks;
}

/** CSS clip-path polygon matching the compiled Deadlock SVG silhouette. */
export function hpBarClipPath(shape: DeadlockHpBarShape): string | undefined {
  switch (shape) {
    case "stock":
      return "polygon(100% 0%, 99.8% 97%, 0.1% 97.8%, 0.1% 39.5%)";
    case "beveled":
      return "polygon(6% 0%, 100% 0%, 100% 75%, 94% 100%, 0% 100%, 0% 25%)";
    case "slanted":
      return "polygon(7.2% 0%, 100% 0%, 92.8% 100%, 0% 100%)";
    case "flat":
    case "rounded":
      return undefined;
  }
}

export function damageTrailDurationMs(speed: DeadlockDamageTrailSpeed): number {
  switch (speed) {
    case "stock":
      return 620;
    case "fast":
      return 260;
    case "instant":
      return 70;
  }
}

export type HpBarsOverlapState =
  | {
      kind: "hidden";
      winnerId: string;
      winnerName: string;
      winnerSlot: number;
      hpBarsSlot: number;
    }
  | {
      kind: "overriding";
      loserNames: string[];
      hpBarsSlot: number;
    };

/**
 * Inspect profile mod conflicts involving `execs HP Bars`.
 * Returns `"hidden"` if any mod sits ahead of `execs HP Bars` (preferring the
 * highest-priority winner so one reorder puts `execs HP Bars` above all of
 * them), or `"overriding"` when `execs HP Bars` already wins over another mod's
 * overhead health bars.
 */
export function classifyHpBarsOverlap(
  conflicts: readonly DeadlockModConflict[],
): HpBarsOverlapState | null {
  const losing = conflicts
    .filter((c) => c.loserId === EXECS_DEADLOCK_HPBARS_MOD_ID)
    .sort((a, b) => a.winnerSlot - b.winnerSlot);
  if (losing.length > 0) {
    const top = losing[0];
    return {
      kind: "hidden",
      winnerId: top.winnerId,
      winnerName: top.winnerName,
      winnerSlot: top.winnerSlot,
      hpBarsSlot: top.loserSlot,
    };
  }

  const winning = conflicts
    .filter((c) => c.winnerId === EXECS_DEADLOCK_HPBARS_MOD_ID)
    .sort((a, b) => a.loserSlot - b.loserSlot);
  if (winning.length > 0) {
    const seen = new Set<string>();
    const loserNames: string[] = [];
    for (const c of winning) {
      if (!seen.has(c.loserName)) {
        seen.add(c.loserName);
        loserNames.push(c.loserName);
      }
    }
    return {
      kind: "overriding",
      loserNames,
      hpBarsSlot: winning[0].winnerSlot,
    };
  }

  return null;
}

/** Reorder `modIds` so `modId` sits immediately before `targetId`. */
export function moveModAbove(modIds: readonly string[], modId: string, targetId: string): string[] {
  const fromIdx = modIds.indexOf(modId);
  const targetIdx = modIds.indexOf(targetId);
  if (fromIdx === -1 || targetIdx === -1 || fromIdx <= targetIdx) {
    return [...modIds];
  }
  const without = modIds.filter((id) => id !== modId);
  const insertAt = without.indexOf(targetId);
  without.splice(insertAt, 0, modId);
  return without;
}
