import aaAfter from "../assets/deadlock-previews/aa-after.webp";
import aaBefore from "../assets/deadlock-previews/aa-before.webp";
import clothAfter from "../assets/deadlock-previews/cloth-after.webm";
import clothAfterPoster from "../assets/deadlock-previews/cloth-after-poster.webp";
import clothBefore from "../assets/deadlock-previews/cloth-before.webm";
import clothBeforePoster from "../assets/deadlock-previews/cloth-before-poster.webp";
import fovWide from "../assets/deadlock-previews/fov-wide.webp";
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
import type {
  DeadlockParticlePruning,
  DeadlockPerfConfig,
  DeadlockPerfModsConfig,
  DeadlockPerfOverrides,
  DeadlockPerfPreset,
} from "./bridge";

export const HEALTH_BAR_TICKS_OFF = 1_000_000;

export const EXECS_PERF_MOD_IDS = [
  "execs-perf-sound-cap",
  "execs-perf-particles",
  "execs-perf-brighter-lighting",
  "execs-perf-low-detail-map",
] as const;

export const DEFAULT_PERF_MODS: DeadlockPerfModsConfig = {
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

export function enabledPerfModsCount(config: DeadlockPerfConfig): number {
  const m = resolveDeadlockPerfMods(config);
  return (
    Number(m.soundUpdateCap) +
    Number(m.particlePruning !== "off") +
    Number(m.brighterLighting) +
    Number(m.lowDetailMap)
  );
}

export function perfModsEqual(a: DeadlockPerfModsConfig, b: DeadlockPerfModsConfig): boolean {
  return (
    a.soundUpdateCap === b.soundUpdateCap &&
    a.particlePruning === b.particlePruning &&
    a.brighterLighting === b.brighterLighting &&
    a.lowDetailMap === b.lowDetailMap
  );
}

export const DEADLOCK_FOV_PREVIEW_SRC = fovWide;

export type DeadlockPerfPresetSpec = {
  id: DeadlockPerfPreset;
  label: string;
  description: string;
  tag: string;
};

export const DEADLOCK_PERF_PRESETS: readonly DeadlockPerfPresetSpec[] = [
  {
    id: "stock",
    label: "Stock",
    description: "Valve defaults.",
    tag: "Default",
  },
  {
    id: "competitive",
    label: "Competitive",
    description: "Clarity and FPS, no gameinfo edits.",
    tag: "video.txt only",
  },
  {
    id: "competitive_plus",
    label: "Competitive+",
    description: "Adds match-safe CPU ConVars.",
    tag: "Recommended",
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

export function presetBaseValues(preset: DeadlockPerfPreset): ResolvedDeadlockPerf {
  switch (preset) {
    case "stock":
      return { ...STOCK_DEFAULTS };
    case "competitive":
      return { ...COMPETITIVE_DEFAULTS };
    case "competitive_plus":
      return { ...COMPETITIVE_PLUS_DEFAULTS };
  }
}

export function resolveDeadlockPerf(config: DeadlockPerfConfig): ResolvedDeadlockPerf {
  const base = presetBaseValues(config.preset);
  const o = config.overrides;
  return {
    aspectRatio: o.aspectRatio ?? base.aspectRatio,
    skipUnchangedEntityCallbacks:
      o.skipUnchangedEntityCallbacks ?? base.skipUnchangedEntityCallbacks,
    clothSimulation: o.clothSimulation ?? base.clothSimulation,
    cacheHudLayers: o.cacheHudLayers ?? base.cacheHudLayers,
    colorCorrection: o.colorCorrection ?? base.colorCorrection,
    ragdollDuration: o.ragdollDuration ?? base.ragdollDuration,
    healthBarTickAmount: o.healthBarTickAmount ?? base.healthBarTickAmount,
    shadowQuality: o.shadowQuality ?? base.shadowQuality,
    upscaling: o.upscaling ?? base.upscaling,
    dlssSettingsMode: o.dlssSettingsMode ?? base.dlssSettingsMode,
    dlssPreset: o.dlssPreset ?? base.dlssPreset,
    fsrRcasSharpness: o.fsrRcasSharpness ?? base.fsrRcasSharpness,
    fsr2Sharpness: o.fsr2Sharpness ?? base.fsr2Sharpness,
    antialiasing: o.antialiasing ?? base.antialiasing,
    renderScale: o.renderScale ?? base.renderScale,
    textureMipBias: o.textureMipBias ?? base.textureMipBias,
    ssaoQuality: o.ssaoQuality ?? base.ssaoQuality,
    fogQuality: o.fogQuality ?? base.fogQuality,
    postBloom: o.postBloom ?? base.postBloom,
    effectsBloom: o.effectsBloom ?? base.effectsBloom,
    areaLights: o.areaLights ?? base.areaLights,
    depthOfField: o.depthOfField ?? base.depthOfField,
    lightSensitivityMode: o.lightSensitivityMode ?? base.lightSensitivityMode,
    fullscreenGamma: o.fullscreenGamma ?? base.fullscreenGamma,
    fpsMax: o.fpsMax ?? base.fpsMax,
    lowLatency: o.lowLatency ?? base.lowLatency,
    vsync: o.vsync ?? base.vsync,
    networkRate: o.networkRate ?? base.networkRate,
  };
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

export const VISUALS_OVERRIDE_KEYS: readonly OverrideKey[] = [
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
  "colorCorrection",
  "lightSensitivityMode",
  "fullscreenGamma",
];

export const ENGINE_OVERRIDE_KEYS: readonly OverrideKey[] = [
  "skipUnchangedEntityCallbacks",
  "clothSimulation",
  "cacheHudLayers",
  "ragdollDuration",
  "healthBarTickAmount",
  "fpsMax",
  "lowLatency",
  "vsync",
  "networkRate",
];

export type DeadlockPerfTab = "overview" | "mods" | "visuals" | "engine" | "tools";

export function tabOverrideCount(
  config: DeadlockPerfConfig,
  tab: "overview" | "visuals" | "engine",
): number {
  const keys: readonly OverrideKey[] =
    tab === "overview"
      ? ["aspectRatio"]
      : tab === "visuals"
        ? VISUALS_OVERRIDE_KEYS
        : ENGINE_OVERRIDE_KEYS;
  return keys.filter((key) => isSettingOverridden(config, key)).length;
}

export function isSettingOverridden(config: DeadlockPerfConfig, key: OverrideKey): boolean {
  const resolved = resolveDeadlockPerf(config);
  const base = presetBaseValues(config.preset);
  if (key === "aspectRatio" || key === "fullscreenGamma") {
    return Math.abs(resolved[key] - base[key]) > 0.005;
  }
  return resolved[key] !== base[key];
}

export function diffFromPresetCount(config: DeadlockPerfConfig): number {
  return OVERRIDE_KEYS.filter((key) => isSettingOverridden(config, key)).length;
}

export function setPerfOverride<K extends OverrideKey>(
  config: DeadlockPerfConfig,
  key: K,
  value: ResolvedDeadlockPerf[K],
): DeadlockPerfConfig {
  const base = presetBaseValues(config.preset);
  const nextOverrides: DeadlockPerfOverrides = { ...config.overrides };
  const matchesPreset =
    key === "aspectRatio" || key === "fullscreenGamma"
      ? Math.abs(Number(value) - Number(base[key])) < 0.005
      : value === base[key];
  if (matchesPreset) {
    delete nextOverrides[key];
  } else {
    nextOverrides[key] = value as DeadlockPerfOverrides[K];
  }
  return {
    ...config,
    overrides: nextOverrides,
  };
}

export function perfConfigsEqual(a: DeadlockPerfConfig, b: DeadlockPerfConfig): boolean {
  if (a.preset !== b.preset) return false;
  if (!perfModsEqual(resolveDeadlockPerfMods(a), resolveDeadlockPerfMods(b))) return false;
  const ra = resolveDeadlockPerf(a);
  const rb = resolveDeadlockPerf(b);
  for (const key of OVERRIDE_KEYS) {
    if (key === "aspectRatio" || key === "fullscreenGamma") {
      if (Math.abs(ra[key] - rb[key]) > 0.005) return false;
    } else if (ra[key] !== rb[key]) {
      return false;
    }
  }
  const ea = a.extraConvars ?? {};
  const eb = b.extraConvars ?? {};
  const keysA = Object.keys(ea);
  const keysB = Object.keys(eb);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => ea[key] === eb[key]);
}

export function deadlockPerfSummary(config: DeadlockPerfConfig): string {
  const presetLabel =
    DEADLOCK_PERF_PRESETS.find((preset) => preset.id === config.preset)?.label ?? "Stock";
  const count = diffFromPresetCount(config);
  const modsCount = enabledPerfModsCount(config);
  const extraCount = Object.keys(config.extraConvars ?? {}).length;
  const parts = [presetLabel];
  if (modsCount > 0) {
    parts.push(`${modsCount} ${modsCount === 1 ? "pack" : "packs"}`);
  }
  if (count > 0) {
    parts.push(`${count} ${count === 1 ? "override" : "overrides"}`);
  }
  if (extraCount > 0) {
    parts.push(`${extraCount} extra ${extraCount === 1 ? "ConVar" : "ConVars"}`);
  }
  return parts.join(" · ");
}

export const STOCK_ASPECT_RATIO = 16 / 9;
export const FOV_CAPTURE_ASPECT = 2.6;

export function effectiveAspectRatio(aspectRatio: number): number {
  if (!Number.isFinite(aspectRatio) || aspectRatio <= 0) {
    return STOCK_ASPECT_RATIO;
  }
  return Math.max(STOCK_ASPECT_RATIO, Math.min(2.6, aspectRatio));
}

export function fovZoomScale(aspectRatio: number): number {
  return FOV_CAPTURE_ASPECT / effectiveAspectRatio(aspectRatio);
}

export function stockFrameWidthPct(aspectRatio: number): number {
  const eff = effectiveAspectRatio(aspectRatio);
  return Math.min(100, (STOCK_ASPECT_RATIO / eff) * 100);
}

export function horizontalGainPct(aspectRatio: number): number {
  const eff = effectiveAspectRatio(aspectRatio);
  return Math.max(0, Math.round(((eff - STOCK_ASPECT_RATIO) / STOCK_ASPECT_RATIO) * 100));
}

export function estimatedHorizontalFov(aspectRatio: number): number {
  const eff = effectiveAspectRatio(aspectRatio);
  // Source / Deadlock uses a 90° 4:3 base camera (~73.74° vertical -> ~106° horizontal on 16:9).
  const sourceBaseAspect = 4 / 3;
  const tanHalfVertical = Math.tan((45 * Math.PI) / 180) / sourceBaseAspect;
  const horizRad = 2 * Math.atan(tanHalfVertical * eff);
  return Math.round((horizRad * 180) / Math.PI);
}

export type BeforeAfterMedia =
  | {
      kind: "image";
      beforeSrc: string;
      afterSrc: string;
      altBefore: string;
      altAfter: string;
    }
  | {
      kind: "video";
      beforeSrc: string;
      afterSrc: string;
      posterBefore?: string;
      posterAfter?: string;
    }
  | {
      kind: "pending";
      beforeDetail: string;
      afterDetail: string;
    };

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
