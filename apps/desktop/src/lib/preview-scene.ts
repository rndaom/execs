import type {
  GameBananaMod,
  ModRecord,
  SceneLook,
  SceneMod,
  SceneSlot,
  SceneState,
  SceneWeapon,
} from "./bridge";
import { standInCharacter, standInHands, standInPlace } from "./preview-packs";

type Entry = [item: number, name: string, slot: SceneSlot, category?: number];

const PLAYER_MODELS: Record<string, number> = {
  scout: 7963,
  soldier: 7961,
  pyro: 7957,
  demoman: 7969,
  heavy: 7955,
  engineer: 7959,
  medic: 7965,
  sniper: 7967,
  spy: 7953,
};

const WEAPONS: Record<string, Entry[]> = {
  scout: [
    [13, "Scattergun", "primary", 7972],
    [45, "Force-A-Nature", "primary"],
    [23, "Pistol", "secondary"],
    [0, "Bat", "melee", 7983],
  ],
  soldier: [
    [18, "Rocket Launcher", "primary"],
    [10, "Shotgun", "secondary"],
    [6, "Shovel", "melee"],
  ],
  pyro: [
    [21, "Flame Thrower", "primary"],
    [12, "Shotgun", "secondary"],
    [2, "Fire Axe", "melee"],
  ],
  demoman: [
    [19, "Grenade Launcher", "primary"],
    [20, "Stickybomb Launcher", "secondary"],
    [1, "Bottle", "melee"],
  ],
  heavy: [
    [15, "Minigun", "primary"],
    [11, "Shotgun", "secondary"],
    [5, "Fists", "melee"],
  ],
  engineer: [
    [9, "Shotgun", "primary"],
    [22, "Pistol", "secondary"],
    [7, "Wrench", "melee"],
    [25, "Construction PDA", "pda", 8146],
    [26, "Destruction PDA", "pda2", 8146],
    [28, "Toolbox", "building", 7998],
  ],
  medic: [
    [17, "Syringe Gun", "primary"],
    [29, "Medi Gun", "secondary", 7999],
    [8, "Bonesaw", "melee"],
  ],
  sniper: [
    [14, "Sniper Rifle", "primary"],
    [16, "SMG", "secondary"],
    [3, "Kukri", "melee"],
  ],
  spy: [
    [24, "Revolver", "secondary"],
    [4, "Knife", "melee"],
    [30, "Invis Watch", "pda2"],
    [735, "Sapper", "building"],
  ],
};

/** The scene's shapes for a profile without a game behind it. */
export function previewSceneState(): SceneState {
  return {
    available: true,
    classes: Object.entries(WEAPONS).map(([id, weapons]) => ({
      id,
      category: PLAYER_MODELS[id],
      mods: [],
      weapons: weapons.map(([item, name, slot, category], index) => ({
        item,
        name,
        slot,
        stock: weapons.findIndex((entry) => entry[2] === slot) === index,
        category: category ?? null,
        mods: [],
      })),
    })),
    mods: [],
    places: [{ id: "yard", name: "Yard", kind: "yard" }],
  };
}

export function sceneModRecord(mod: SceneMod): ModRecord {
  return {
    id: mod.id,
    name: mod.name,
    source: /^\d+$/.test(mod.id)
      ? {
          kind: "gamebanana",
          id: Number(mod.id),
          url: `https://gamebanana.com/mods/${mod.id}`,
        }
      : { kind: mod.id.startsWith("external-") ? "external" : "local" },
    pack: `${mod.id}.vpk`,
    files: 1,
    bytes: 1_000_000,
    installedAt: "2026-01-01T00:00:00Z",
    ...(mod.enabled ? {} : { inactivePack: `${mod.id}.vpk` }),
  };
}

export async function read(path: string): Promise<Response | null> {
  try {
    const response = await fetch(`/.scene/${path}`);
    return response.ok ? response : null;
  } catch {
    return null;
  }
}

/** Exported packs behind `pnpm dev`; null when the `.scene` folder has none. */
export async function readExportedScene(): Promise<SceneState | null> {
  if (!import.meta.env.DEV || import.meta.env.MODE === "test") return null;
  const response = await read("state.json");
  if (!response) return null;
  const scene = (await response.json()) as SceneState;
  const extra = await read("state-extra.json");
  if (!extra) return scene;
  // What the exported scene doesn't know yet, kept apart so a new export doesn't lose it.
  const { places, weapons } = (await extra.json()) as {
    places: SceneState["places"];
    weapons: Record<string, Pick<SceneWeapon, "script" | "crosshair" | "ammo">>;
  };
  return {
    ...scene,
    places: scene.places.length < places.length ? places : scene.places,
    classes: scene.classes.map((entry) => ({
      ...entry,
      weapons: entry.weapons.map((weapon) => ({
        ...weapons[`${entry.id}-${weapon.item}`],
        ...weapon,
      })),
    })),
  };
}

/** The mods a look leaves on, the ones it adds first. Exported packs hold one mod each. */
export function modsIn(look: SceneLook | null, enabled: readonly string[]): string[] {
  if (look?.kind !== "with") return [...enabled];
  const rest = enabled.filter((id) => !look.on.includes(id) && !look.off.includes(id));
  return [...look.on, ...rest];
}

/** The HUDs a `.scene` folder usually has; any other HUD borrows one of them. */
const HUD_STAND_INS = ["7hud", "flawhud", "m0rehud-original", "hypnotizehud", "m0rehud"];

function hudPacks(id: string): string[] {
  const name = id.split("/").pop() ?? id;
  const sum = [...name].reduce((total, letter) => total + letter.charCodeAt(0), 0);
  return [name, HUD_STAND_INS[sum % HUD_STAND_INS.length], "stock"];
}

/** The first exported pack that exists: each mod in turn, the untouched game, then plain shapes. */
export async function readExportedPack(
  folder: "character" | "hands" | "prop" | "hud" | "place",
  name: string,
  look: SceneLook | null,
  enabledMods: readonly string[] = [],
): Promise<ArrayBuffer> {
  if (import.meta.env.DEV) {
    const looks =
      look === null
        ? [""]
        : look.kind === "mod"
          ? [`mod-${look.id}`, "stock"]
          : look.kind === "stock"
            ? ["stock"]
            : look.kind === "hud" || look.kind === "hudCopy"
              ? hudPacks(look.id)
              : [
                  ...modsIn(look, enabledMods).flatMap((id) => [`mod-${id}`, id]),
                  "stock",
                  "profile",
                ];
    // A weapon without a pack of its own still shows the class.
    const names = [name];
    if (folder === "character") names.push(name.replace(/-.*/, "-own"));
    for (const candidate of names) {
      for (const entry of looks) {
        const file = [candidate, entry].filter(Boolean).join("-");
        const response = await read(`${folder}/${file}.pack`);
        if (response) return response.arrayBuffer();
      }
    }
  }
  const [cls = "", item] = name.split("-");
  const modded =
    look?.kind === "mod" ||
    ((look?.kind === "profile" || look?.kind === "with") && modsIn(look, enabledMods).length > 0);
  if (folder === "place") return standInPlace();
  if (folder === "character") return standInCharacter(cls, Number(item) || null, modded);
  if (folder === "hands") return standInHands(cls, Number(item) || null, modded);
  throw new Error("This is not part of the preview.");
}

/** The font a HUD draws its crosshairs in, exported beside its pack. */
export async function readExportedFont(hud: string): Promise<ArrayBuffer> {
  const response = import.meta.env.DEV ? await read(`hud/${hud}.font`) : null;
  if (!response) throw new Error("This is not part of the preview.");
  return response.arrayBuffer();
}

const listings = new Map<number, GameBananaMod>();

/** A listing seen in a saved page, so it can be installed in the preview. */
export function exportedListing(id: number): GameBananaMod | undefined {
  return listings.get(id);
}

/** The scene with the preview's own installs added where their listings belong. */
export function previewSceneFor(scene: SceneState, records: readonly ModRecord[]): SceneState {
  const added = records.flatMap((record) => {
    if (record.source.kind !== "gamebanana" || scene.mods.some((mod) => mod.id === record.id))
      return [];
    const listing = listings.get(record.source.id);
    return listing
      ? [{ record, category: listing.subCategoryId ?? listing.categoryId, listing }]
      : [];
  });
  const idsFor = (category: number | null | undefined) =>
    added.filter((entry) => entry.category === category).map(({ record }) => record.id);
  const known = [
    ...scene.mods,
    ...added.map(
      ({ record, category, listing }): SceneMod => ({
        id: record.id,
        name: record.name,
        enabled: true,
        picture: listing.thumb,
        manage: "switch",
        note: null,
        touches: scene.classes.flatMap((entry) => [
          ...(entry.category === category
            ? [{ kind: "body" as const, class: entry.id, by: ["model" as const] }]
            : []),
          ...entry.weapons
            .filter((weapon) => weapon.category === category)
            .map((weapon) => ({
              kind: "weapon" as const,
              name: weapon.name,
              class: entry.id,
              item: weapon.item,
              by: ["model" as const],
            })),
        ]),
      }),
    ),
  ];
  return {
    ...scene,
    classes: scene.classes.map((entry) => ({
      ...entry,
      mods: [...entry.mods, ...idsFor(entry.category)],
      weapons: entry.weapons.map((weapon) => ({
        ...weapon,
        mods: weapon.category ? [...weapon.mods, ...idsFor(weapon.category)] : weapon.mods,
      })),
    })),
    mods: known.flatMap((mod) => {
      const record = records.find((candidate) => candidate.id === mod.id);
      // A pack the profile has no record of is only ever shown.
      if (!record) return mod.manage === null ? [mod] : [];
      return [{ ...mod, manage: mod.manage ?? "switch", enabled: !record.inactivePack }];
    }),
  };
}

/** A saved GameBanana page for one category, so its pictures can be checked offline. */
export async function readExportedListing(
  category: number | null,
  page: number,
): Promise<GameBananaMod[] | null> {
  if (!import.meta.env.DEV || import.meta.env.MODE === "test" || category === null) return null;
  const response = await read(`gamebanana/${category}-${page}.json`);
  if (!response) return null;
  const records = (await response.json()) as GameBananaMod[];
  for (const record of records) {
    record.downloads ??= null;
    record.likes ??= null;
    record.views ??= null;
    listings.set(record.id, record);
  }
  return records;
}

type Pixels = { width: number; height: number; rgba: number[] };

async function readPixels(path: string): Promise<Pixels | null> {
  const response = await read(path);
  if (!response) return null;
  const bitmap = await createImageBitmap(await response.blob());
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
  return { width: bitmap.width, height: bitmap.height, rgba: Array.from(data) };
}

/** Pictures saved as PNG files, in the shape the native readers return. */
export async function readExportedPictures(
  folder: "icon" | "class" | "crosshair",
  names: readonly string[],
): Promise<Record<string, Pixels>> {
  const pictures: Record<string, Pixels> = {};
  if (!import.meta.env.DEV || import.meta.env.MODE === "test") return pictures;
  for (const name of names) {
    const pixels = await readPixels(`${folder}/${name.replaceAll("/", "_")}.png`);
    if (pixels) pictures[name] = pixels;
  }
  return pictures;
}
