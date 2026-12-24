import type { DeadlockGameplayConfig } from "./bridge";

export type DeadlockGameplayKey = keyof DeadlockGameplayConfig;

export const DEADLOCK_GAMEPLAY_KEYS: readonly DeadlockGameplayKey[] = [
  "mouseSensitivity",
  "mouseSensitivityYScale",
  "mouseZoomSensitivityRatio",
  "invertY",
  "cameraFov",
  "reduceCameraShake",
  "lightSensitivityMode",
  "zoomIsToggle",
  "crouchIsToggle",
  "cancelWithAbilityKey",
  "autoFire",
  "autoMantleForward",
  "autoMantleBackward",
  "autoMantleInAir",
  "altCastHoldMs",
  "altCastDoubleTapMs",
  "damageTextMode",
  "heroNameMode",
  "showHealthValue",
  "showAllyHealthValue",
  "showUnitDistance",
  "speedometerEnabled",
  "quickbuyEnabled",
  "quickbuyAutoBuy",
  "autoQueueBuild",
  "shopFocusSearch",
  "telemetryFpsShow",
  "telemetryPingShow",
  "telemetryNetShow",
  "telemetryNetDetailed",
  "clampHudUltrawide",
  "streamingMode",
  "muteUnfocused",
  "consoleEnabled",
] as const;

export const DEADLOCK_GAMEPLAY_DEFAULTS: Required<DeadlockGameplayConfig> = {
  mouseSensitivity: 1.25,
  mouseSensitivityYScale: 1,
  mouseZoomSensitivityRatio: 1,
  invertY: false,
  cameraFov: 90,
  reduceCameraShake: false,
  lightSensitivityMode: false,
  zoomIsToggle: false,
  crouchIsToggle: false,
  cancelWithAbilityKey: false,
  autoFire: false,
  autoMantleForward: false,
  autoMantleBackward: false,
  autoMantleInAir: false,
  altCastHoldMs: 150,
  altCastDoubleTapMs: 200,
  damageTextMode: 0,
  heroNameMode: 0,
  showHealthValue: true,
  showAllyHealthValue: false,
  showUnitDistance: true,
  speedometerEnabled: false,
  quickbuyEnabled: true,
  quickbuyAutoBuy: false,
  autoQueueBuild: false,
  shopFocusSearch: false,
  telemetryFpsShow: 1,
  telemetryPingShow: 1,
  telemetryNetShow: 1,
  telemetryNetDetailed: false,
  clampHudUltrawide: true,
  streamingMode: false,
  muteUnfocused: true,
  consoleEnabled: false,
};

export const DEADLOCK_SENSITIVITY_MIN = 0.05;
export const DEADLOCK_SENSITIVITY_MAX = 20;
export const DEADLOCK_SENSITIVITY_RATIO_MIN = 0.1;
export const DEADLOCK_SENSITIVITY_RATIO_MAX = 4;
export const DEADLOCK_CAMERA_FOV_MIN = 70;
export const DEADLOCK_CAMERA_FOV_MAX = 110;
export const DEADLOCK_ALT_CAST_MS_MIN = 50;
export const DEADLOCK_ALT_CAST_MS_MAX = 1000;

export const DAMAGE_TEXT_MODE_OPTIONS = [
  { value: 0, label: "Per hit" },
  { value: 1, label: "Running total" },
  { value: 2, label: "End total" },
] as const;

export const HERO_NAME_MODE_OPTIONS = [
  { value: 0, label: "Player name" },
  { value: 1, label: "Hero name" },
  { value: 2, label: "Hidden" },
] as const;

export const TELEMETRY_SHOW_OPTIONS = [
  { value: 0, label: "Never" },
  { value: 1, label: "If poor" },
  { value: 2, label: "Always" },
] as const;

export function emptyDeadlockGameplayConfig(): DeadlockGameplayConfig {
  return {};
}

export function cloneDeadlockGameplayConfig(
  config: DeadlockGameplayConfig,
): DeadlockGameplayConfig {
  const out: DeadlockGameplayConfig = {};
  for (const key of DEADLOCK_GAMEPLAY_KEYS) {
    const val = config[key];
    if (val !== undefined) {
      (out as Record<string, unknown>)[key] = val;
    }
  }
  return out;
}

export function countManagedGameplayFields(config: DeadlockGameplayConfig): number {
  let count = 0;
  for (const key of DEADLOCK_GAMEPLAY_KEYS) {
    if (config[key] !== undefined) count += 1;
  }
  return count;
}

export function serializeDeadlockGameplayConfig(config: DeadlockGameplayConfig): string {
  return JSON.stringify(cloneDeadlockGameplayConfig(config));
}

export function deadlockGameplayConfigsEqual(
  a: DeadlockGameplayConfig,
  b: DeadlockGameplayConfig,
): boolean {
  for (const key of DEADLOCK_GAMEPLAY_KEYS) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

export function effectiveGameplayValue<K extends DeadlockGameplayKey>(
  draft: DeadlockGameplayConfig,
  live: DeadlockGameplayConfig,
  key: K,
): Required<DeadlockGameplayConfig>[K] {
  const overrideVal = draft[key];
  if (overrideVal !== undefined) return overrideVal as Required<DeadlockGameplayConfig>[K];
  const liveVal = live[key];
  if (liveVal !== undefined) return liveVal as Required<DeadlockGameplayConfig>[K];
  return DEADLOCK_GAMEPLAY_DEFAULTS[key];
}

export function clearGameplayField<K extends DeadlockGameplayKey>(
  config: DeadlockGameplayConfig,
  key: K,
): DeadlockGameplayConfig {
  const next = cloneDeadlockGameplayConfig(config);
  delete next[key];
  return next;
}

export function setGameplayField<K extends DeadlockGameplayKey>(
  config: DeadlockGameplayConfig,
  key: K,
  value: Required<DeadlockGameplayConfig>[K],
): DeadlockGameplayConfig {
  const next = cloneDeadlockGameplayConfig(config);
  (next as Record<string, unknown>)[key] = value;
  return next;
}

export function parseBoundedFloat(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  const clamped = Math.min(max, Math.max(min, parsed));
  return Math.round(clamped * 10000) / 10000;
}

export function formatGameplayFloat(value: number): string {
  const rounded = Math.round(value * 10000) / 10000;
  return String(rounded);
}
