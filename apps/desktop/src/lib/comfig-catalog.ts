import type { ComfigPreset } from "./bridge";

export type ComfigPresetEntry = {
  id: ComfigPreset;
  label: string;
  /** One line shown under the presets for the selected one. */
  description: string;
};

/**
 * Presets offered by current mastercomfig. Both the Graphics panel and setup
 * wizard render this list. Older profile values remain readable below.
 */
export const COMFIG_PRESETS: ComfigPresetEntry[] = [
  {
    id: "ultra",
    label: "Ultra",
    description: "Highest fidelity. Most demanding.",
  },
  {
    id: "high",
    label: "High",
    description: "High quality for modern systems.",
  },
  {
    id: "medium",
    label: "Medium",
    description: "Balanced quality and performance.",
  },
  {
    id: "low",
    label: "Low",
    description: "Fewer effects, higher performance.",
  },
  {
    id: "none",
    label: "Custom",
    description: "No preset. Set each module yourself.",
  },
];

const OLD_PRESET_LABELS: Partial<Record<ComfigPreset, string>> = {
  medium_high: "Medium high",
  medium_low: "Medium low",
  very_low: "Very low",
};

export function comfigPresetById(id: ComfigPreset): ComfigPresetEntry | undefined {
  return COMFIG_PRESETS.find((preset) => preset.id === id);
}

export function comfigPresetLabel(id: ComfigPreset): string {
  return comfigPresetById(id)?.label ?? OLD_PRESET_LABELS[id] ?? id;
}

/** Describe an older saved value without claiming its old alias still works. */
export function oldComfigPresetMessage(id: ComfigPreset): string | null {
  if (id === "very_low") {
    return "This profile records Very low. Current mastercomfig calls it Destitute and hides it from the preset picker. Choose a current preset to change it.";
  }
  if (id === "medium_high" || id === "medium_low") {
    return `This profile records ${comfigPresetLabel(id)}, which current mastercomfig no longer supports. Choose a current preset to update it.`;
  }
  return null;
}

export type ComfigModule = {
  id: string;
  label: string;
  /** From the least to the most, unless they are `kinds`. */
  levels: string[];
  /** Different things rather than less or more of one. */
  kinds?: true;
};

export type ComfigModuleGroupId =
  "picture" | "world" | "players" | "framerate" | "network" | "sound";

export type ComfigModuleGroup = {
  id: ComfigModuleGroupId;
  label: string;
  modules: ComfigModule[];
};

/** Saved modules and levels that are not listed here are kept as they are. */
export const COMFIG_MODULE_GROUPS: ComfigModuleGroup[] = [
  {
    id: "picture",
    label: "Picture",
    modules: [
      {
        id: "texture_quality",
        label: "Texture quality",
        levels: ["low", "medium", "high", "very_high", "ultra"],
      },
      {
        id: "texture_filter",
        label: "Texture filtering",
        levels: ["blocky", "trilinear", "aniso2x", "aniso4x", "aniso8x", "aniso16x"],
      },
      {
        id: "anti_aliasing",
        label: "Anti-aliasing",
        levels: ["off", "msaa_2x", "msaa_4x", "msaa_8x"],
      },
      { id: "lighting", label: "Lighting", levels: ["very_low", "low", "medium", "high", "ultra"] },
      { id: "shading", label: "Shading", levels: ["low", "medium", "high"] },
      { id: "phong", label: "Phong shading", levels: ["off", "on", "rim"] },
      { id: "shadows", label: "Shadows", levels: ["off", "low", "medium", "high", "ultra"] },
      { id: "effects", label: "Effects", levels: ["very_low", "low", "medium", "high", "ultra"] },
      { id: "tracers", label: "Tracer effects", levels: ["low", "medium", "high"] },
      { id: "motion_blur", label: "Motion blur", levels: ["off", "low", "high"] },
      {
        id: "post_processing",
        label: "Post-processing",
        levels: ["off", "low", "default", "calm", "vivid", "washed", "dreamy"],
        kinds: true,
      },
      {
        id: "color_filter",
        label: "Color filter",
        levels: ["off", "grayscale", "desaturated", "warm", "cool"],
        kinds: true,
      },
    ],
  },
  {
    id: "world",
    label: "World",
    modules: [
      { id: "water", label: "Water", levels: ["very_low", "low", "medium", "high", "ultra"] },
      { id: "3dsky", label: "3D sky", levels: ["off", "on"] },
      { id: "props", label: "Props", levels: ["low", "high", "ultra"] },
      { id: "ropes", label: "Ropes", levels: ["off", "low", "high", "ultra"] },
      { id: "decals", label: "Decals", levels: ["off", "low", "medium", "high", "ultra"] },
      { id: "decals_art", label: "Map decals", levels: ["off", "on"] },
      { id: "sprays", label: "Sprays", levels: ["off", "on", "keep"], kinds: true },
      { id: "flashlight", label: "Flashlight", levels: ["off", "on"] },
    ],
  },
  {
    id: "players",
    label: "Players",
    modules: [
      { id: "lod", label: "Model quality", levels: ["low", "medium", "high", "ultra"] },
      { id: "characters", label: "Characters", levels: ["very_low", "low", "medium", "high"] },
      { id: "outlines", label: "Outlines", levels: ["off", "low", "medium", "high", "ultra"] },
      { id: "decals_models", label: "Model decals", levels: ["off", "low", "medium", "high"] },
      { id: "jigglebones", label: "Jigglebones", levels: ["off", "on", "force_on"] },
      { id: "ragdolls", label: "Ragdolls", levels: ["off", "medium", "high"] },
      { id: "gibs", label: "Gibs", levels: ["off", "low", "high"] },
      { id: "sillygibs", label: "Silly gibs", levels: ["auto", "off", "on"], kinds: true },
      { id: "pyrovision", label: "Pyrovision", levels: ["low", "medium", "high"] },
      { id: "romevision", label: "Romevision", levels: ["off", "on"] },
    ],
  },
  {
    id: "framerate",
    label: "Frame rate",
    modules: [
      {
        id: "fpscap",
        label: "FPS cap",
        levels: [
          "powersaver",
          "30",
          "60",
          "75",
          "120",
          "144",
          "160",
          "165",
          "180",
          "200",
          "240",
          "300",
          "360",
          "400",
          "1000",
          "unlimited",
        ],
      },
      { id: "vsync", label: "VSync", levels: ["off", "on"] },
    ],
  },
  {
    id: "network",
    label: "Network",
    modules: [
      { id: "packet_rate", label: "Packet rate", levels: ["congestion", "standard"] },
      { id: "packet_size", label: "Packet size", levels: ["small", "conservative", "large"] },
      {
        id: "bandwidth",
        label: "Bandwidth",
        levels: [
          "128Kbps",
          "192Kbps",
          "384Kbps",
          "512Kbps",
          "762Kbps",
          "1.0Mbps",
          "1.5Mbps",
          "2.0Mbps",
          "2.5Mbps",
          "3.0Mbps",
          "4.0Mbps",
          "6.0Mbps",
        ],
      },
      {
        id: "snapshot_buffer",
        label: "Snapshot buffer",
        levels: ["auto", "off", "x1", "x2", "custom", "anim"],
        kinds: true,
      },
      {
        id: "download",
        label: "Downloads",
        levels: ["custom", "all", "nosounds", "mapsonly", "nothing"],
        kinds: true,
      },
    ],
  },
  {
    id: "sound",
    label: "Sound and chat",
    modules: [
      { id: "sound", label: "Sound", levels: ["low", "medium", "high", "very_high", "ultra"] },
      { id: "voice_chat", label: "Voice chat", levels: ["off", "hidden", "on"], kinds: true },
      { id: "messages", label: "Messages", levels: ["off", "hide", "on"], kinds: true },
    ],
  },
];

/** The modules Graphics always shows. The others show once a profile changes them. */
export const COMFIG_MAIN_MODULES: readonly string[] = [
  "texture_quality",
  "anti_aliasing",
  "shadows",
  "water",
  "ragdolls",
  "motion_blur",
  "fpscap",
  "vsync",
];

export const COMFIG_MODULES: ComfigModule[] = COMFIG_MODULE_GROUPS.flatMap(
  (group) => group.modules,
);

/** What mastercomfig's own `cfg/presets/*.cfg` choose for the modules above. */
const PRESET_LEVELS: Partial<Record<ComfigPreset, Readonly<Record<string, string>>>> = {
  ultra: {
    lod: "ultra",
    lighting: "ultra",
    shading: "high",
    phong: "rim",
    shadows: "ultra",
    flashlight: "off",
    effects: "ultra",
    tracers: "high",
    water: "ultra",
    post_processing: "calm",
    color_filter: "off",
    pyrovision: "high",
    romevision: "off",
    motion_blur: "off",
    anti_aliasing: "msaa_8x",
    characters: "high",
    decals: "ultra",
    decals_models: "high",
    decals_art: "on",
    sprays: "off",
    gibs: "high",
    props: "ultra",
    ragdolls: "high",
    "3dsky": "on",
    jigglebones: "force_on",
    texture_quality: "ultra",
    texture_filter: "aniso16x",
    ropes: "ultra",
    vsync: "off",
    outlines: "ultra",
    sound: "ultra",
  },
  high: {
    lod: "high",
    lighting: "high",
    shading: "high",
    phong: "rim",
    shadows: "high",
    flashlight: "off",
    effects: "high",
    tracers: "high",
    water: "high",
    post_processing: "calm",
    color_filter: "off",
    pyrovision: "high",
    romevision: "off",
    motion_blur: "off",
    anti_aliasing: "msaa_4x",
    characters: "high",
    decals: "medium",
    decals_models: "medium",
    decals_art: "on",
    sprays: "off",
    gibs: "low",
    props: "high",
    ragdolls: "high",
    "3dsky": "on",
    jigglebones: "on",
    texture_quality: "ultra",
    texture_filter: "aniso8x",
    ropes: "high",
    vsync: "off",
    outlines: "ultra",
    sound: "very_high",
  },
  medium: {
    lod: "medium",
    lighting: "medium",
    shading: "high",
    phong: "rim",
    shadows: "medium",
    flashlight: "off",
    effects: "medium",
    tracers: "medium",
    water: "medium",
    post_processing: "low",
    color_filter: "off",
    pyrovision: "medium",
    romevision: "off",
    motion_blur: "off",
    anti_aliasing: "msaa_2x",
    characters: "medium",
    decals: "low",
    decals_models: "low",
    decals_art: "on",
    sprays: "off",
    gibs: "low",
    props: "low",
    ragdolls: "medium",
    "3dsky": "off",
    jigglebones: "on",
    texture_quality: "high",
    texture_filter: "aniso2x",
    ropes: "low",
    vsync: "off",
    outlines: "low",
    sound: "high",
  },
  low: {
    lod: "low",
    lighting: "low",
    shading: "low",
    phong: "off",
    shadows: "low",
    flashlight: "off",
    effects: "low",
    tracers: "low",
    water: "low",
    post_processing: "off",
    color_filter: "off",
    pyrovision: "low",
    romevision: "off",
    motion_blur: "off",
    anti_aliasing: "off",
    characters: "very_low",
    decals: "off",
    decals_models: "off",
    decals_art: "off",
    sprays: "off",
    gibs: "off",
    props: "low",
    ragdolls: "off",
    "3dsky": "off",
    jigglebones: "off",
    texture_quality: "high",
    texture_filter: "trilinear",
    ropes: "off",
    vsync: "off",
    outlines: "off",
    sound: "low",
  },
};

/** The level a preset gives a module; null when it leaves that module alone. */
export function comfigPresetLevel(preset: ComfigPreset, module: string): string | null {
  return PRESET_LEVELS[preset]?.[module] ?? null;
}

const LEVEL_NAMES: Readonly<Record<string, string>> = {
  aniso2x: "Aniso 2x",
  aniso4x: "Aniso 4x",
  aniso8x: "Aniso 8x",
  aniso16x: "Aniso 16x",
  msaa_2x: "MSAA 2x",
  msaa_4x: "MSAA 4x",
  msaa_8x: "MSAA 8x",
  force_on: "Always on",
  nosounds: "No sounds",
  mapsonly: "Maps only",
  powersaver: "Power saver",
  default: "TF2's own",
};

export function comfigLevelName(level: string): string {
  const known = LEVEL_NAMES[level];
  if (known) return known;
  const spaced = level.replaceAll("_", " ").replace(/^([\d.]+)([KM]bps)$/, "$1 $2");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
