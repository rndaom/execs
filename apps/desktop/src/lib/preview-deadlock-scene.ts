import type {
  DeadlockModConflict,
  DeadlockModView,
  DeadlockSceneHero,
  DeadlockSceneLook,
  DeadlockSceneMod,
  DeadlockScenePlace,
  DeadlockSceneShare,
  DeadlockSceneState,
  DeadlockSceneTouch,
} from "./bridge";
import { standInCharacter } from "./preview-packs";
import { modsIn, read } from "./preview-scene";

type Exported = {
  scene: DeadlockSceneState;
  mods: DeadlockModView[];
  /** Of every two mods, as if both were on. */
  conflicts: DeadlockModConflict[];
};

const HEROES: DeadlockSceneHero[] = [
  { id: "hero_atlas", name: "Abrams", category: 33306 },
  { id: "hero_haze", name: "Haze", category: 33311 },
  { id: "hero_inferno", name: "Infernus", category: 33312 },
  { id: "hero_forge", name: "McGinnis", category: 33317 },
  { id: "hero_gigawatt", name: "Seven", category: 33322 },
  { id: "hero_warden", name: "Warden", category: 33326 },
];

const PLACES: DeadlockScenePlace[] = [{ id: "hideout", name: "Hideout", kind: "hero" }];

/** What the preview's own mods change. */
const TOUCHES: Record<string, DeadlockSceneTouch[]> = {
  "dl-mod-1": [{ kind: "hud", files: 24 }],
  "dl-mod-2": [{ kind: "hud", files: 14 }],
  "dl-mod-3": [{ kind: "sound", files: 18 }],
};
const SHARED_HUD = new Set(["dl-mod-1", "dl-mod-2"]);

let exported: Promise<Exported | null> | null = null;

/** The heroes and mods behind `pnpm dev`; null when the `.scene` folder has none. */
export function readExportedDeadlock(): Promise<Exported | null> | null {
  if (!import.meta.env.DEV || import.meta.env.MODE === "test") return null;
  exported ??= (async () => {
    const [scene, mods, conflicts] = await Promise.all([
      read("deadlock/state.json"),
      read("deadlock/mods.json"),
      read("deadlock/conflicts.json"),
    ]);
    if (!scene) return null;
    return {
      scene: await scene.json(),
      mods: mods ? await mods.json() : [],
      conflicts: conflicts ? await conflicts.json() : [],
    };
  })();
  return exported;
}

/** The conflicts between the mods that are on: the first of two wins. */
export function conflictsAmong(
  all: readonly DeadlockModConflict[],
  enabled: readonly DeadlockModView[],
): DeadlockModConflict[] {
  return all.flatMap((conflict) => {
    const at = [conflict.winnerId, conflict.loserId].map((id) =>
      enabled.findIndex((mod) => mod.id === id),
    );
    if (at.includes(-1)) return [];
    const [winner, loser] = at.sort((a, b) => a - b);
    return [
      {
        ...conflict,
        winnerId: enabled[winner].id,
        winnerName: enabled[winner].name,
        winnerSlot: winner + 1,
        loserId: enabled[loser].id,
        loserName: enabled[loser].name,
        loserSlot: loser + 1,
      },
    ];
  });
}

function touchesOf(
  mod: DeadlockModView,
  heroes: readonly DeadlockSceneHero[],
  categoryOf: (mod: DeadlockModView) => number | null | undefined,
): DeadlockSceneTouch[] {
  const category = categoryOf(mod);
  const hero = heroes.find((entry) => category && entry.category === category);
  return [
    hero
      ? { kind: "model", hero: hero.id, files: mod.filesCount }
      : { kind: "other", files: mod.filesCount },
  ];
}

/** Two mods for one hero are taken to replace the same files. */
function sharesOf(
  mod: DeadlockSceneMod,
  others: readonly DeadlockSceneMod[],
): DeadlockSceneShare[] {
  return others.flatMap((other): DeadlockSceneShare[] => {
    if (other.id === mod.id) return [];
    if (SHARED_HUD.has(mod.id) && SHARED_HUD.has(other.id))
      return [{ id: other.id, kind: "hud" as const, files: 2 }];
    return mod.touches.flatMap(({ kind, hero, files }) => {
      const same = other.touches.find((touch) => touch.kind === kind && touch.hero === hero);
      return hero && same ? [{ id: other.id, kind, hero, files: Math.min(files, same.files) }] : [];
    });
  });
}

/** The scene for the mods the preview has installed. */
export async function previewDeadlockScene(
  records: readonly DeadlockModView[],
  categoryOf: (mod: DeadlockModView) => number | null | undefined,
): Promise<DeadlockSceneState> {
  const scene = (await readExportedDeadlock())?.scene;
  const heroes = scene?.heroes ?? HEROES;
  const known = new Map(scene?.mods.map((mod) => [mod.id, mod]));
  const mods: DeadlockSceneMod[] = records
    .filter(({ source }) => !["hitsoundPack", "hpBarPack", "perfMod"].includes(source.kind))
    .map((mod) => ({
      id: mod.id,
      name: mod.name,
      enabled: mod.enabled,
      touches: known.get(mod.id)?.touches ?? TOUCHES[mod.id] ?? touchesOf(mod, heroes, categoryOf),
      shares: [],
    }));
  const installed = new Set(mods.map(({ id }) => id));
  const both = (id: string, other: string) => known.has(id) && known.has(other);
  return {
    available: true,
    heroes,
    places: scene?.places.length ? scene.places : PLACES,
    mods: mods.map((mod) => ({
      ...mod,
      shares: [
        ...(known.get(mod.id)?.shares ?? []).filter(({ id }) => installed.has(id)),
        ...sharesOf(mod, mods).filter(({ id }) => !both(mod.id, id)),
      ],
    })),
  };
}

/** The first exported model that exists: each mod in turn, the untouched game, then plain shapes. */
export async function previewDeadlockHero(
  hero: string,
  look: DeadlockSceneLook,
  enabled: readonly string[],
): Promise<ArrayBuffer> {
  const mods = look.kind === "mod" ? [look.id] : look.kind === "stock" ? [] : modsIn(look, enabled);
  // Only mods that change this hero have a model of him.
  const scene = (await readExportedDeadlock())?.scene;
  const own = mods.filter((id) => {
    const mod = scene?.mods.find((entry) => entry.id === id);
    return mod?.touches.some((touch) => touch.hero === hero);
  });
  for (const name of [...own.map((id) => `mod-${id}`), "stock"]) {
    const response = scene && (await read(`deadlock/hero/${hero}-${name}.glb`));
    if (response) return response.arrayBuffer();
  }
  return standInCharacter("soldier", null, mods.length > 0);
}

export async function previewDeadlockPlace(id: string): Promise<ArrayBuffer> {
  const response =
    (await readExportedDeadlock()) && (await read(`deadlock/place/${encodeURIComponent(id)}.glb`));
  if (!response) throw new Error("This place is not part of the preview.");
  return response.arrayBuffer();
}

export async function previewDeadlockPortrait(hero: string): Promise<ArrayBuffer> {
  const response = (await readExportedDeadlock()) && (await read(`deadlock/portrait/${hero}.png`));
  if (!response) throw new Error("This is not part of the preview.");
  return response.arrayBuffer();
}
