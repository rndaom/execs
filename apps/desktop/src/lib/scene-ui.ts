import { isDrawnBuilding } from "../scene/buildings";
import type {
  ComfigPreset,
  CrosshairRecord,
  ModRecord,
  SceneClass,
  SceneLook,
  SceneMod,
  ScenePlace,
  SceneSlot,
  SceneState,
  SceneTouch,
  SceneWeapon,
  StockCrosshairSprite,
} from "./bridge";

/** The nine classes in the order TF2 lists them. */
export const SCENE_CLASSES = [
  { id: "scout", name: "Scout" },
  { id: "soldier", name: "Soldier" },
  { id: "pyro", name: "Pyro" },
  { id: "demoman", name: "Demoman" },
  { id: "heavy", name: "Heavy" },
  { id: "engineer", name: "Engineer" },
  { id: "medic", name: "Medic" },
  { id: "sniper", name: "Sniper" },
  { id: "spy", name: "Spy" },
] as const;

export type SceneClassId = (typeof SCENE_CLASSES)[number]["id"];

export function isSceneClass(id: unknown): id is SceneClassId {
  return SCENE_CLASSES.some((entry) => entry.id === id);
}

export function sceneClassName(id: SceneClassId): string {
  return SCENE_CLASSES.find((entry) => entry.id === id)?.name ?? id;
}

const SLOTS: SceneSlot[] = ["primary", "secondary", "melee", "pda", "pda2", "building"];

function slotLabel(slot: SceneSlot, cls: string): string {
  switch (slot) {
    case "primary":
      return "Primary";
    case "secondary":
      return "Secondary";
    case "melee":
      return "Melee";
    case "pda":
      return cls === "spy" ? "Disguise" : "PDA";
    case "pda2":
      return "Watch";
    case "building":
      return cls === "spy" ? "Sapper" : "Buildings";
  }
}

/** The tab a weapon is listed under: the Engineer's two PDAs share one. */
export function sceneTab(cls: string, slot: SceneSlot): SceneSlot {
  return cls === "engineer" && slot === "pda2" ? "pda" : slot;
}

export type SceneSlotGroup = { slot: SceneSlot; label: string; weapons: SceneWeapon[] };

/** A class's weapons by tab, the one every player owns first. */
export function sceneSlots(cls: SceneClass | undefined): SceneSlotGroup[] {
  if (!cls) return [];
  return SLOTS.flatMap((slot) => {
    const weapons = cls.weapons
      .filter((weapon) => sceneTab(cls.id, weapon.slot) === slot)
      .sort((a, b) => Number(b.stock) - Number(a.stock));
    return weapons.length > 0 ? [{ slot, label: slotLabel(slot, cls.id), weapons }] : [];
  });
}

export function sceneClass(state: SceneState | null, id: string): SceneClass | undefined {
  return state?.classes.find((entry) => entry.id === id);
}

export function sceneMods(state: SceneState | null, ids: readonly string[]): SceneMod[] {
  if (!state) return [];
  return ids.flatMap((id) => state.mods.find((mod) => mod.id === id) ?? []);
}

/**
 * The installed mods to offer for a class's looks, or for one of its weapons.
 * A weapon mod that also moves the class's hands belongs to the weapon, and a
 * mod today's TF2 ignores still shows where the player will look for it.
 */
export function sceneOffered(
  state: SceneState | null,
  cls: string,
  weapon: SceneWeapon | null,
): SceneMod[] {
  if (!state) return [];
  const linked = weapon ? weapon.mods : (sceneClass(state, cls)?.mods ?? []);
  return state.mods.filter((mod) => {
    if (weapon) return linked.includes(mod.id) || (sceneAtSite({ cls, weapon }) && builds(mod));
    const looks = mod.touches.some(({ kind }) => kind === "body" || kind === "cosmetic");
    const carried = mod.touches.some(({ kind }) => kind === "weapon" || kind === "building");
    return linked.includes(mod.id) && (looks || !carried);
  });
}

/** Whether a mod changes what the Engineer builds. */
function builds(mod: SceneMod): boolean {
  return mod.touches.some(({ kind }) => kind === "building");
}

/** A few words for a mod whose change cannot be seen, here or in Casual. */
export function sceneModNote(mod: SceneMod, subject: SceneSubject): string | null {
  if (mod.note !== "ignored" && sceneModIgnored(mod, subject)) return "TF2 ignores this part";
  if (sceneAtSite(subject) && builds(mod) && seen(mod) && !sceneModShows(mod, subject))
    return "Not drawn here";
  switch (mod.note) {
    case "sound":
      return "Sounds only";
    case "effect":
      return "Effects only";
    case "needsPreload":
      return "Casual needs preloading";
    case "ignored":
      return "TF2 ignores this mod";
    default:
      return null;
  }
}

/** Why a mod is only told about here, instead of being switched with a click. */
export function sceneModFixed(mod: SceneMod, recorded: boolean): string | null {
  if (mod.manage === "switch") return null;
  if (mod.manage === "remove") return mod.enabled ? "Can't be turned off" : "Can't be turned on";
  return recorded ? "In use by Casual setup" : "Not added by execs";
}

/** A mod TF2 ignores, or one with only sounds or effects, leaves the figures as they are. */
function seen({ note }: SceneMod): boolean {
  return note !== "ignored" && note !== "sound" && note !== "effect";
}

/** What the player is choosing between: one class's body, or one of its weapons. */
export type SceneSubject = {
  cls: string;
  weapon: (Pick<SceneWeapon, "item" | "name"> & { slot?: SceneSlot }) | null;
};

/** The Engineer's toolbox stands for all he builds with it. */
export function sceneAtSite({ cls, weapon }: SceneSubject): boolean {
  return cls === "engineer" && weapon?.slot === "building";
}

/** Classes hold the same weapon under different item numbers, so its name decides. */
function touchesWeapon(touch: SceneTouch, cls: string, { name }: { name: string }): boolean {
  return touch.kind === "weapon" && touch.name === name && (touch.class ?? cls) === cls;
}

function touchesOf(mod: SceneMod, { cls, weapon }: SceneSubject): SceneTouch[] {
  return mod.touches.filter((touch) =>
    weapon
      ? touchesWeapon(touch, cls, weapon)
      : touch.kind === "body" && (touch.class ?? cls) === cls,
  );
}

/** Whether TF2 no longer loads what this mod has for the subject, whatever else still works. */
export function sceneModIgnored(mod: SceneMod, subject: SceneSubject): boolean {
  const touches = touchesOf(mod, subject);
  return mod.note === "ignored" || (touches.length > 0 && touches.every(({ ignored }) => ignored));
}

function replaces(mod: SceneMod, subject: SceneSubject): boolean {
  return (
    mod.note !== "ignored" &&
    touchesOf(mod, subject).some((touch) => !touch.ignored && touch.by.includes("model"))
  );
}

/**
 * The mods that are on but out of sight because another one replaces the same
 * model, with the name of that one. TF2 uses the pack first in the alphabet.
 */
export function sceneCovered(
  offered: readonly SceneMod[],
  subject: SceneSubject,
  records: readonly ModRecord[],
): Map<string, string> {
  const pack = ({ id, name }: SceneMod) =>
    (records.find((record) => record.id === id)?.pack ?? name).toLowerCase();
  const [first, ...rest] = offered
    .filter((mod) => mod.enabled && replaces(mod, subject))
    .sort((a, b) => (pack(a) < pack(b) ? -1 : 1));
  return new Map(rest.map((mod) => [mod.id, first.name]));
}

/** Whether the figure looks different with this mod. */
export function sceneModShows(mod: SceneMod, subject: SceneSubject): boolean {
  const { cls, weapon } = subject;
  if (!seen(mod)) return false;
  return mod.touches.some(
    (touch) =>
      !touch.ignored &&
      (touch.by.includes("model") || touch.by.includes("texture")) &&
      (weapon
        ? touchesWeapon(touch, cls, weapon) ||
          (sceneAtSite(subject) && touch.kind === "building" && isDrawnBuilding(touch.name))
        : touch.kind === "body" || touch.kind === "cosmetic"),
  );
}

export type SceneModChange = { id: string; enabled: boolean };

/**
 * The switches behind one click. Only one mod can replace a model at a time,
 * so choosing one turns off the others that replace the same thing, also when it
 * was on already but covered by them. Mods that can't be switched stay as they are.
 */
export function sceneModChanges(
  offered: readonly SceneMod[],
  subject: SceneSubject,
  picked: SceneMod | null,
  covered: ReadonlyMap<string, string> = new Map(),
): SceneModChange[] {
  const switchable = offered.filter(
    (mod) => mod.enabled && mod.manage === "switch" && !sceneModIgnored(mod, subject),
  );
  if (picked === null) {
    return switchable.map(({ id }) => ({ id, enabled: false }));
  }
  if (picked.manage !== "switch") return [];
  const others = replaces(picked, subject)
    ? switchable.filter((mod) => mod.id !== picked.id && replaces(mod, subject))
    : [];
  const off = others.map(({ id }) => ({ id, enabled: false }));
  if (!picked.enabled) return [...off, { id: picked.id, enabled: true }];
  return covered.has(picked.id) && off.length > 0 ? off : [{ id: picked.id, enabled: false }];
}

/**
 * What one figure is drawn from, as one string: it changes only when a mod
 * for that class, for the weapon in its hands or for what it builds, is turned on, off or replaced.
 */
export function sceneFigureKey(
  state: SceneState | null,
  records: readonly ModRecord[],
  profileId: string | null,
  cls: string,
  item: number | null,
): string {
  const entry = sceneClass(state, cls);
  // Without a choice a class holds one of its first weapons, not always the primary.
  const weapons = (entry?.weapons ?? []).filter((weapon) =>
    item === null ? weapon.stock : weapon.item === item,
  );
  const [held] = weapons;
  const site = item !== null && held && sceneAtSite({ cls, weapon: held });
  const built = site ? (state?.mods ?? []).filter(builds).map(({ id }) => id) : [];
  const linked = [...(entry?.mods ?? []), ...weapons.flatMap((weapon) => weapon.mods), ...built];
  const on = sceneMods(state, linked)
    .filter((mod) => mod.enabled && seen(mod))
    .map((mod) => {
      const record = records.find((candidate) => candidate.id === mod.id);
      return `${mod.id}@${record?.installedAt ?? ""}:${record?.bytes ?? ""}`;
    });
  return [profileId ?? "", ...new Set(on)].sort().join("|");
}

export type SceneWorn = {
  item: number | null;
  look: Exclude<SceneLook, { kind: "hud" }>;
  rev: number;
};

/** A number that changes with the text, for telling the stage that files changed. */
function sceneRev(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return hash >>> 0;
}

const installedAt = (records: readonly ModRecord[], id: string) =>
  records.find((record) => record.id === id)?.installedAt ?? "";

/** One mod alone, or TF2 without any: what the small pictures in a list show. */
export function sceneAlone(
  item: number | null,
  mod: SceneMod | null,
  records: readonly ModRecord[],
): SceneWorn {
  if (!mod) return { item, look: { kind: "stock" }, rev: 0 };
  return {
    item,
    look: { kind: "mod", id: mod.id },
    rev: sceneRev(installedAt(records, mod.id)),
  };
}

/** The class as one click would leave it, with the rest of the profile as it is. */
export function sceneTried(
  item: number | null,
  changes: readonly SceneModChange[],
  figure: string,
  records: readonly ModRecord[],
): SceneWorn {
  const on = changes.filter((change) => change.enabled).map(({ id }) => id);
  const off = changes.filter((change) => !change.enabled).map(({ id }) => id);
  const files = on.map((id) => `${id}@${installedAt(records, id)}`);
  return { item, look: { kind: "with", on, off }, rev: sceneRev([figure, ...files].join("|")) };
}

/** The picture quality the scene shows for a mastercomfig preset. */
export function sceneLevel(
  layer: "vanilla" | "comfig" | null,
  preset: ComfigPreset,
): "stock" | "low" | "medium" | "high" | "ultra" {
  if (layer !== "comfig") return "stock";
  switch (preset) {
    case "ultra":
      return "ultra";
    case "medium":
    case "medium_high":
      return "medium";
    case "low":
    case "very_low":
    case "medium_low":
      return "low";
    default:
      return "high";
  }
}

/** A custom crosshair pack is drawing the crosshair instead of `cl_crosshair_file`. */
export function crosshairPackLive(record: CrosshairRecord | null | undefined): boolean {
  return record != null && !record.inactive;
}

/** What Home remembers between visits. Nothing here reaches TF2 or a profile. */
export type SceneMemory = {
  team: string | null;
  eye: string | null;
  /** The class whose view "Your view" shows. */
  cls: SceneClassId;
  /** The weapon each class was last given. */
  held: Partial<Record<SceneClassId, number>>;
};

const MEMORY_KEY = "execs:home";

export function defaultSceneMemory(): SceneMemory {
  return { team: null, eye: null, cls: "soldier", held: {} };
}

export function readSceneMemory(storage: Pick<Storage, "getItem"> | null): SceneMemory {
  const memory = defaultSceneMemory();
  try {
    const stored: unknown = JSON.parse(storage?.getItem(MEMORY_KEY) ?? "null");
    if (!stored || typeof stored !== "object") return memory;
    const { team, eye, cls, held } = stored as Record<string, unknown>;
    if (typeof team === "string") memory.team = team;
    if (typeof eye === "string") memory.eye = eye;
    if (isSceneClass(cls)) memory.cls = cls;
    if (held && typeof held === "object") {
      for (const [id, item] of Object.entries(held)) {
        if (isSceneClass(id) && Number.isInteger(item)) memory.held[id] = item as number;
      }
    }
  } catch {
    // Unreadable memory starts over.
  }
  return memory;
}

export function writeSceneMemory(
  storage: Pick<Storage, "setItem"> | null,
  memory: SceneMemory,
): void {
  try {
    storage?.setItem(MEMORY_KEY, JSON.stringify(memory));
  } catch {
    // Remembering is a convenience.
  }
}

/** The places for the line-up or for your own view; one that suits both is in either list. */
export function scenePlaces(state: SceneState | null, use: "team" | "view"): ScenePlace[] {
  const places = state?.places ?? [];
  const other = use === "team" ? "view" : "team";
  const fitting = places.filter((place) => place.kind !== other);
  return fitting.length > 0 ? fitting : places;
}

/** The remembered place when it is still offered, or the first one. */
export function scenePlaceId(
  places: readonly ScenePlace[],
  remembered: string | null,
): string | null {
  return (places.find((place) => place.id === remembered) ?? places[0])?.id ?? null;
}

/** The held weapon, when the class still has it. */
export function heldWeapon(
  state: SceneState | null,
  cls: SceneClassId,
  memory: SceneMemory,
): SceneWeapon | null {
  const item = memory.held[cls];
  if (item === undefined) return null;
  return sceneClass(state, cls)?.weapons.find((weapon) => weapon.item === item) ?? null;
}

/** The weapon in your own hands: the chosen one, or the class's first. */
export function viewWeapon(
  state: SceneState | null,
  cls: SceneClassId,
  memory: SceneMemory,
): SceneWeapon | null {
  return (
    heldWeapon(state, cls, memory) ?? sceneSlots(sceneClass(state, cls))[0]?.weapons[0] ?? null
  );
}

const HEALTH: Record<SceneClassId, number> = {
  scout: 125,
  soldier: 200,
  pyro: 175,
  demoman: 175,
  heavy: 300,
  engineer: 125,
  medic: 150,
  sniper: 125,
  spy: 125,
};

export type SceneHudCounts = {
  health: number;
  maxHealth: number;
  /** Absent for a weapon that uses no ammo. */
  ammo?: number;
  reserve?: number | null;
  maxClip?: number;
  maxReserve?: number;
};

/** What the HUD counts for this class and weapon, unhurt and fully loaded. */
export function sceneHudCounts(cls: SceneClassId, weapon: SceneWeapon | null): SceneHudCounts {
  const health = HEALTH[cls];
  const ammo = weapon?.ammo;
  const counts = { health, maxHealth: health };
  if (!ammo) return counts;
  return ammo.clip === null
    ? { ...counts, ammo: ammo.reserve, reserve: null, maxReserve: ammo.reserve }
    : {
        ...counts,
        ammo: ammo.clip,
        reserve: ammo.reserve,
        maxClip: ammo.clip,
        maxReserve: ammo.reserve,
      };
}

/** The key TF2's sheet of weapon crosshairs has among the stock sprites. */
export const CROSSHAIR_SHEET = "sprites/crosshairs";

/** The crosshair a weapon draws by itself, or TF2's plain one where it isn't known. */
export function weaponCrosshair(
  sprites: Readonly<Record<string, StockCrosshairSprite>> | null,
  weapon: SceneWeapon | null,
): StockCrosshairSprite | null {
  const sheet = sprites?.[CROSSHAIR_SHEET];
  const part = weapon?.crosshair;
  if (!sheet || !part || part.x + part.width > sheet.width || part.y + part.height > sheet.height)
    return sprites?.default ?? null;
  const rgba: number[] = [];
  for (let y = part.y; y < part.y + part.height; y++) {
    const start = (y * sheet.width + part.x) * 4;
    for (let i = start; i < start + part.width * 4; i++) rgba.push(sheet.rgba[i] ?? 0);
  }
  return { width: part.width, height: part.height, rgba };
}
