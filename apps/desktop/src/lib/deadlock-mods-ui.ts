import type {
  DeadlockModConflict,
  DeadlockModSource,
  DeadlockModSwitch,
  DeadlockModView,
  DeadlockSceneHero,
  DeadlockSceneMod,
  DeadlockSceneState,
  DeadlockSceneTouch,
} from "./bridge";
import { modRemovalNote } from "./mods-ui";

/** Mods to turn on or off, and the order when that changes too. The first mod wins. */
export type DeadlockModChange = { switches?: DeadlockModSwitch[]; order?: string[] };

export type HeroPart = "looks" | "sounds";
type Kind = DeadlockSceneTouch["kind"];

const LOOKS: readonly Kind[] = ["model", "texture", "effect", "portrait"];
const inPart = (kind: Kind, part: HeroPart) =>
  part === "looks" ? LOOKS.includes(kind) : kind === "sound";

/** What a mod changes about one hero, among looks or sounds. */
function heroTouches(mod: DeadlockSceneMod, hero: string, part: HeroPart) {
  return mod.touches.filter((touch) => touch.hero === hero && inPart(touch.kind, part));
}

const heroesOf = (mod: DeadlockSceneMod): string[] => [
  ...new Set(mod.touches.flatMap(({ hero }) => (hero ? [hero] : []))),
];

/** Whether one mod in front leaves nothing to see or hear of what the other does to the hero. */
function replaces(
  front: DeadlockSceneMod,
  mod: DeadlockSceneMod,
  hero: string,
  part: HeroPart,
): boolean {
  const shared = (kind: Kind) =>
    mod.shares
      .filter((share) => share.id === front.id && share.hero === hero && share.kind === kind)
      .reduce((sum, { files }) => sum + files, 0);
  const own = heroTouches(mod, hero, part);
  if (own.length === 0) return false;
  // Another model of the hero stands in for all of the first one.
  if (part === "looks" && shared("model") > 0) return true;
  return own.every(({ kind, files }) => shared(kind) >= files);
}

/** What the mods change, as they are switched right now and in the order they win. */
export function sceneModsNow(
  state: DeadlockSceneState | null,
  mods: readonly DeadlockModView[],
): DeadlockSceneMod[] {
  return mods.flatMap(({ id, name, enabled }) => {
    const read = state?.mods.find((mod) => mod.id === id);
    return read ? [{ ...read, name, enabled }] : [];
  });
}

/** Those that change how a hero looks or sounds. */
export function heroMods(
  mods: readonly DeadlockSceneMod[],
  hero: string,
  part: HeroPart,
): DeadlockSceneMod[] {
  return mods.filter((mod) => heroTouches(mod, hero, part).length > 0);
}

/** Which mods that are on do nothing for the hero, each with the name of the one in front. */
export function heroCovered(
  mods: readonly DeadlockSceneMod[],
  hero: string,
  part: HeroPart,
): Map<string, string> {
  const on = mods.filter(({ enabled }) => enabled);
  const covered = new Map<string, string>();
  on.forEach((mod, index) => {
    const front = on.slice(0, index).find((other) => replaces(other, mod, hero, part));
    if (front) covered.set(mod.id, front.name);
  });
  return covered;
}

/**
 * What choosing a mod for a hero does: it goes on in front of those it shares files
 * with, and one whose place it takes goes off, unless that one does more than this.
 * Null chooses the game's own.
 */
export function heroModChange(
  mods: readonly DeadlockSceneMod[],
  hero: string,
  part: HeroPart,
  pickedId: string | null,
): DeadlockModChange {
  const picked = mods.find(({ id }) => id === pickedId);
  if (!picked) {
    const on = heroMods(mods, hero, part).filter(({ enabled }) => enabled);
    return { switches: on.map(({ id }) => ({ id, enabled: false })) };
  }
  if (picked.enabled && !heroCovered(mods, hero, part).has(picked.id))
    return { switches: [{ id: picked.id, enabled: false }] };

  const meets = new Set(
    picked.shares
      .filter((share) => share.hero === hero && inPart(share.kind, part))
      .map(({ id }) => id),
  );
  const met = mods.filter((mod) => mod.enabled && mod.id !== picked.id && meets.has(mod.id));
  const off = met.filter(
    (mod) =>
      replaces(picked, mod, hero, part) &&
      mod.touches.every(
        ({ kind, hero: whose }) =>
          kind === "other" || (whose === hero && (part === "looks" || kind === "sound")),
      ),
  );
  const switches = off.map(({ id }) => ({ id, enabled: false }));
  if (!picked.enabled) switches.push({ id: picked.id, enabled: true });
  const order = mods.map(({ id }) => id);
  const front = order.findIndex((id) => met.some((mod) => mod.id === id && !off.includes(mod)));
  if (front === -1 || order.indexOf(picked.id) < front) return { switches };
  const next = order.filter((id) => id !== picked.id);
  next.splice(front, 0, picked.id);
  return { switches, order: next };
}

/** The change that puts mods just installed for a hero in the place of those they replace. */
export function heroModsArrived(
  mods: readonly DeadlockSceneMod[],
  hero: string,
  arrived: readonly string[],
): DeadlockModChange {
  let now = [...mods];
  for (const id of arrived)
    for (const part of ["looks", "sounds"] as const) {
      if (!heroMods(now, hero, part).some((mod) => mod.id === id && mod.enabled)) continue;
      const { switches = [], order } = heroModChange(
        now.map((mod) => (mod.id === id ? { ...mod, enabled: false } : mod)),
        hero,
        part,
        id,
      );
      now = now.map((mod) => {
        const change = switches.find((entry) => entry.id === mod.id);
        return change ? { ...mod, enabled: change.enabled } : mod;
      });
      if (order) now = order.flatMap((key) => now.find((mod) => mod.id === key) ?? []);
    }
  const switches = now.flatMap(({ id, enabled }) =>
    mods.some((mod) => mod.id === id && mod.enabled !== enabled) ? [{ id, enabled }] : [],
  );
  const moved = now.some(({ id }, index) => mods[index].id !== id);
  return { switches, ...(moved ? { order: now.map(({ id }) => id) } : {}) };
}

/** The change that lets mods just installed win over those that have the same files. */
export function modsArrived(
  ids: readonly string[],
  arrived: readonly string[],
  conflicts: readonly DeadlockModConflict[],
): DeadlockModChange {
  const winners = conflicts
    .filter(({ winnerId, loserId }) => arrived.includes(loserId) && !arrived.includes(winnerId))
    .map(({ winnerId }) => winnerId);
  const front = ids.findIndex((id) => winners.includes(id));
  if (front === -1) return {};
  const isNew = (id: string) => arrived.includes(id);
  const rest = ids.slice(front).filter((id) => !isNew(id));
  return { order: [...ids.slice(0, front), ...ids.slice(front).filter(isNew), ...rest] };
}

const ONLY_WORDS: Partial<Record<Kind, string>> = {
  texture: "textures",
  effect: "effects",
  portrait: "portraits",
};

/** A few words for what a mod's name may not say. */
export function heroModNote(mod: DeadlockSceneMod, hero: string, part: HeroPart): string | null {
  const notes: string[] = [];
  const kinds = heroTouches(mod, hero, part).map(({ kind }) => kind);
  if (part === "looks" && !kinds.includes("model")) {
    const words = LOOKS.filter((kind) => kinds.includes(kind)).flatMap(
      (kind) => ONLY_WORDS[kind] ?? [],
    );
    if (words.length > 0) notes.push(`Only ${words.join(" and ")}`);
  }
  const other = part === "looks" ? "sounds" : "looks";
  if (heroTouches(mod, hero, other).length > 0)
    notes.push(other === "sounds" ? "Sounds too" : "Changes the look too");
  const many = heroesOf(mod).length;
  if (many > 1) notes.push(`Changes ${many} heroes`);
  return notes.join(" · ") || null;
}

/** Whether pointing at a mod can show something new on the hero in the scene. */
export function heroModShows(mod: DeadlockSceneMod, hero: string): boolean {
  return heroTouches(mod, hero, "looks").some(({ kind }) => kind === "model" || kind === "texture");
}

/* ---- making a change and taking it back ---- */

/** `ids` with those that `wanted` names in its order; all others keep their place. */
export function arranged(ids: readonly string[], wanted: readonly string[]): string[] {
  const queue = wanted.filter((id) => ids.includes(id));
  return ids.map((id) => (wanted.includes(id) ? (queue.shift() ?? id) : id));
}

/** The mods with a change made, in their new order. */
export function changedMods(
  mods: readonly DeadlockModView[],
  { switches = [], order }: DeadlockModChange,
): DeadlockModView[] {
  const next = mods.map((mod) => {
    const change = switches.find(({ id }) => id === mod.id);
    return change && change.enabled !== mod.enabled ? { ...mod, enabled: change.enabled } : mod;
  });
  if (!order) return next;
  const ids = arranged(
    next.map(({ id }) => id),
    order,
  );
  return ids.flatMap((id) => next.find((mod) => mod.id === id) ?? []);
}

/**
 * What puts a change back, as the mods are now: mods that are gone are left out,
 * and those installed since keep their place. Null when nothing is left to do.
 */
export function changeBack(
  before: readonly DeadlockModView[],
  { switches = [], order }: DeadlockModChange,
  now: readonly DeadlockModView[],
): DeadlockModChange | null {
  const back = switches.flatMap(({ id, enabled }) => {
    const was = before.find((mod) => mod.id === id);
    const is = now.find((mod) => mod.id === id);
    return was && is && was.enabled !== enabled && is.enabled === enabled
      ? [{ id, enabled: was.enabled }]
      : [];
  });
  const ids = now.map(({ id }) => id);
  const earlier = before.map(({ id }) => id);
  const placed = order ? arranged(ids, earlier) : ids;
  const moved = placed.some((id, index) => id !== ids[index]);
  if (back.length === 0 && !moved) return null;
  return { switches: back, ...(moved ? { order: placed } : {}) };
}

/* ---- the Mods page ---- */

export type DeadlockModGroup = {
  id: string;
  title?: string;
  hero?: string;
  mods: DeadlockModView[];
};

const SHARED_GROUPS = [
  { id: "several", title: "Several heroes" },
  { id: "sounds", title: "Sounds" },
  { id: "hud", title: "HUD" },
  { id: "map", title: "Map" },
  { id: "other", title: "Other" },
] as const;

/** Where a mod belongs: its one hero, or what it changes in the game. */
function groupOf(mod: DeadlockSceneMod | undefined, source: DeadlockModSource): string {
  if (source.kind === "hitsoundPack") return "sounds";
  if (source.kind === "hpBarPack") return "hud";
  if (!mod) return "other";
  const heroes = heroesOf(mod);
  if (heroes.length === 1) return `hero:${heroes[0]}`;
  const kinds = mod.touches.map(({ kind }) => kind);
  if (kinds.length > 0 && kinds.every((kind) => kind === "sound")) return "sounds";
  if (kinds.includes("hud")) return "hud";
  if (kinds.includes("map")) return "map";
  if (kinds.some((kind) => LOOKS.includes(kind))) return "several";
  return kinds.includes("sound") ? "sounds" : "other";
}

/** The mods by hero from A to Z, then those that belong to no single hero. */
export function groupDeadlockMods(
  mods: readonly DeadlockModView[],
  state: DeadlockSceneState | null,
): DeadlockModGroup[] {
  if (!state) return mods.length > 0 ? [{ id: "all", mods: [...mods] }] : [];
  const read = new Map(state.mods.map((mod) => [mod.id, mod]));
  const byGroup = new Map<string, DeadlockModView[]>();
  for (const mod of mods) {
    const id = groupOf(read.get(mod.id), mod.source);
    byGroup.set(id, [...(byGroup.get(id) ?? []), mod]);
  }
  const heroes = [...byGroup.keys()]
    .filter((id) => id.startsWith("hero:"))
    .map((id) => {
      const hero = id.slice("hero:".length);
      return { id, hero, title: heroName(state.heroes, hero) };
    })
    .sort((a, b) => a.title.localeCompare(b.title));
  return [...heroes, ...SHARED_GROUPS].flatMap((group) => {
    const own = byGroup.get(group.id);
    return own ? [{ ...group, mods: own }] : [];
  });
}

export function heroName(heroes: readonly DeadlockSceneHero[], id: string): string {
  return heroes.find((hero) => hero.id === id)?.name ?? "Another hero";
}

/** The mods whose name, author, file or heroes have the words. */
export function findDeadlockMods(
  mods: readonly DeadlockModView[],
  state: DeadlockSceneState | null,
  term: string,
): DeadlockModView[] {
  const words = term.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...mods];
  return mods.filter((mod) => {
    const read = state?.mods.find(({ id }) => id === mod.id);
    const heroes = read ? heroesOf(read).map((id) => heroName(state?.heroes ?? [], id)) : [];
    const about = [mod.name, mod.author, mod.originalName, ...heroes].join(" ").toLowerCase();
    return words.every((word) => about.includes(word));
  });
}

/** One mod and those it wins over, or those it loses to. */
export type ModClash = { id: string; wins: boolean; with: DeadlockModConflict[] };

/** Who beats whom among the mods that are on, with as few mods named twice as can be. */
export function modClashes(
  mods: readonly DeadlockModView[],
  conflicts: readonly DeadlockModConflict[],
): ModClash[] {
  const order = mods.filter(({ enabled }) => enabled).map(({ id }) => id);
  let left = conflicts.filter(
    ({ winnerId, loserId }) => order.includes(winnerId) && order.includes(loserId),
  );
  const clashes: ModClash[] = [];
  while (left.length > 0) {
    const [most] = order
      .flatMap((id) => [
        { id, wins: true, with: left.filter(({ winnerId }) => winnerId === id) },
        { id, wins: false, with: left.filter(({ loserId }) => loserId === id) },
      ])
      .sort((a, b) => b.with.length - a.with.length || Number(b.wins) - Number(a.wins));
    left = left.filter((conflict) => !most.with.includes(conflict));
    clashes.push({ ...most, with: most.with.sort((a, b) => b.sharedCount - a.sharedCount) });
  }
  return clashes.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

/** `ids` with one of them moved right before or after another. */
export function movedBeside(
  ids: readonly string[],
  id: string,
  other: string,
  side: "before" | "after",
): string[] {
  const next = ids.filter((entry) => entry !== id);
  next.splice(next.indexOf(other) + (side === "after" ? 1 : 0), 0, id);
  return next;
}

/** Longer than this, it is an author's note about the file and not its name. */
const LONG_PART = 30;
const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export type ModName = { name: string; part?: string };

/** A listing with several files names each mod after both; the file's part tells them apart. */
export function modNames(mods: readonly { id: string; name: string }[]): (id: string) => ModName {
  const split = mods.map(({ id, name }) => {
    const at = name.indexOf(" — ");
    return at > 0 ? { id, name: name.slice(0, at), part: name.slice(at + 3) } : { id, name };
  });
  const names = new Map<string, ModName>();
  for (const { id, name, part } of split) {
    const alone = split.filter((other) => other.name === name).length === 1;
    const says =
      part && !letters(name).includes(letters(part)) && (part.length <= LONG_PART || !alone);
    names.set(id, says ? { name, part } : { name });
  }
  return (id) => names.get(id) ?? { name: "" };
}

/** What an update of the game or of execs did to a mod, in few words and in all of them. */
export function modTrouble(
  mod: DeadlockModView,
): { problem: string; note: string | null } | undefined {
  const issues = mod.layoutIssues ?? [];
  if (issues.length > 0) {
    const files = issues.map(({ layoutPath, missingIds }) => {
      const file = layoutPath.replace(/^panorama\/layout\//i, "").replace(/\.vxml_c$/i, ".xml");
      return `${file} has no ${missingIds.join(", ") || "panel the game needs"}`;
    });
    return {
      problem: "Older than Deadlock's last update",
      note: `It can break the game's menus: ${files.join("; ")}.`,
    };
  }
  if (mod.packOutdated) {
    const where = { hpBarPack: "HUD", hitsoundPack: "Sounds", perfMod: "Graphics" };
    const page = where[mod.source.kind as keyof typeof where] ?? "Graphics";
    return { problem: `Out of date · save it again under ${page}`, note: null };
  }
  if (mod.clientMismatch && mod.builtForClient)
    return { problem: `Made for Deadlock build ${mod.builtForClient}`, note: null };
  return undefined;
}

/** How to get a mod back after removing it. */
export function deadlockModRemovalNote({ kind }: DeadlockModSource): string {
  switch (kind) {
    case "hitsoundPack":
      return "Your hit sounds go back to Deadlock's own.";
    case "hpBarPack":
      return "Your health bars go back to Deadlock's own.";
    case "perfMod":
      return "You can turn it on again on the Graphics page.";
    case "gameBanana":
      return modRemovalNote({ kind: "gamebanana", id: 0, url: "" });
    case "external":
      return modRemovalNote({ kind });
    case "local":
      return modRemovalNote(undefined);
  }
}
