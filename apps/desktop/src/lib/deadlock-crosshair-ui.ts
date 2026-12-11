import aaAfter from "../assets/deadlock-previews/aa-after.webp";
import fovWide from "../assets/deadlock-previews/fov-wide.webp";
import postbloomBefore from "../assets/deadlock-previews/postbloom-before.webp";
import type { DeadlockCrosshairConfig, DeadlockCrosshairStatus } from "./bridge";
import { normalizeHexInput } from "./deadlock-hpbars-ui";

export const DEADLOCK_CROSSHAIR_LIMITS = {
  pipWidth: { min: 0, max: 20 },
  pipHeight: { min: 0, max: 40 },
  pipGap: { min: -10, max: 25 },
  opacityPct: { min: 0, max: 100 },
  outlineBorder: { min: 0, max: 10 },
  outlineGap: { min: 0, max: 10 },
  dotSize: { min: 0, max: 20 },
  hitMarkerDurationMs: { min: 0, max: 500 },
} as const;

export const DEFAULT_DEADLOCK_HITMARKER_MS = 100;

export type DeadlockCrosshairTab = "presets" | "lines" | "dot";
export type CrosshairBackdropId = "bright" | "dark" | "busy" | "neutral";
export type CrosshairPreviewZoom = 1 | 2;

export type CrosshairBackdrop = {
  id: CrosshairBackdropId;
  label: string;
  imageSrc?: string;
  objectPosition?: string;
};

export const CROSSHAIR_STAGE_BACKDROPS: readonly CrosshairBackdrop[] = [
  {
    id: "bright",
    label: "Bright lane",
    imageSrc: aaAfter,
    objectPosition: "52% 40%",
  },
  {
    id: "dark",
    label: "Dark alley",
    imageSrc: fovWide,
    objectPosition: "50% 48%",
  },
  {
    id: "busy",
    label: "Busy fight",
    imageSrc: postbloomBefore,
    objectPosition: "56% 50%",
  },
  {
    id: "neutral",
    label: "Neutral",
  },
];

export const CROSSHAIR_FILL_SWATCHES = [
  "#FFFFFF",
  "#3CFF6E",
  "#3CF2FF",
  "#FFE44D",
  "#FF4FD8",
  "#FF4B4B",
] as const;

export const CROSSHAIR_OUTLINE_SWATCHES = ["#000000", "#141316", "#2B2830", "#FFFFFF"] as const;

export function stockDeadlockCrosshairConfig(): DeadlockCrosshairConfig {
  return {
    enabled: false,
    themed: false,
    pipGapStatic: false,
    pipGapCollapse: false,
    pipWidth: 2,
    pipHeight: 16,
    pipGap: 4,
    pipOpacityPct: 50,
    pipOutlineBorder: 1,
    pipOutlineGap: 0,
    pipOutlineOpacityPct: 70,
    dotSize: 4,
    dotOpacityPct: 70,
    dotOutlineBorder: 2,
    dotOutlineGap: 0,
    dotOutlineOpacityPct: 70,
    color: "#FFFFFF",
    outlineColor: "#000000",
    hitMarkerDurationMs: DEFAULT_DEADLOCK_HITMARKER_MS,
  };
}

export type DeadlockCrosshairPresetId =
  | "stock"
  | "static-cross"
  | "green-dot"
  | "pro-hybrid"
  | "high-contrast";

export type DeadlockCrosshairPreset = {
  id: DeadlockCrosshairPresetId;
  label: string;
  detail: string;
  config: DeadlockCrosshairConfig;
};

export const DEADLOCK_CROSSHAIR_PRESETS: readonly DeadlockCrosshairPreset[] = [
  {
    id: "stock",
    label: "Stock",
    detail: "Valve defaults. Restores your original reticle.",
    config: stockDeadlockCrosshairConfig(),
  },
  {
    id: "static-cross",
    label: "Static cross",
    detail: "Crisp cyan cross, zero spread bloom, no center dot.",
    config: {
      ...stockDeadlockCrosshairConfig(),
      enabled: true,
      pipGapStatic: true,
      pipGapCollapse: true,
      pipWidth: 2,
      pipHeight: 8,
      pipGap: 2,
      pipOpacityPct: 100,
      pipOutlineBorder: 1,
      pipOutlineGap: 0,
      pipOutlineOpacityPct: 90,
      dotSize: 0,
      dotOpacityPct: 0,
      dotOutlineBorder: 0,
      color: "#3CF2FF",
      outlineColor: "#000000",
      hitMarkerDurationMs: DEFAULT_DEADLOCK_HITMARKER_MS,
    },
  },
  {
    id: "green-dot",
    label: "Green dot",
    detail: "High-visibility neon dot with a crisp dark border.",
    config: {
      ...stockDeadlockCrosshairConfig(),
      enabled: true,
      pipGapStatic: true,
      pipGapCollapse: true,
      pipWidth: 0,
      pipHeight: 0,
      pipGap: 0,
      pipOpacityPct: 0,
      pipOutlineBorder: 0,
      pipOutlineOpacityPct: 0,
      dotSize: 5,
      dotOpacityPct: 100,
      dotOutlineBorder: 2,
      dotOutlineGap: 0,
      dotOutlineOpacityPct: 95,
      color: "#3CFF6E",
      outlineColor: "#000000",
      hitMarkerDurationMs: DEFAULT_DEADLOCK_HITMARKER_MS,
    },
  },
  {
    id: "pro-hybrid",
    label: "Compact hybrid",
    detail: "Tight static green cross + fine dot, hitmarker off.",
    config: {
      ...stockDeadlockCrosshairConfig(),
      enabled: true,
      pipGapStatic: true,
      pipGapCollapse: true,
      pipWidth: 2,
      pipHeight: 6,
      pipGap: 3,
      pipOpacityPct: 90,
      pipOutlineBorder: 1,
      pipOutlineGap: 0,
      pipOutlineOpacityPct: 85,
      dotSize: 2,
      dotOpacityPct: 100,
      dotOutlineBorder: 1,
      dotOutlineGap: 0,
      dotOutlineOpacityPct: 85,
      color: "#00FF9C",
      outlineColor: "#000000",
      hitMarkerDurationMs: 0,
    },
  },
  {
    id: "high-contrast",
    label: "High contrast",
    detail: "Bold magenta lines and thick frame for loud fights.",
    config: {
      ...stockDeadlockCrosshairConfig(),
      enabled: true,
      pipGapStatic: true,
      pipGapCollapse: true,
      pipWidth: 3,
      pipHeight: 11,
      pipGap: 4,
      pipOpacityPct: 100,
      pipOutlineBorder: 2,
      pipOutlineGap: 0,
      pipOutlineOpacityPct: 100,
      dotSize: 3,
      dotOpacityPct: 100,
      dotOutlineBorder: 2,
      dotOutlineGap: 0,
      dotOutlineOpacityPct: 100,
      color: "#FF4FD8",
      outlineColor: "#000000",
      hitMarkerDurationMs: DEFAULT_DEADLOCK_HITMARKER_MS,
    },
  },
];

export function cloneDeadlockCrosshairConfig(
  config: DeadlockCrosshairConfig,
): DeadlockCrosshairConfig {
  return { ...config };
}

function clampInt(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function clampDeadlockCrosshairConfig(
  config: DeadlockCrosshairConfig,
): DeadlockCrosshairConfig {
  const L = DEADLOCK_CROSSHAIR_LIMITS;
  return {
    enabled: Boolean(config.enabled),
    themed: Boolean(config.themed),
    pipGapStatic: Boolean(config.pipGapStatic),
    pipGapCollapse: Boolean(config.pipGapCollapse),
    pipWidth: clampInt(config.pipWidth, L.pipWidth.min, L.pipWidth.max),
    pipHeight: clampInt(config.pipHeight, L.pipHeight.min, L.pipHeight.max),
    pipGap: clampInt(config.pipGap, L.pipGap.min, L.pipGap.max),
    pipOpacityPct: clampInt(config.pipOpacityPct, L.opacityPct.min, L.opacityPct.max),
    pipOutlineBorder: clampInt(config.pipOutlineBorder, L.outlineBorder.min, L.outlineBorder.max),
    pipOutlineGap: clampInt(config.pipOutlineGap, L.outlineGap.min, L.outlineGap.max),
    pipOutlineOpacityPct: clampInt(config.pipOutlineOpacityPct, L.opacityPct.min, L.opacityPct.max),
    dotSize: clampInt(config.dotSize, L.dotSize.min, L.dotSize.max),
    dotOpacityPct: clampInt(config.dotOpacityPct, L.opacityPct.min, L.opacityPct.max),
    dotOutlineBorder: clampInt(config.dotOutlineBorder, L.outlineBorder.min, L.outlineBorder.max),
    dotOutlineGap: clampInt(config.dotOutlineGap, L.outlineGap.min, L.outlineGap.max),
    dotOutlineOpacityPct: clampInt(config.dotOutlineOpacityPct, L.opacityPct.min, L.opacityPct.max),
    color: normalizeHexInput(config.color) ?? "#FFFFFF",
    outlineColor: normalizeHexInput(config.outlineColor) ?? "#000000",
    hitMarkerDurationMs: clampInt(
      config.hitMarkerDurationMs,
      L.hitMarkerDurationMs.min,
      L.hitMarkerDurationMs.max,
    ),
  };
}

export function deadlockCrosshairConfigsEqual(
  a: DeadlockCrosshairConfig,
  b: DeadlockCrosshairConfig,
): boolean {
  return (
    a.enabled === b.enabled &&
    a.themed === b.themed &&
    a.pipGapStatic === b.pipGapStatic &&
    a.pipGapCollapse === b.pipGapCollapse &&
    a.pipWidth === b.pipWidth &&
    a.pipHeight === b.pipHeight &&
    a.pipGap === b.pipGap &&
    a.pipOpacityPct === b.pipOpacityPct &&
    a.pipOutlineBorder === b.pipOutlineBorder &&
    a.pipOutlineGap === b.pipOutlineGap &&
    a.pipOutlineOpacityPct === b.pipOutlineOpacityPct &&
    a.dotSize === b.dotSize &&
    a.dotOpacityPct === b.dotOpacityPct &&
    a.dotOutlineBorder === b.dotOutlineBorder &&
    a.dotOutlineGap === b.dotOutlineGap &&
    a.dotOutlineOpacityPct === b.dotOutlineOpacityPct &&
    a.color.toUpperCase() === b.color.toUpperCase() &&
    a.outlineColor.toUpperCase() === b.outlineColor.toUpperCase() &&
    a.hitMarkerDurationMs === b.hitMarkerDurationMs
  );
}

export function matchingCrosshairPresetId(
  config: DeadlockCrosshairConfig,
): DeadlockCrosshairPresetId | null {
  for (const preset of DEADLOCK_CROSSHAIR_PRESETS) {
    if (deadlockCrosshairConfigsEqual(config, preset.config)) {
      return preset.id;
    }
  }
  return null;
}

export function deadlockCrosshairSummary(config: DeadlockCrosshairConfig): string {
  if (!config.enabled) return "Stock";
  const presetId = matchingCrosshairPresetId(config);
  const presetLabel = DEADLOCK_CROSSHAIR_PRESETS.find((p) => p.id === presetId)?.label;
  const parts: string[] = [];
  if (presetLabel) {
    parts.push(presetLabel);
  } else if (config.pipOpacityPct === 0 || config.pipWidth === 0 || config.pipHeight === 0) {
    parts.push(`Dot ${config.dotSize}px`);
  } else {
    parts.push(`${config.pipWidth}×${config.pipHeight} gap ${config.pipGap}`);
  }
  parts.push(config.pipGapStatic ? "Static" : "Dynamic");
  if (config.hitMarkerDurationMs === 0) {
    parts.push("No hitmarker");
  }
  return parts.join(" · ");
}

export function deadlockCrosshairApplyStatus(
  draft: DeadlockCrosshairConfig,
  saved: DeadlockCrosshairConfig,
  status: DeadlockCrosshairStatus,
): string {
  if (deadlockCrosshairConfigsEqual(draft, saved)) {
    return draft.enabled ? "Active in this profile." : "Using stock Deadlock reticle.";
  }
  if (!draft.enabled) {
    return "Restores your original citadel_hero_settings.lst reticle and default hitmarker.";
  }
  if (!status.heroSettingsFound) {
    return "Saves to this profile. Launch Deadlock once on this Steam account to write live reticle files.";
  }
  if (draft.hitMarkerDurationMs !== DEFAULT_DEADLOCK_HITMARKER_MS) {
    return "Patches citadel_hero_settings.lst and machine_convars.vcfg (hitmarker).";
  }
  return "Patches citadel_hero_settings.lst in place.";
}

// ---------------------------------------------------------------------------
// Share code & pasted config / console command importer
// ---------------------------------------------------------------------------

function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number) => clampInt(v, 0, 255).toString(16).padStart(2, "0").toUpperCase();
  return `#${c(r)}${c(g)}${c(b)}`;
}

function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = (normalizeHexInput(hex) ?? "#FFFFFF").slice(1);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

/**
 * Compact shareable code for a Deadlock crosshair configuration.
 * Format: `DLX1:<th/st/co>:<pw>,<ph>,<pg>,<po>,<pob>,<pog>,<poo>:<ds>,<do>,<dob>,<dog>,<doo>:<HEX>:<OUTLINEHEX>:<hmMs>`
 */
export function encodeDeadlockCrosshairCode(config: DeadlockCrosshairConfig): string {
  const c = clampDeadlockCrosshairConfig(config);
  const flags = `${c.themed ? 1 : 0}${c.pipGapStatic ? 1 : 0}${c.pipGapCollapse ? 1 : 0}`;
  const lines = [
    c.pipWidth,
    c.pipHeight,
    c.pipGap,
    c.pipOpacityPct,
    c.pipOutlineBorder,
    c.pipOutlineGap,
    c.pipOutlineOpacityPct,
  ].join(",");
  const dot = [
    c.dotSize,
    c.dotOpacityPct,
    c.dotOutlineBorder,
    c.dotOutlineGap,
    c.dotOutlineOpacityPct,
  ].join(",");
  return `DLX1:${flags}:${lines}:${dot}:${c.color.slice(1)}:${c.outlineColor.slice(1)}:${c.hitMarkerDurationMs}`;
}

function parseRatioToPct(raw: string): number | null {
  const num = Number.parseFloat(raw);
  if (!Number.isFinite(num)) return null;
  if (num <= 1) return clampInt(num * 100, 0, 100);
  return clampInt(num, 0, 100);
}

function parseBoolToken(raw: string): boolean | null {
  const low = raw.trim().toLowerCase();
  if (low === "true" || low === "1") return true;
  if (low === "false" || low === "0") return false;
  return null;
}

/**
 * Parse a `DLX1:` share code, pasted `citadel_hero_settings.lst` `crosshair_*`
 * lines, or pasted `citadel_crosshair_*` console commands into a normalized
 * `DeadlockCrosshairConfig`. Returns `null` when nothing valid is recognized.
 */
export function parseDeadlockCrosshairInput(raw: string): DeadlockCrosshairConfig | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("DLX1:")) {
    const parts = trimmed.split(":");
    if (parts.length !== 7) return null;
    const [, flags, linesPart, dotPart, colorHex, outlineHex, hmRaw] = parts;
    if (!/^[01]{3}$/.test(flags)) return null;
    const lines = linesPart.split(",").map((s) => Number(s));
    const dot = dotPart.split(",").map((s) => Number(s));
    const hm = Number(hmRaw);
    if (
      lines.length !== 7 ||
      dot.length !== 5 ||
      lines.some((n) => !Number.isFinite(n)) ||
      dot.some((n) => !Number.isFinite(n)) ||
      !Number.isFinite(hm)
    ) {
      return null;
    }
    const fill = normalizeHexInput(`#${colorHex}`);
    const outline = normalizeHexInput(`#${outlineHex}`);
    if (!fill || !outline) return null;

    return clampDeadlockCrosshairConfig({
      enabled: true,
      themed: flags[0] === "1",
      pipGapStatic: flags[1] === "1",
      pipGapCollapse: flags[2] === "1",
      pipWidth: lines[0],
      pipHeight: lines[1],
      pipGap: lines[2],
      pipOpacityPct: lines[3],
      pipOutlineBorder: lines[4],
      pipOutlineGap: lines[5],
      pipOutlineOpacityPct: lines[6],
      dotSize: dot[0],
      dotOpacityPct: dot[1],
      dotOutlineBorder: dot[2],
      dotOutlineGap: dot[3],
      dotOutlineOpacityPct: dot[4],
      color: fill,
      outlineColor: outline,
      hitMarkerDurationMs: hm,
    });
  }

  // Fallback parser for pasted `citadel_hero_settings.lst` or console convars.
  const next = { ...stockDeadlockCrosshairConfig(), enabled: true };
  const [cr, cg, cb] = hexToRgbTuple(next.color);
  const [or, og, ob] = hexToRgbTuple(next.outlineColor);
  let fillRgb: [number, number, number] = [cr, cg, cb];
  let outRgb: [number, number, number] = [or, og, ob];
  let matched = 0;

  const pattern =
    /\b(?:citadel_)?(crosshair_[a-z0-9_]+)\s*(?:=|\s)\s*"?(-?[0-9]+(?:\.[0-9]+)?|true|false)"?/gi;
  for (const m of trimmed.matchAll(pattern)) {
    const key = m[1].toLowerCase();
    const val = m[2];
    const num = Number.parseFloat(val);
    switch (key) {
      case "crosshair_themed": {
        const b = parseBoolToken(val);
        if (b !== null) {
          next.themed = b;
          matched += 1;
        }
        break;
      }
      case "crosshair_disable_hero_specific_crosshairs": {
        const b = parseBoolToken(val);
        if (b !== null) {
          next.themed = !b;
          matched += 1;
        }
        break;
      }
      case "crosshair_pip_gap_static": {
        const b = parseBoolToken(val);
        if (b !== null) {
          next.pipGapStatic = b;
          matched += 1;
        }
        break;
      }
      case "crosshair_pip_gap_collapse": {
        const b = parseBoolToken(val);
        if (b !== null) {
          next.pipGapCollapse = b;
          matched += 1;
        }
        break;
      }
      case "crosshair_pip_width":
        if (Number.isFinite(num)) {
          next.pipWidth = num;
          matched += 1;
        }
        break;
      case "crosshair_pip_height":
        if (Number.isFinite(num)) {
          next.pipHeight = num;
          matched += 1;
        }
        break;
      case "crosshair_pip_gap":
        if (Number.isFinite(num)) {
          next.pipGap = num;
          matched += 1;
        }
        break;
      case "crosshair_pip_opacity": {
        const pct = parseRatioToPct(val);
        if (pct !== null) {
          next.pipOpacityPct = pct;
          matched += 1;
        }
        break;
      }
      case "crosshair_pip_outline_border":
        if (Number.isFinite(num)) {
          next.pipOutlineBorder = num;
          matched += 1;
        }
        break;
      case "crosshair_pip_outline_gap":
        if (Number.isFinite(num)) {
          next.pipOutlineGap = num;
          matched += 1;
        }
        break;
      case "crosshair_pip_outline_opacity": {
        const pct = parseRatioToPct(val);
        if (pct !== null) {
          next.pipOutlineOpacityPct = pct;
          matched += 1;
        }
        break;
      }
      case "crosshair_dot_size":
        if (Number.isFinite(num)) {
          next.dotSize = num;
          matched += 1;
        }
        break;
      case "crosshair_dot_opacity": {
        const pct = parseRatioToPct(val);
        if (pct !== null) {
          next.dotOpacityPct = pct;
          matched += 1;
        }
        break;
      }
      case "crosshair_dot_outline_border":
        if (Number.isFinite(num)) {
          next.dotOutlineBorder = num;
          matched += 1;
        }
        break;
      case "crosshair_dot_outline_gap":
        if (Number.isFinite(num)) {
          next.dotOutlineGap = num;
          matched += 1;
        }
        break;
      case "crosshair_dot_outline_opacity": {
        const pct = parseRatioToPct(val);
        if (pct !== null) {
          next.dotOutlineOpacityPct = pct;
          matched += 1;
        }
        break;
      }
      case "crosshair_color_r":
        if (Number.isFinite(num)) {
          fillRgb = [num, fillRgb[1], fillRgb[2]];
          matched += 1;
        }
        break;
      case "crosshair_color_g":
        if (Number.isFinite(num)) {
          fillRgb = [fillRgb[0], num, fillRgb[2]];
          matched += 1;
        }
        break;
      case "crosshair_color_b":
        if (Number.isFinite(num)) {
          fillRgb = [fillRgb[0], fillRgb[1], num];
          matched += 1;
        }
        break;
      case "crosshair_outline_color_r":
        if (Number.isFinite(num)) {
          outRgb = [num, outRgb[1], outRgb[2]];
          matched += 1;
        }
        break;
      case "crosshair_outline_color_g":
        if (Number.isFinite(num)) {
          outRgb = [outRgb[0], num, outRgb[2]];
          matched += 1;
        }
        break;
      case "crosshair_outline_color_b":
        if (Number.isFinite(num)) {
          outRgb = [outRgb[0], outRgb[1], num];
          matched += 1;
        }
        break;
      case "crosshair_hit_marker_duration":
        if (Number.isFinite(num)) {
          next.hitMarkerDurationMs = Math.round(num * 1000);
          matched += 1;
        }
        break;
    }
  }

  if (matched === 0) return null;
  next.color = rgbToHex(fillRgb[0], fillRgb[1], fillRgb[2]);
  next.outlineColor = rgbToHex(outRgb[0], outRgb[1], outRgb[2]);
  return clampDeadlockCrosshairConfig(next);
}
