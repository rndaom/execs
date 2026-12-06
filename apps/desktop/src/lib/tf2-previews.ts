import casualBurningAfter from "../assets/tf2-previews/casual-burning-after.webp";
import casualBurningBefore from "../assets/tf2-previews/casual-burning-before.webp";
import casualDevAfter from "../assets/tf2-previews/casual-dev-after.webp";
import casualFlatAfter from "../assets/tf2-previews/casual-flat-after.webp";
import casualSentryAfter from "../assets/tf2-previews/casual-sentry-after.webp";
import casualSentryBefore from "../assets/tf2-previews/casual-sentry-before.webp";
import combatBatchOff from "../assets/tf2-previews/combat-batch-off.webp";
import combatBatchOn from "../assets/tf2-previews/combat-batch-on.webp";
import combatDmgOff from "../assets/tf2-previews/combat-dmg-off.webp";
import fov90 from "../assets/tf2-previews/fov-90.webp";
import mod3dskyOff from "../assets/tf2-previews/mod-3dsky-off.webp";
import mod3dskyOn from "../assets/tf2-previews/mod-3dsky-on.webp";
import modAaLow from "../assets/tf2-previews/mod-aa-low.webp";
import modAaUltra from "../assets/tf2-previews/mod-aa-ultra.webp";
import modFilterLow from "../assets/tf2-previews/mod-filter-low.webp";
import modFilterUltra from "../assets/tf2-previews/mod-filter-ultra.webp";
import modPhongOff from "../assets/tf2-previews/mod-phong-off.webp";
import modPhongRim from "../assets/tf2-previews/mod-phong-rim.webp";
import modPpOff from "../assets/tf2-previews/mod-pp-off.webp";
import modPpVivid from "../assets/tf2-previews/mod-pp-vivid.webp";
import modShadowsOff from "../assets/tf2-previews/mod-shadows-off.webp";
import modShadowsUltra from "../assets/tf2-previews/mod-shadows-ultra.webp";
import modTexLow from "../assets/tf2-previews/mod-tex-low.webp";
import modTexUltra from "../assets/tf2-previews/mod-tex-ultra.webp";
import modWaterLow from "../assets/tf2-previews/mod-water-low.webp";
import modWaterUltra from "../assets/tf2-previews/mod-water-ultra.webp";
import presetHigh from "../assets/tf2-previews/preset-high.webp";
import presetLow from "../assets/tf2-previews/preset-low.webp";
import presetMedium from "../assets/tf2-previews/preset-medium.webp";
import presetUltra from "../assets/tf2-previews/preset-ultra.webp";
import vmLeftMin54 from "../assets/tf2-previews/vm-left-min-54.webp";
import vmLeftMin70 from "../assets/tf2-previews/vm-left-min-70.webp";
import vmLeftMin90 from "../assets/tf2-previews/vm-left-min-90.webp";
import vmLeftMin110 from "../assets/tf2-previews/vm-left-min-110.webp";
import vmLeftNormal54 from "../assets/tf2-previews/vm-left-normal-54.webp";
import vmLeftNormal70 from "../assets/tf2-previews/vm-left-normal-70.webp";
import vmLeftNormal90 from "../assets/tf2-previews/vm-left-normal-90.webp";
import vmLeftNormal110 from "../assets/tf2-previews/vm-left-normal-110.webp";
import vmMin54 from "../assets/tf2-previews/vm-min-54.webp";
import vmMin70 from "../assets/tf2-previews/vm-min-70.webp";
import vmMin90 from "../assets/tf2-previews/vm-min-90.webp";
import vmMin110 from "../assets/tf2-previews/vm-min-110.webp";
import vmNormal54 from "../assets/tf2-previews/vm-normal-54.webp";
import vmNormal70 from "../assets/tf2-previews/vm-normal-70.webp";
import vmNormal90 from "../assets/tf2-previews/vm-normal-90.webp";
import vmNormal110 from "../assets/tf2-previews/vm-normal-110.webp";
import xhairIndoor from "../assets/tf2-previews/xhair-indoor.webp";
import xhairSky from "../assets/tf2-previews/xhair-sky.webp";
import type { BeforeAfterMedia } from "../components/ui/BeforeAfterPreview";
import type { ViewmodelCaptureFrames } from "../components/ViewmodelPreviewStage";
import {
  DIRECT_BURNING_OVERLAY_ID,
  DIRECT_DEVELOPER_TEXTURES_ID,
  DIRECT_FLAT_TEXTURES_ID,
  DIRECT_SENTRY_OVERLAY_ID,
} from "./mods-ui";
import type { ComfigPreviewPreset } from "./tf2-previews-math";

export type Tf2BeforeAfterSpec = {
  id: string;
  beforeLabel: string;
  afterLabel: string;
  media: BeforeAfterMedia;
};

export const COMFIG_PRESET_PREVIEWS: Readonly<
  Record<ComfigPreviewPreset, { label: string; src: string; alt: string }>
> = {
  ultra: {
    label: "Ultra",
    src: presetUltra,
    alt: "mastercomfig Ultra preset on ctf_2fort with full 3D skybox, water reflections, decals, ropes, and anti-aliasing.",
  },
  high: {
    label: "High",
    src: presetHigh,
    alt: "mastercomfig High preset on ctf_2fort retaining 3D skybox, decals, and high-detail textures.",
  },
  medium: {
    label: "Medium",
    src: presetMedium,
    alt: "mastercomfig Medium preset on ctf_2fort trimming 3D skybox and ropes for balanced performance.",
  },
  low: {
    label: "Low",
    src: presetLow,
    alt: "mastercomfig Low preset on ctf_2fort removing map decals, ropes, 3D skybox, and anti-aliasing for higher FPS.",
  },
};

export const COMFIG_MODULE_PREVIEWS: Readonly<Record<string, Tf2BeforeAfterSpec>> = {
  shadows: {
    id: "shadows",
    beforeLabel: "Off",
    afterLabel: "Ultra",
    media: {
      kind: "image",
      beforeSrc: modShadowsOff,
      afterSrc: modShadowsUltra,
      altBefore: "Shadows off removes cast character shadows from the ground on pl_upward.",
      altAfter: "Shadows ultra renders crisp real-time character shadows on the ground.",
    },
  },
  phong: {
    id: "phong",
    beforeLabel: "Off",
    afterLabel: "Rim",
    media: {
      kind: "image",
      beforeSrc: modPhongOff,
      afterSrc: modPhongRim,
      altBefore: "Phong off renders flat matte character and weapon surfaces.",
      altAfter:
        "Phong rim adds specular sheen and rim lighting along characters and metallic weapons.",
    },
  },
  "3dsky": {
    id: "3dsky",
    beforeLabel: "Off",
    afterLabel: "On",
    media: {
      kind: "image",
      beforeSrc: mod3dskyOff,
      afterSrc: mod3dskyOn,
      altBefore:
        "3D sky off removes distant terrain, ocean, and structures beyond the playable map.",
      altAfter:
        "3D sky on renders the full distant coastline, hills, and water tower outside pl_upward.",
    },
  },
  post_processing: {
    id: "post_processing",
    beforeLabel: "Off",
    afterLabel: "Vivid",
    media: {
      kind: "image",
      beforeSrc: modPpOff,
      afterSrc: modPpVivid,
      altBefore: "Post-processing off disables HDR bloom on bright sunlit roofs and cliffs.",
      altAfter: "Post-processing vivid adds warm HDR sunlight bloom across bright surfaces.",
    },
  },
  water: {
    id: "water",
    beforeLabel: "Very low",
    afterLabel: "Ultra",
    media: {
      kind: "image",
      beforeSrc: modWaterLow,
      afterSrc: modWaterUltra,
      altBefore: "Water very low draws a simplified flat opaque moat on ctf_2fort.",
      altAfter: "Water ultra renders detailed reflections and ripples across the ctf_2fort moat.",
    },
  },
  texture_quality: {
    id: "texture_quality",
    beforeLabel: "Low",
    afterLabel: "Ultra",
    media: {
      kind: "image",
      beforeSrc: modTexLow,
      afterSrc: modTexUltra,
      altBefore: "Texture quality low softens wooden walls, ground dirt, and barn signage.",
      altAfter: "Texture quality ultra keeps full-resolution wood grain and crisp wall detail.",
    },
  },
  texture_filter: {
    id: "texture_filter",
    beforeLabel: "Blocky",
    afterLabel: "Aniso 16x",
    media: {
      kind: "image",
      beforeSrc: modFilterLow,
      afterSrc: modFilterUltra,
      altBefore:
        "Blocky texture filtering disables smoothing for pixelated wooden beams and planks.",
      altAfter: "16x anisotropic filtering keeps oblique bridge planks and beams crisp and smooth.",
    },
  },
  anti_aliasing: {
    id: "anti_aliasing",
    beforeLabel: "Off",
    afterLabel: "MSAA",
    media: {
      kind: "image",
      beforeSrc: modAaLow,
      afterSrc: modAaUltra,
      altBefore: "Anti-aliasing off shows stair-stepped edges on diagonal fences and bridge beams.",
      altAfter: "Anti-aliasing on smooths diagonal fences, roof edges, and distant wires.",
    },
  },
  decals_art: {
    id: "decals_art",
    beforeLabel: "Off",
    afterLabel: "On",
    media: {
      kind: "image",
      beforeSrc: modTexLow,
      afterSrc: modTexUltra,
      altBefore: "Map decals off removes painted wall signs like Keep Out and Warning Unsafe.",
      altAfter: "Map decals on preserves all map signage and wall markings.",
    },
  },
  ropes: {
    id: "ropes",
    beforeLabel: "Off",
    afterLabel: "Ultra",
    media: {
      kind: "image",
      beforeSrc: modAaLow,
      afterSrc: modAaUltra,
      altBefore: "Ropes off removes overhead powerlines and hanging cables.",
      altAfter: "Ropes ultra draws overhead powerlines across the ctf_2fort skyline.",
    },
  },
};

export const TF2_FOV_PREVIEW_SRC = fov90;

export const TF2_COMBAT_PREVIEWS: Readonly<Record<"damage" | "batching", Tf2BeforeAfterSpec>> = {
  damage: {
    id: "damage",
    beforeLabel: "Off",
    afterLabel: "On",
    media: {
      kind: "image",
      beforeSrc: combatDmgOff,
      afterSrc: combatBatchOn,
      altBefore: "Damage numbers off shows no floating damage total when hitting an enemy.",
      altAfter: "Damage numbers on shows the floating -72 damage total directly above the enemy.",
    },
  },
  batching: {
    id: "batching",
    beforeLabel: "Separate",
    afterLabel: "Combined",
    media: {
      kind: "image",
      beforeSrc: combatBatchOff,
      afterSrc: combatBatchOn,
      altBefore: "Uncombined rapid hits stack separate -24 damage numbers on top of each other.",
      altAfter: "Combined damage numbers add rapid hits into one clean -72 total.",
    },
  },
};

export const TF2_VIEWMODEL_FRAMES: ViewmodelCaptureFrames = {
  background: fov90,
  rightNormal: {
    54: vmNormal54,
    70: vmNormal70,
    90: vmNormal90,
    110: vmNormal110,
  },
  rightMin: {
    54: vmMin54,
    70: vmMin70,
    90: vmMin90,
    110: vmMin110,
  },
  leftNormal: {
    54: vmLeftNormal54,
    70: vmLeftNormal70,
    90: vmLeftNormal90,
    110: vmLeftNormal110,
  },
  leftMin: {
    54: vmLeftMin54,
    70: vmLeftMin70,
    90: vmLeftMin90,
    110: vmLeftMin110,
  },
};

export const CASUAL_ADDON_PREVIEWS: Readonly<Record<string, Tf2BeforeAfterSpec>> = {
  [DIRECT_FLAT_TEXTURES_ID]: {
    id: "flat-textures",
    beforeLabel: "Stock TF2",
    afterLabel: "Flat Textures v1",
    media: {
      kind: "image",
      beforeSrc: fov90,
      afterSrc: casualFlatAfter,
      altBefore: "Stock TF2 map surfaces on pl_upward with full rocky and wooden textures.",
      altAfter:
        "Flat Textures v1 simplifies world surfaces to clean solid colors for player silhouette contrast.",
    },
  },
  [DIRECT_DEVELOPER_TEXTURES_ID]: {
    id: "developer-textures",
    beforeLabel: "Stock TF2",
    afterLabel: "Developer Textures v2",
    media: {
      kind: "image",
      beforeSrc: fov90,
      afterSrc: casualDevAfter,
      altBefore: "Stock TF2 map surfaces on pl_upward.",
      altAfter:
        "Developer Textures Overhaul v2 replaces world materials with a neutral grey grid for crisp visibility.",
    },
  },
  [DIRECT_BURNING_OVERLAY_ID]: {
    id: "no-burning-overlay",
    beforeLabel: "Stock burning",
    afterLabel: "No Burning Overlay",
    media: {
      kind: "image",
      beforeSrc: casualBurningBefore,
      afterSrc: casualBurningAfter,
      altBefore: "Stock TF2 draws orange-red flames around the edges of the screen while on fire.",
      altAfter:
        "No Burning Overlay removes the screen-edge fire vignette while keeping sightlines clear.",
    },
  },
  [DIRECT_SENTRY_OVERLAY_ID]: {
    id: "no-sentry-shield-overlay",
    beforeLabel: "Stock Wrangler shield",
    afterLabel: "No Sentry Shield Overlay",
    media: {
      kind: "image",
      beforeSrc: casualSentryBefore,
      afterSrc: casualSentryAfter,
      altBefore: "Stock TF2 renders an opaque blue energy dome around a wrangled Level 3 Sentry.",
      altAfter:
        "No Sentry Shield Overlay clears the dome texture so targets behind the sentry stay visible.",
    },
  },
};

export const CROSSHAIR_TF2_BACKDROPS = {
  upward: { label: "Upward mid-fight", src: fov90 },
  sky: { label: "Bright sky", src: xhairSky },
  indoor: { label: "Dark interior", src: xhairIndoor },
} as const;
