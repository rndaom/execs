import aaAfter from "../assets/deadlock-previews/aa-after.webp";
import aaBefore from "../assets/deadlock-previews/aa-before.webp";
import clothAfter from "../assets/deadlock-previews/cloth-after.webm";
import clothAfterPoster from "../assets/deadlock-previews/cloth-after-poster.webp";
import clothBefore from "../assets/deadlock-previews/cloth-before.webm";
import clothBeforePoster from "../assets/deadlock-previews/cloth-before-poster.webp";
import mipAfter from "../assets/deadlock-previews/mip-after.webp";
import mipBefore from "../assets/deadlock-previews/mip-before.webp";
import postbloomAfter from "../assets/deadlock-previews/postbloom-after.webp";
import postbloomBefore from "../assets/deadlock-previews/postbloom-before.webp";
import renderscaleAfter from "../assets/deadlock-previews/renderscale-after.webp";
import renderscaleBefore from "../assets/deadlock-previews/renderscale-before.webp";
import shadowAfter from "../assets/deadlock-previews/shadow-after.webp";
import shadowBefore from "../assets/deadlock-previews/shadow-before.webp";
import ssaoAfter from "../assets/deadlock-previews/ssao-after.webp";
import ssaoBefore from "../assets/deadlock-previews/ssao-before.webp";
import type { BeforeAfterMedia } from "../components/ui/BeforeAfterPreview";
import type {
  DeadlockParticlePruning,
  DeadlockPerfConfig,
  DeadlockPerfModsConfig,
  DeadlockPerfOverrides,
  DeadlockPerfPreset,
} from "./bridge";

export const HEALTH_BAR_TICKS_OFF = 1_000_000;

const DEFAULT_PERF_MODS: DeadlockPerfModsConfig = {
  soundUpdateCap: false,
  particlePruning: "off",
  brighterLighting: false,
  lowDetailMap: false,
};

export function resolveDeadlockPerfMods(config: DeadlockPerfConfig): DeadlockPerfModsConfig {
  const m = config.mods;
  return {
    soundUpdateCap: m?.soundUpdateCap ?? false,
    particlePruning: (m?.particlePruning ?? "off") as DeadlockParticlePruning,
    brighterLighting: m?.brighterLighting ?? false,
    lowDetailMap: m?.lowDetailMap ?? false,
  };
}

export type DeadlockPerfPresetSpec = {
  id: DeadlockPerfPreset;
  label: string;
  description: string;
};

export const DEADLOCK_PERF_PRESETS: readonly DeadlockPerfPresetSpec[] = [
  {
    id: "stock",
    label: "Deadlock's own",
    description: "What you set in the game.",
  },
  {
    id: "competitive",
    label: "Competitive",
    description: "A clear picture and more frames.",
  },
  {
    id: "competitive_plus",
    label: "Competitive+",
    description: "Less work for the processor too. Capes stop moving.",
  },
];

export type ResolvedDeadlockPerf = {
  aspectRatio: number;
  skipUnchangedEntityCallbacks: boolean;
  clothSimulation: boolean;
  cacheHudLayers: boolean;
  colorCorrection: boolean;
  ragdollDuration: number;
  healthBarTickAmount: number;
  shadowQuality: number;
  upscaling: number;
  dlssSettingsMode: number;
  dlssPreset: number;
  fsrRcasSharpness: number;
  fsr2Sharpness: number;
  antialiasing: number;
  renderScale: number;
  textureMipBias: number;
  ssaoQuality: number;
  fogQuality: number;
  postBloom: boolean;
  effectsBloom: boolean;
  areaLights: boolean;
  depthOfField: boolean;
  lightSensitivityMode: boolean;
  fullscreenGamma: number;
  fpsMax: number;
  lowLatency: number;
  vsync: boolean;
  networkRate: number;
};

const STOCK_DEFAULTS: ResolvedDeadlockPerf = {
  aspectRatio: 0,
  skipUnchangedEntityCallbacks: false,
  clothSimulation: true,
  cacheHudLayers: false,
  colorCorrection: true,
  ragdollDuration: 5,
  healthBarTickAmount: 250,
  shadowQuality: 1,
  upscaling: 4,
  dlssSettingsMode: 0,
  dlssPreset: 6,
  fsrRcasSharpness: 25,
  fsr2Sharpness: 50,
  antialiasing: 1,
  renderScale: 100,
  textureMipBias: 0,
  ssaoQuality: 3,
  fogQuality: 1,
  postBloom: false,
  effectsBloom: true,
  areaLights: true,
  depthOfField: true,
  lightSensitivityMode: false,
  fullscreenGamma: 2.2,
  fpsMax: 400,
  lowLatency: 1,
  vsync: false,
  networkRate: 786432,
};

const COMPETITIVE_DEFAULTS: ResolvedDeadlockPerf = {
  ...STOCK_DEFAULTS,
  shadowQuality: 1,
  upscaling: 0,
  antialiasing: 0,
  renderScale: 100,
  textureMipBias: 0,
  ssaoQuality: 0,
  fogQuality: 0,
  postBloom: false,
  effectsBloom: false,
  areaLights: false,
  depthOfField: false,
  fpsMax: 1000,
  lowLatency: 1,
  vsync: false,
  networkRate: 786432,
};

const COMPETITIVE_PLUS_DEFAULTS: ResolvedDeadlockPerf = {
  ...COMPETITIVE_DEFAULTS,
  skipUnchangedEntityCallbacks: true,
  clothSimulation: false,
  cacheHudLayers: true,
};

function presetBaseValues(preset: DeadlockPerfPreset): ResolvedDeadlockPerf {
  switch (preset) {
    case "stock":
      return { ...STOCK_DEFAULTS };
    case "competitive":
      return { ...COMPETITIVE_DEFAULTS };
    case "competitive_plus":
      return { ...COMPETITIVE_PLUS_DEFAULTS };
  }
}

export type OverrideKey = keyof DeadlockPerfOverrides;

const OVERRIDE_KEYS: readonly OverrideKey[] = [
  "aspectRatio",
  "skipUnchangedEntityCallbacks",
  "clothSimulation",
  "cacheHudLayers",
  "colorCorrection",
  "ragdollDuration",
  "healthBarTickAmount",
  "shadowQuality",
  "upscaling",
  "dlssSettingsMode",
  "dlssPreset",
  "fsrRcasSharpness",
  "fsr2Sharpness",
  "antialiasing",
  "renderScale",
  "textureMipBias",
  "ssaoQuality",
  "fogQuality",
  "postBloom",
  "effectsBloom",
  "areaLights",
  "depthOfField",
  "lightSensitivityMode",
  "fullscreenGamma",
  "fpsMax",
  "lowLatency",
  "vsync",
  "networkRate",
];

/** What the presets write to the game's own files. */
const PRESET_KEYS: readonly OverrideKey[] = [
  "shadowQuality",
  "upscaling",
  "antialiasing",
  "renderScale",
  "textureMipBias",
  "ssaoQuality",
  "fogQuality",
  "postBloom",
  "effectsBloom",
  "areaLights",
  "depthOfField",
  "lowLatency",
  "vsync",
  "fpsMax",
  "networkRate",
];
/** In `gameinfo.gi`, where every setting without a line has Deadlock's own value. */
const GAMEINFO_KEYS: readonly OverrideKey[] = [
  "aspectRatio",
  "skipUnchangedEntityCallbacks",
  "clothSimulation",
  "cacheHudLayers",
  "colorCorrection",
  "ragdollDuration",
  "healthBarTickAmount",
];
/** Settings that belong to another panel, so a graphics preset leaves them alone. */
const ELSEWHERE: readonly OverrideKey[] = [
  "aspectRatio",
  "lightSensitivityMode",
  "healthBarTickAmount",
];

/** The value the preset decides, or null where it leaves the game's own. */
export function perfGiven<K extends OverrideKey>(
  preset: DeadlockPerfPreset,
  key: K,
): ResolvedDeadlockPerf[K] | null {
  const decided = GAMEINFO_KEYS.includes(key) || (preset !== "stock" && PRESET_KEYS.includes(key));
  return decided ? presetBaseValues(preset)[key] : null;
}

/** What the game uses: the player's choice, the preset's, or what the game was set to itself. */
export function perfValue<K extends OverrideKey>(
  config: DeadlockPerfConfig,
  live: DeadlockPerfOverrides | undefined,
  key: K,
): ResolvedDeadlockPerf[K] {
  return (config.overrides[key] ??
    perfGiven(config.preset, key) ??
    live?.[key] ??
    STOCK_DEFAULTS[key]) as ResolvedDeadlockPerf[K];
}

function samePerf(a: unknown, b: unknown): boolean {
  return typeof a === "number" && typeof b === "number" ? Math.abs(a - b) < 0.005 : a === b;
}

/** Sets a value, or leaves it to the preset with null or with the value the preset has. */
export function withPerfValue<K extends OverrideKey>(
  config: DeadlockPerfConfig,
  key: K,
  value: ResolvedDeadlockPerf[K] | null,
): DeadlockPerfConfig {
  const overrides: DeadlockPerfOverrides = { ...config.overrides };
  if (value === null || samePerf(value, perfGiven(config.preset, key))) delete overrides[key];
  else overrides[key] = value as DeadlockPerfOverrides[K];
  return { ...config, overrides };
}

/** The settings of the Graphics panel that differ from the preset. */
export function perfChanged(config: DeadlockPerfConfig): OverrideKey[] {
  return OVERRIDE_KEYS.filter(
    (key) =>
      !ELSEWHERE.includes(key) &&
      config.overrides[key] !== undefined &&
      !samePerf(config.overrides[key], perfGiven(config.preset, key)),
  );
}

/** Another preset, without the settings changed since the last one was chosen. */
export function withPerfPreset(
  config: DeadlockPerfConfig,
  preset: DeadlockPerfPreset,
): DeadlockPerfConfig {
  const kept = Object.entries(config.overrides).filter(([key]) =>
    ELSEWHERE.includes(key as OverrideKey),
  );
  return { ...config, preset, overrides: Object.fromEntries(kept) };
}

/** Where the core compares them, `Foo` and `foo` are the same ConVar twice. */
const lowercased = (convars: Record<string, string> | undefined) =>
  Object.fromEntries(
    Object.entries(convars ?? {}).map(([name, value]) => [name.toLowerCase(), value]),
  );

/** `config` with what was found in someone else's file. */
export function withPerfImport(
  config: DeadlockPerfConfig,
  overrides: DeadlockPerfOverrides,
  extraConvars: Record<string, string>,
): DeadlockPerfConfig {
  return {
    ...config,
    overrides: { ...config.overrides, ...overrides },
    extraConvars: { ...lowercased(config.extraConvars), ...lowercased(extraConvars) },
  };
}

function putBack<Value>(
  now: Readonly<Record<string, Value>>,
  before: Readonly<Record<string, Value>>,
  brought: Readonly<Record<string, Value>>,
): Record<string, Value> {
  const back = { ...now };
  for (const name of Object.keys(brought)) {
    if (now[name] !== brought[name]) continue;
    if (before[name] === undefined) delete back[name];
    else back[name] = before[name];
  }
  return back;
}

/**
 * `now` with what an import brought as it was in `before`. All else is left
 * alone, and so is what was changed again since.
 */
export function withoutPerfImport(
  now: DeadlockPerfConfig,
  before: DeadlockPerfConfig,
  overrides: DeadlockPerfOverrides,
  extraConvars: Record<string, string>,
): DeadlockPerfConfig {
  return {
    ...now,
    overrides: putBack(
      now.overrides as Record<string, unknown>,
      before.overrides as Record<string, unknown>,
      overrides as Record<string, unknown>,
    ) as DeadlockPerfOverrides,
    extraConvars: putBack(
      lowercased(now.extraConvars),
      lowercased(before.extraConvars),
      lowercased(extraConvars),
    ),
  };
}

export type PerfControl =
  | { kind: "switch" }
  /** Choices without an order. */
  | { kind: "pick"; options: readonly { id: number; label: string }[] }
  /** Named steps, the least first. */
  | { kind: "levels"; options: readonly { id: number; label: string }[] }
  | { kind: "range"; min: number; max: number; step: number; unit: string }
  | { kind: "frames"; picks: readonly { id: number; label: string }[] };

export type PerfSettingSpec = {
  key: OverrideKey;
  label: string;
  /** Other words it is searched by, such as its console command. */
  also?: string;
  note?: string;
  control: PerfControl;
  /** Only means something with this upscaling. */
  upscaling?: number;
};

export type PerfGroup = { title: string; settings: readonly PerfSettingSpec[] };

const SWITCH = { kind: "switch" } as const;
const PERCENT = { kind: "range", min: 0, max: 100, step: 5, unit: "%" } as const;
const named = (labels: readonly string[]) => labels.map((label, id) => ({ id, label }));

/** On the first tab, since it is no matter of how the game looks. */
export const FRAME_RATE: PerfGroup = {
  title: "Frame rate",
  settings: [
    {
      key: "fpsMax",
      label: "Frame rate cap",
      also: "fps limit max fps_max",
      control: {
        kind: "frames",
        picks: [
          { id: 0, label: "No cap" },
          ...[144, 240, 360, 480, 1000].map((id) => ({ id, label: String(id) })),
        ],
      },
    },
    {
      key: "lowLatency",
      label: "Low latency",
      also: "reflex anti-lag input lag r_low_latency",
      note: "NVIDIA Reflex or AMD Anti-Lag 2.",
      control: { kind: "pick", options: named(["Off", "On", "On + Boost"]) },
    },
    { key: "vsync", label: "Vertical sync", also: "vsync tearing", control: SWITCH },
  ],
};

/** What costs the most frames comes first. */
export const PERF_GROUPS: readonly PerfGroup[] = [
  {
    title: "Resolution",
    settings: [
      {
        key: "renderScale",
        label: "Render scale",
        also: "resolution fps mat_viewportscale",
        control: { kind: "range", min: 50, max: 100, step: 5, unit: "%" },
      },
      {
        key: "upscaling",
        label: "Upscaling",
        also: "fsr dlss xess r_citadel_upscaling",
        control: { kind: "pick", options: named(["Off", "FSR", "FSR 2", "FSR 3", "DLSS", "XeSS"]) },
      },
      {
        key: "dlssSettingsMode",
        label: "DLSS quality",
        upscaling: 4,
        control: {
          kind: "pick",
          options: named(["Auto", "Performance", "Balanced", "Quality", "DLAA"]),
        },
      },
      {
        key: "dlssPreset",
        label: "DLSS model",
        note: "Transformer is sharper, CNN a little lighter.",
        upscaling: 4,
        control: {
          kind: "pick",
          options: [
            { id: 0, label: "Auto" },
            { id: 6, label: "CNN" },
            { id: 10, label: "Transformer" },
          ],
        },
      },
      { key: "fsrRcasSharpness", label: "FSR sharpness", upscaling: 1, control: PERCENT },
      { key: "fsr2Sharpness", label: "FSR 2 sharpness", upscaling: 2, control: PERCENT },
      {
        key: "antialiasing",
        label: "Anti-aliasing",
        also: "aa fxaa jagged edges r_citadel_antialiasing",
        control: { kind: "pick", options: named(["Off", "FXAA"]) },
      },
    ],
  },
  {
    title: "Shadows and light",
    settings: [
      {
        key: "shadowQuality",
        label: "Shadows",
        also: "r_citadel_shadow_quality",
        note: "From Medium on, heroes in the air have a shadow.",
        control: { kind: "levels", options: named(["Low", "Medium", "High", "Ultra"]) },
      },
      {
        key: "ssaoQuality",
        label: "Ambient occlusion",
        also: "ssao ao r_citadel_ssao_quality",
        control: { kind: "levels", options: named(["Off", "Low", "Medium", "High", "Ultra"]) },
      },
      {
        key: "fogQuality",
        label: "Fog",
        also: "r_citadel_fog_quality",
        control: { kind: "pick", options: named(["Low", "High"]) },
      },
      { key: "areaLights", label: "Area lights", also: "r_arealights", control: SWITCH },
    ],
  },
  {
    title: "Effects",
    settings: [
      {
        key: "effectsBloom",
        label: "Effects bloom",
        also: "glow abilities r_effects_bloom",
        note: "Glow on abilities.",
        control: SWITCH,
      },
      {
        key: "postBloom",
        label: "Bloom",
        also: "glow r_post_bloom",
        note: "Glow around bright lights.",
        control: SWITCH,
      },
      {
        key: "depthOfField",
        label: "Depth of field",
        also: "dof blur r_depth_of_field",
        control: SWITCH,
      },
      {
        key: "clothSimulation",
        label: "Cloth simulation",
        also: "capes cloth_update",
        note: "Capes and loose clothing move.",
        control: SWITCH,
      },
      {
        key: "ragdollDuration",
        label: "Bodies stay for",
        also: "ragdolls corpses",
        control: { kind: "range", min: 0, max: 10, step: 1, unit: " s" },
      },
    ],
  },
  {
    title: "Textures and color",
    settings: [
      {
        key: "textureMipBias",
        label: "Texture detail",
        also: "textures mip r_texture_stream_mip_bias",
        control: {
          kind: "levels",
          options: [
            { id: 4, label: "Lowest" },
            { id: 3, label: "Low" },
            { id: 2, label: "Medium" },
            { id: 1, label: "High" },
            { id: 0, label: "Full" },
          ],
        },
      },
      {
        key: "colorCorrection",
        label: "Color correction",
        also: "tint mat_colorcorrection",
        note: "Off takes the dark tint away.",
        control: SWITCH,
      },
      {
        key: "fullscreenGamma",
        label: "Gamma",
        also: "brightness fullscreen dark r_fullscreen_gamma",
        note: "Only in exclusive fullscreen. Lower is brighter.",
        control: { kind: "range", min: 1.6, max: 2.6, step: 0.05, unit: "" },
      },
    ],
  },
  {
    title: "Advanced",
    settings: [
      {
        key: "skipUnchangedEntityCallbacks",
        label: "Skip unchanged entity updates",
        also: "cpu cl_generate_postdataupdatepreserved",
        note: "About 3% less work for the processor.",
        control: SWITCH,
      },
      {
        key: "cacheHudLayers",
        label: "Cache HUD layers",
        also: "cpu panorama_min_comp_layer_cache_cost",
        note: "The HUD is drawn again only where it changes.",
        control: SWITCH,
      },
      {
        key: "networkRate",
        label: "Network rate",
        also: "rate bandwidth",
        control: {
          kind: "pick",
          options: [196608, 786432, 1000000].map((id) => ({ id, label: String(id) })),
        },
      },
    ],
  },
];

export const PERF_MODS = [
  {
    key: "lowDetailMap",
    label: "Low detail map",
    also: "textures vram stutter fps",
    note: "World textures at 64×64: less video memory and stutter.",
  },
  {
    key: "brighterLighting",
    label: "Brighter lighting",
    also: "vignette dark shadows",
    note: "No vignette or lamp glow, lighter shadows.",
  },
  {
    key: "soundUpdateCap",
    label: "Sound update cap",
    also: "cpu fps audio",
    note: "60 sound updates a second. Sounds the same.",
  },
] as const satisfies readonly {
  key: keyof DeadlockPerfModsConfig;
  label: string;
  also: string;
  note: string;
}[];

export const IMPORT_NAME = "Someone's settings";
export const PARTICLES_NAME = "Particle pruning";
export const PARTICLE_OPTIONS: readonly { id: DeadlockParticlePruning; label: string }[] = [
  { id: "off", label: "Off" },
  { id: "standard", label: "Standard" },
  { id: "reduced_tracers", label: "Fewer tracers" },
];

/** Every name in the Graphics panel with its tab there, for search. */
export const GRAPHICS_SETTINGS: readonly { part: string; name: string; also?: string }[] = [
  ...FRAME_RATE.settings.map(({ label, also }) => ({ part: "quality", name: label, also })),
  ...PERF_GROUPS.flatMap(({ settings }) =>
    settings
      .filter(({ upscaling }) => upscaling === undefined)
      .map(({ label, also }) => ({ part: "details", name: label, also })),
  ),
  { part: "addons", name: PARTICLES_NAME, also: "smoke sparks glow tracers effects fps" },
  ...PERF_MODS.map(({ label, also }) => ({ part: "addons", name: label, also })),
  { part: "addons", name: IMPORT_NAME, also: "import config gameinfo.gi video.txt cfg pack" },
];

export type PerfParts = Readonly<Record<string, unknown>>;

/** One part for each setting, so that a save or an Undo touches only its own. */
export function perfParts(config: DeadlockPerfConfig): PerfParts {
  const { soundUpdateCap, particlePruning, brighterLighting, lowDetailMap } =
    resolveDeadlockPerfMods(config);
  const parts: Record<string, unknown> = {
    preset: config.preset,
    "mod.soundUpdateCap": soundUpdateCap,
    "mod.particlePruning": particlePruning,
    "mod.brighterLighting": brighterLighting,
    "mod.lowDetailMap": lowDetailMap,
  };
  for (const [key, value] of Object.entries(config.overrides))
    if (value !== undefined && value !== null) parts[`set.${key}`] = value;
  for (const [name, value] of Object.entries(config.extraConvars ?? {}))
    parts[`convar.${name}`] = value;
  return parts;
}

export function perfFromParts(parts: PerfParts): DeadlockPerfConfig {
  const of = (prefix: string) =>
    Object.fromEntries(
      Object.entries(parts)
        .filter(([name, value]) => name.startsWith(prefix) && value !== undefined)
        .map(([name, value]) => [name.slice(prefix.length), value]),
    );
  const extraConvars = of("convar.") as Record<string, string>;
  return {
    preset: (parts.preset ?? "stock") as DeadlockPerfPreset,
    overrides: of("set.") as DeadlockPerfOverrides,
    mods: { ...DEFAULT_PERF_MODS, ...of("mod.") },
    ...(Object.keys(extraConvars).length > 0 ? { extraConvars } : {}),
  };
}

const PART_NAMES: Readonly<Record<string, string>> = {
  preset: "graphics preset",
  "set.aspectRatio": "Aspect ratio",
  "set.lightSensitivityMode": "Reduce flashing effects",
  "set.healthBarTickAmount": "Health bar ticks",
  "mod.particlePruning": PARTICLES_NAME,
  ...Object.fromEntries(PERF_MODS.map(({ key, label }) => [`mod.${key}`, label])),
  ...Object.fromEntries(
    [FRAME_RATE, ...PERF_GROUPS].flatMap(({ settings }) =>
      settings.map(({ key, label }) => [`set.${key}`, label]),
    ),
  ),
};

/** What Undo calls the change from one to the other. */
export function perfChange(before: DeadlockPerfConfig, after: DeadlockPerfConfig): string {
  const a = perfParts(before);
  const b = perfParts(after);
  if (a.preset !== b.preset) return PART_NAMES.preset;
  const changed = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
    (name) => !samePerf(a[name], b[name]),
  );
  if (changed.length !== 1) return "graphics changes";
  return PART_NAMES[changed[0]] ?? changed[0].replace(/^convar\./, "");
}

export type DeadlockPreviewSpec = {
  settingId: string;
  beforeLabel: string;
  afterLabel: string;
  media: BeforeAfterMedia;
};

export const DEADLOCK_PREVIEW_SPECS: Readonly<Record<string, DeadlockPreviewSpec>> = {
  clothSimulation: {
    settingId: "clothSimulation",
    beforeLabel: "Cloth on",
    afterLabel: "Cloth off",
    media: {
      kind: "video",
      beforeSrc: clothBefore,
      afterSrc: clothAfter,
      posterBefore: clothBeforePoster,
      posterAfter: clothAfterPoster,
    },
  },
  shadowQuality: {
    settingId: "shadowQuality",
    beforeLabel: "Low",
    afterLabel: "Medium",
    media: {
      kind: "image",
      beforeSrc: shadowBefore,
      afterSrc: shadowAfter,
      altBefore: "Low shadow quality strips dynamic hero drop-shadows from the street.",
      altAfter: "Medium shadow quality keeps sharp hero drop-shadows on the ground.",
    },
  },
  antialiasing: {
    settingId: "antialiasing",
    beforeLabel: "FXAA",
    afterLabel: "Off",
    media: {
      kind: "image",
      beforeSrc: aaBefore,
      afterSrc: aaAfter,
      altBefore: "FXAA softens diagonal cables and window frames.",
      altAfter: "Anti-aliasing off preserves crisp native edges and signage.",
    },
  },
  renderScale: {
    settingId: "renderScale",
    beforeLabel: "75% scale",
    afterLabel: "100% native",
    media: {
      kind: "image",
      beforeSrc: renderscaleBefore,
      afterSrc: renderscaleAfter,
      altBefore: "75% render scale softens distant silhouettes and thin structures.",
      altAfter: "100% native render scale keeps distant lanes and silhouettes crisp.",
    },
  },
  textureMipBias: {
    settingId: "textureMipBias",
    beforeLabel: "Lowest (4)",
    afterLabel: "Full (0)",
    media: {
      kind: "image",
      beforeSrc: mipBefore,
      afterSrc: mipAfter,
      altBefore: "Texture mip bias 4 blurs storefront signs and surface textures.",
      altAfter: "Texture mip bias 0 streams full-resolution textures with anisotropic filtering.",
    },
  },
  ssaoQuality: {
    settingId: "ssaoQuality",
    beforeLabel: "High",
    afterLabel: "Off",
    media: {
      kind: "image",
      beforeSrc: ssaoBefore,
      afterSrc: ssaoAfter,
      altBefore: "SSAO High adds contact shading in arches, pillars, and wall corners.",
      altAfter: "SSAO Off skips screen-space ambient occlusion for cleaner flat contrast.",
    },
  },
  postBloom: {
    settingId: "postBloom",
    beforeLabel: "Bloom on",
    afterLabel: "Bloom off",
    media: {
      kind: "image",
      beforeSrc: postbloomBefore,
      afterSrc: postbloomAfter,
      altBefore: "Post bloom adds soft halo glare around neon signs and ability beams.",
      altAfter: "Bloom off removes halo glare around bright lights and beams.",
    },
  },
};
