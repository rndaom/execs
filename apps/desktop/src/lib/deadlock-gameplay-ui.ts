import type { DeadlockGameplayConfig, DeadlockPerfConfig } from "./bridge";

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

/** What each setting is called in its panel or page, in search and by Undo. */
export const GAMEPLAY_NAMES: Record<DeadlockGameplayKey, string> = {
  mouseSensitivity: "Sensitivity",
  mouseSensitivityYScale: "Vertical sensitivity",
  mouseZoomSensitivityRatio: "Zoom sensitivity",
  invertY: "Invert look",
  cameraFov: "Field of view",
  reduceCameraShake: "Reduce camera shake",
  lightSensitivityMode: "Reduce flashing effects",
  zoomIsToggle: "Toggle zoom",
  crouchIsToggle: "Toggle crouch",
  cancelWithAbilityKey: "Ability key cancels",
  autoFire: "Auto-fire",
  autoMantleForward: "Auto-mantle",
  autoMantleBackward: "Auto-mantle backward",
  autoMantleInAir: "Auto-mantle in the air",
  altCastHoldMs: "Alternate cast hold",
  altCastDoubleTapMs: "Alternate cast double-tap",
  damageTextMode: "Damage numbers",
  heroNameMode: "Name above health bars",
  showHealthValue: "Health numbers",
  showAllyHealthValue: "Health numbers of allies",
  showUnitDistance: "Distance to units",
  speedometerEnabled: "Speedometer",
  quickbuyEnabled: "Quickbuy",
  quickbuyAutoBuy: "Auto-buy",
  autoQueueBuild: "Queue my build",
  shopFocusSearch: "Search when the shop opens",
  telemetryFpsShow: "FPS",
  telemetryPingShow: "Ping",
  telemetryNetShow: "Network problems",
  telemetryNetDetailed: "Packet loss and jitter",
  clampHudUltrawide: "Keep the HUD central on wide screens",
  streamingMode: "Streamer mode",
  muteUnfocused: "Mute in background",
  consoleEnabled: "Console",
};

/** What a name alone doesn't say. */
export const GAMEPLAY_HINTS: Partial<Record<DeadlockGameplayKey, string>> = {
  invertY: "Swaps looking up and down.",
  crouchIsToggle: "Press once to crouch and again to stand up.",
  cancelWithAbilityKey: "Press the key again to stop a channeled ability.",
  autoMantleForward: "Climbs ledges while you move forward.",
  autoMantleBackward: "Climbs ledges while you move backward.",
  autoMantleInAir: "Climbs ledges while you are in the air.",
  quickbuyAutoBuy: "Buys your queued items at the shop.",
  autoQueueBuild: "Queues the items of your build.",
  shopFocusSearch: "You can type right away when the shop opens.",
  muteUnfocused: "No sound while another window is in front.",
};

/** The settings the Camera panel has. */
export const CAMERA_KEYS = [
  "cameraFov",
  "reduceCameraShake",
  "lightSensitivityMode",
  "zoomIsToggle",
] as const satisfies readonly DeadlockGameplayKey[];

/** The settings the HUD panel has, beside the health bars they belong to. */
export const HP_BAR_KEYS = [
  "heroNameMode",
  "showHealthValue",
  "showAllyHealthValue",
] as const satisfies readonly DeadlockGameplayKey[];

export const ASPECT_NAME = "Aspect ratio";
export const CAMERA_SETTINGS: readonly string[] = [
  ...CAMERA_KEYS.map((key) => GAMEPLAY_NAMES[key]),
  ASPECT_NAME,
];
export const PAGE_KEYS: readonly DeadlockGameplayKey[] = DEADLOCK_GAMEPLAY_KEYS.filter(
  (key) => !([...CAMERA_KEYS, ...HP_BAR_KEYS] as readonly DeadlockGameplayKey[]).includes(key),
);
/** What the page always has; the others show once the profile changed them. */
export const PAGE_MAIN_KEYS = [
  "mouseSensitivity",
  "mouseZoomSensitivityRatio",
  "invertY",
  "crouchIsToggle",
  "autoMantleForward",
  "autoFire",
  "cancelWithAbilityKey",
  "quickbuyAutoBuy",
  "autoQueueBuild",
  "damageTextMode",
  "telemetryFpsShow",
  "telemetryPingShow",
  "muteUnfocused",
  "consoleEnabled",
] as const satisfies readonly DeadlockGameplayKey[];
export const GAMEPLAY_SETTINGS: readonly string[] = PAGE_MAIN_KEYS.map(
  (key) => GAMEPLAY_NAMES[key],
);

/** Other words the settings are searched by, such as their console commands. */
export const GAMEPLAY_WORDS: Readonly<Record<string, string>> = {
  [ASPECT_NAME]: "fov wide stretched r_aspectratio",
  [GAMEPLAY_NAMES.cameraFov]: "fov citadel_camera_hero_fov",
  [GAMEPLAY_NAMES.reduceCameraShake]: "citadel_reduce_camera_shake",
  [GAMEPLAY_NAMES.lightSensitivityMode]: "epilepsy photosensitive r_light_sensitivity_mode",
  [GAMEPLAY_NAMES.zoomIsToggle]: "aim hold cl_citadel_zoom_is_toggle",
  [GAMEPLAY_NAMES.mouseSensitivity]: "aim sens sensitivity",
  [GAMEPLAY_NAMES.mouseSensitivityYScale]: "aim y-axis sensitivity_y_scale",
  [GAMEPLAY_NAMES.mouseZoomSensitivityRatio]: "aim zoom_sensitivity_ratio",
  [GAMEPLAY_NAMES.invertY]: "y-axis up down citadel_camera_pitch_inverted",
  [GAMEPLAY_NAMES.crouchIsToggle]: "hold duck option_duck_method",
  [GAMEPLAY_NAMES.autoFire]: "shoot cl_citadel_auto_fire",
  [GAMEPLAY_NAMES.autoMantleForward]: "forward climb ledge cl_citadel_auto_mantle_forward",
  [GAMEPLAY_NAMES.autoMantleBackward]: "climb ledge cl_citadel_auto_mantle_backward",
  [GAMEPLAY_NAMES.autoMantleInAir]: "climb ledge cl_citadel_auto_mantle_in_air",
  [GAMEPLAY_NAMES.altCastHoldMs]: "alternate cast alt cl_citadel_ability_alt_cast_hold_time",
  [GAMEPLAY_NAMES.altCastDoubleTapMs]: "alternate cast alt self",
  [GAMEPLAY_NAMES.damageTextMode]: "citadel_damage_text_cumulative_mode",
  [GAMEPLAY_NAMES.showUnitDistance]: "range meters",
  [GAMEPLAY_NAMES.speedometerEnabled]: "speed movement speedometer_ui_enable",
  [GAMEPLAY_NAMES.quickbuyEnabled]: "shop items citadel_quickbuy_enable",
  [GAMEPLAY_NAMES.quickbuyAutoBuy]: "queued items shop citadel_quickbuy_auto_buy_default",
  [GAMEPLAY_NAMES.autoQueueBuild]: "items shop quickbuy citadel_auto_queue_build",
  [GAMEPLAY_NAMES.shopFocusSearch]: "citadel_shop_open_focus_search",
  [GAMEPLAY_NAMES.telemetryFpsShow]: "frame time counter net_graph cl_hud_telemetry_frametime_show",
  [GAMEPLAY_NAMES.telemetryPingShow]: "latency net_graph cl_hud_telemetry_ping_show",
  [GAMEPLAY_NAMES.telemetryNetShow]: "lag net_graph cl_hud_telemetry_net_misdelivery_show",
  [GAMEPLAY_NAMES.telemetryNetDetailed]: "net_graph cl_hud_telemetry_net_detailed",
  [GAMEPLAY_NAMES.clampHudUltrawide]: "ultrawide 21:9 clamp",
  [GAMEPLAY_NAMES.streamingMode]: "stream names citadel_streaming_mode_enabled",
  [GAMEPLAY_NAMES.muteUnfocused]: "sound alt-tab snd_mute_losefocus",
  [GAMEPLAY_NAMES.consoleEnabled]: "developer con_enable",
};

/** What Undo calls the change from one to the other. */
export function gameplayChange(
  before: DeadlockGameplayConfig,
  after: DeadlockGameplayConfig,
): string {
  const changed = DEADLOCK_GAMEPLAY_KEYS.filter((key) => before[key] !== after[key]);
  return changed.length === 1 ? GAMEPLAY_NAMES[changed[0]] : "Gameplay changes";
}

/** The camera as the game has it, for the scene. An `aspect` of 0 is the screen's own. */
export function cameraOf(
  gameplay: DeadlockGameplayConfig,
  performance: DeadlockPerfConfig,
  live: DeadlockGameplayConfig,
): { fov: number; aspect: number } {
  return {
    fov: effectiveGameplayValue(gameplay, live, "cameraFov"),
    aspect: performance.overrides.aspectRatio ?? 0,
  };
}
