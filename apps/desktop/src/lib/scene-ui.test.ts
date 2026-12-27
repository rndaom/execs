import { describe, expect, it } from "vitest";
import type { ModRecord, SceneMod, SceneState, SceneWeapon } from "./bridge";
import {
  CROSSHAIR_SHEET,
  crosshairPackLive,
  defaultSceneMemory,
  heldWeapon,
  readSceneMemory,
  sceneCovered,
  sceneFigureKey,
  sceneHudCounts,
  sceneLevel,
  sceneModChanges,
  sceneModFixed,
  sceneModIgnored,
  sceneModNote,
  sceneModShows,
  sceneOffered,
  scenePlaceId,
  scenePlaces,
  sceneSlots,
  sceneTried,
  viewWeapon,
  weaponCrosshair,
  writeSceneMemory,
} from "./scene-ui";

const weapon = (item: number, slot: SceneWeapon["slot"], more: Partial<SceneWeapon> = {}) => ({
  item,
  name: `Weapon ${item}`,
  slot,
  stock: true,
  mods: [],
  ...more,
});
const mod = (id: string, more: Partial<SceneMod> = {}): SceneMod => ({
  id,
  name: id,
  enabled: false,
  manage: "switch",
  touches: [{ kind: "body", class: "scout", by: ["model"] }],
  ...more,
});
const state = (more: Partial<SceneState> = {}): SceneState => ({
  available: true,
  classes: [
    {
      id: "scout",
      mods: ["bunny", "rabbit"],
      weapons: [
        weapon(0, "melee"),
        weapon(45, "primary", { stock: false }),
        weapon(13, "primary", { mods: ["cannon"] }),
      ],
    },
  ],
  mods: [mod("bunny", { enabled: true }), mod("rabbit"), mod("cannon", { enabled: true })],
  places: [
    { id: "yard", name: "Yard", kind: "yard" },
    { id: "farm", name: "Farm", kind: "team" },
    { id: "canal", name: "Canal", kind: "view" },
  ],
  ...more,
});
const record = (id: string, installedAt = "2026-01-01T00:00:00Z"): ModRecord => ({
  id,
  name: id,
  source: { kind: "local" },
  pack: `${id}.vpk`,
  files: 1,
  bytes: 1,
  installedAt,
});

describe("scene slots", () => {
  it("lists slots in the game's order with the weapon everyone owns first", () => {
    const slots = sceneSlots(state().classes[0]);
    expect(slots.map((slot) => slot.label)).toEqual(["Primary", "Melee"]);
    expect(slots[0]?.weapons.map((entry) => entry.item)).toEqual([13, 45]);
  });

  it("names a Spy's slots by what they hold", () => {
    const slots = sceneSlots({
      id: "spy",
      mods: [],
      weapons: [weapon(735, "building"), weapon(27, "pda"), weapon(30, "pda2")],
    });
    expect(slots.map((slot) => slot.label)).toEqual(["Disguise", "Watch", "Sapper"]);
  });

  it("keeps the Engineer's two PDAs together", () => {
    const slots = sceneSlots({
      id: "engineer",
      mods: [],
      weapons: [weapon(28, "building"), weapon(25, "pda"), weapon(26, "pda2")],
    });
    expect(slots.map((slot) => slot.label)).toEqual(["PDA", "Buildings"]);
    expect(slots[0]?.weapons.map((entry) => entry.item)).toEqual([25, 26]);
  });
});

describe("choosing a mod", () => {
  const body = { cls: "scout", weapon: null };

  it("turns off another mod that replaces the same body", () => {
    const offered = state().mods.slice(0, 2);
    expect(sceneModChanges(offered, body, offered[1] ?? null)).toEqual([
      { id: "bunny", enabled: false },
      { id: "rabbit", enabled: true },
    ]);
  });

  it("leaves a mod alone that only changes sounds or textures", () => {
    const sounds = mod("sounds", {
      enabled: true,
      touches: [{ kind: "sound", by: [] }],
    });
    const rabbit = mod("rabbit");
    expect(sceneModChanges([sounds, rabbit], body, rabbit)).toEqual([
      { id: "rabbit", enabled: true },
    ]);
  });

  it("goes back to TF2's own by turning everything offered off", () => {
    expect(sceneModChanges(state().mods, body, null)).toEqual([
      { id: "bunny", enabled: false },
      { id: "cannon", enabled: false },
    ]);
  });

  it("turns an active mod off with a second click", () => {
    const bunny = mod("bunny", { enabled: true });
    expect(sceneModChanges([bunny], body, bunny)).toEqual([{ id: "bunny", enabled: false }]);
  });

  it("lists a weapon mod under its weapon, not the class's looks", () => {
    const next = state();
    next.classes[0]?.mods.push("cannon");
    next.mods = [
      ...next.mods.slice(0, 2),
      mod("cannon", {
        touches: [
          { kind: "weapon", name: "Weapon 13", item: 13, by: ["model"] },
          { kind: "hands", class: "scout", by: ["animation"] },
        ],
      }),
      mod("old", {
        note: "ignored",
        touches: [{ kind: "weapon", name: "Weapon 45", item: 45, by: ["model"] }],
      }),
    ];
    next.classes[0]?.weapons[1]?.mods.push("old");
    const [, forceANature, scattergun] = next.classes[0]?.weapons ?? [];
    const ids = (weapon: SceneWeapon | null = null) =>
      sceneOffered(next, "scout", weapon).map((entry) => entry.id);
    expect(ids()).toEqual(["bunny", "rabbit"]);
    expect(ids(scattergun)).toEqual(["cannon"]);
    expect(ids(forceANature)).toEqual(["old"]);
  });

  it("says why a mod cannot be seen", () => {
    const said = (note: SceneMod["note"]) => sceneModNote(mod("bunny", { note }), body);
    expect(said("sound")).toBe("Sounds only");
    expect(said("needsPreload")).toBe("Casual needs preloading");
    expect(said("ignored")).toBe("TF2 ignores this mod");
    expect(said(null)).toBeNull();
  });

  it("lists a mod for buildings under what the Engineer builds them with", () => {
    const next = state();
    const toolbox = weapon(28, "building");
    next.mods = [
      mod("turrets", { touches: [{ kind: "building", name: "Sentry Gun", by: ["texture"] }] }),
    ];
    expect(sceneOffered(next, "engineer", toolbox).map(({ id }) => id)).toEqual(["turrets"]);
    expect(sceneOffered(next, "engineer", weapon(7, "melee"))).toEqual([]);
    expect(sceneOffered(next, "spy", weapon(735, "building"))).toEqual([]);
  });

  describe("on the Engineer's Building page", () => {
    const site = { cls: "engineer", weapon: weapon(28, "building") };
    const builder = (name: string, more: Partial<SceneMod> = {}) =>
      mod("built", { touches: [{ kind: "building", name, by: ["model"] }], ...more });

    it("shows a mod for a building that is drawn there", () => {
      for (const name of ["Sentry Gun", "Sentry Gun, level 3", "Dispenser", "Teleporter"]) {
        expect(sceneModShows(builder(name), site)).toBe(true);
        expect(sceneModNote(builder(name), site)).toBeNull();
      }
      expect(sceneModShows(builder("Teleporter"), { ...site, weapon: weapon(7, "melee") })).toBe(
        false,
      );
    });

    it("says so when nothing there changes", () => {
      for (const name of ["Sentry Gun, level 1", "Dispenser, level 2"]) {
        expect(sceneModShows(builder(name), site)).toBe(false);
        expect(sceneModNote(builder(name), site)).toBe("Not drawn here");
      }
      const loud = builder("Sentry Gun", { note: "sound" });
      expect(sceneModShows(loud, site)).toBe(false);
      expect(sceneModNote(loud, site)).toBe("Sounds only");
      expect(sceneModNote(builder("Sentry Gun", { note: "effect" }), site)).toBe("Effects only");
    });

    it("draws again when a mod for buildings is switched, only while he holds the toolbox", () => {
      const next = state({
        classes: [
          { id: "engineer", mods: [], weapons: [weapon(28, "building"), weapon(7, "melee")] },
        ],
        mods: [builder("Sentry Gun")],
      });
      const on = { ...next, mods: [builder("Sentry Gun", { enabled: true })] };
      const key = (of: SceneState, item: number) =>
        sceneFigureKey(of, [record("built")], "main", "engineer", item);
      expect(key(on, 28)).not.toBe(key(next, 28));
      expect(key(on, 7)).toBe(key(next, 7));
    });
  });
});

describe("two mods for the same weapon that are both on", () => {
  const gun = { cls: "scout", weapon: weapon(13, "primary") };
  const shape = (id: string) =>
    mod(id, {
      enabled: true,
      touches: [{ kind: "weapon", name: "Weapon 13", item: 13, by: ["model"] }],
    });
  const offered = [shape("zebra"), shape("Apple")];
  const covered = sceneCovered(offered, gun, [record("zebra"), record("Apple")]);

  it("names the one TF2 uses", () => {
    expect([...covered]).toEqual([["zebra", "Apple"]]);
  });

  it("brings the covered one out by turning the other off", () => {
    expect(sceneModChanges(offered, gun, offered[0], covered)).toEqual([
      { id: "Apple", enabled: false },
    ]);
    expect(sceneModChanges(offered, gun, offered[1], covered)).toEqual([
      { id: "Apple", enabled: false },
    ]);
  });
});

describe("a mod TF2 ignores", () => {
  const gun = { cls: "scout", weapon: weapon(13, "primary") };
  const shape = (id: string, note: SceneMod["note"] = null): SceneMod => ({
    id,
    name: id,
    enabled: true,
    manage: "switch",
    note,
    touches: [{ kind: "weapon", name: "Weapon 13", item: 13, by: ["model"] }],
  });

  it("neither makes way for a working mod nor turns one off", () => {
    const old = shape("old", "ignored");
    const cannon = shape("cannon");
    expect(sceneModChanges([old, cannon], gun, { ...cannon, enabled: false })).toEqual([
      { id: "cannon", enabled: true },
    ]);
    expect(sceneModChanges([old, cannon], gun, { ...old, enabled: false })).toEqual([
      { id: "old", enabled: true },
    ]);
  });

  it("can still work for something else", () => {
    const half: SceneMod = {
      ...shape("half"),
      touches: [
        { kind: "body", class: "scout", by: ["model"] },
        { kind: "weapon", name: "Weapon 13", item: 13, by: ["model"], ignored: true },
      ],
    };
    const body = { cls: "scout", weapon: null };
    expect(sceneModNote(half, gun)).toBe("TF2 ignores this part");
    expect(sceneModIgnored(half, gun)).toBe(true);
    expect(sceneModShows(half, gun)).toBe(false);
    expect(sceneModIgnored(half, body)).toBe(false);
    expect(sceneModShows(half, body)).toBe(true);
    expect(sceneModChanges([half], gun, null)).toEqual([]);
  });

  it("shows nothing, like a mod for something else", () => {
    expect(sceneModShows(shape("cannon"), gun)).toBe(true);
    expect(sceneModShows(shape("old", "ignored"), gun)).toBe(false);
    expect(sceneModShows(shape("cannon"), { cls: "scout", weapon: null })).toBe(false);
  });
});

describe("a mod that can't be switched", () => {
  const body = { cls: "scout", weapon: null };
  const loose = mod("loose", { enabled: true, manage: null });

  it("stays as it is whatever is chosen", () => {
    const bunny = mod("bunny", { enabled: true });
    const rabbit = mod("rabbit");
    expect(sceneModChanges([loose, bunny], body, null)).toEqual([{ id: "bunny", enabled: false }]);
    expect(sceneModChanges([loose, rabbit], body, rabbit)).toEqual([
      { id: "rabbit", enabled: true },
    ]);
    expect(sceneModChanges([loose], body, loose)).toEqual([]);
  });

  it("says why", () => {
    expect(sceneModFixed(mod("bunny"), true)).toBeNull();
    expect(sceneModFixed(loose, false)).toBe("Not added by execs");
    expect(sceneModFixed(loose, true)).toBe("In use by Casual setup");
    expect(sceneModFixed(mod("big", { manage: "remove" }), true)).toBe("Can't be turned on");
  });
});

describe("a weapon classes share", () => {
  const pistol = (id: string, cls?: string) =>
    mod(id, {
      enabled: true,
      touches: [{ kind: "weapon", name: "Pistol", class: cls, item: 23, by: ["model"] }],
    });
  const engineer = { cls: "engineer", weapon: weapon(22, "secondary", { name: "Pistol" }) };

  it("is known by its name, not its item number", () => {
    expect(sceneModShows(pistol("alyx"), engineer)).toBe(true);
    expect(sceneModShows(pistol("alyx", "scout"), engineer)).toBe(false);
    const other = { ...pistol("other"), enabled: false };
    expect(sceneModChanges([pistol("alyx"), other], engineer, other)).toEqual([
      { id: "alyx", enabled: false },
      { id: "other", enabled: true },
    ]);
  });
});

describe("trying a mod", () => {
  const records = [record("cannon")];
  const on = [{ id: "cannon", enabled: true }];

  it("reads again when the profile or the mod's files change", () => {
    const { look, rev } = sceneTried(13, on, "a", records);
    expect(look).toEqual({ kind: "with", on: ["cannon"], off: [] });
    expect(sceneTried(13, on, "a", records).rev).toBe(rev);
    expect(sceneTried(13, on, "b", records).rev).not.toBe(rev);
    const replaced = [record("cannon", "2026-02-02T00:00:00Z")];
    expect(sceneTried(13, on, "a", replaced).rev).not.toBe(rev);
  });
});

describe("the HUD and crosshair for a weapon", () => {
  it("counts health by class and ammo by weapon", () => {
    const gun = weapon(13, "primary", { ammo: { clip: 6, reserve: 32 } });
    expect(sceneHudCounts("scout", gun)).toMatchObject({ health: 125, ammo: 6, reserve: 32 });
    const flames = weapon(21, "primary", { ammo: { clip: null, reserve: 200 } });
    expect(sceneHudCounts("pyro", flames)).toMatchObject({ health: 175, ammo: 200, reserve: null });
    expect(sceneHudCounts("scout", weapon(0, "melee")).ammo).toBeUndefined();
  });

  it("cuts the weapon's own crosshair out of TF2's sheet", () => {
    const sheet = {
      width: 2,
      height: 2,
      rgba: [1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4],
    };
    const plain = { width: 1, height: 1, rgba: [9, 9, 9, 9] };
    const sprites = { [CROSSHAIR_SHEET]: sheet, default: plain };
    const at = (x: number) =>
      weapon(13, "primary", { crosshair: { x, y: 1, width: 1, height: 1 } });
    expect(weaponCrosshair(sprites, at(1))?.rgba).toEqual([4, 4, 4, 4]);
    expect(weaponCrosshair(sprites, at(2))).toBe(plain);
    expect(weaponCrosshair(sprites, weapon(13, "primary"))).toBe(plain);
    expect(weaponCrosshair(null, at(1))).toBeNull();
  });
});

describe("figure key", () => {
  const records = [record("bunny"), record("cannon")];

  it("ignores mods the figure does not wear", () => {
    const before = sceneFigureKey(state(), records, "a", "scout", 0);
    const next = state();
    next.mods = next.mods.map((entry) =>
      entry.id === "cannon" ? { ...entry, enabled: false } : entry,
    );
    expect(sceneFigureKey(next, records, "a", "scout", 0)).toBe(before);
    expect(sceneFigureKey(next, records, "a", "scout", 13)).not.toBe(
      sceneFigureKey(state(), records, "a", "scout", 13),
    );
  });

  it("changes when a mod is replaced or the profile changes", () => {
    const before = sceneFigureKey(state(), records, "a", "scout", null);
    const replaced = [record("bunny", "2026-02-02T00:00:00Z"), record("cannon")];
    expect(sceneFigureKey(state(), replaced, "a", "scout", null)).not.toBe(before);
    expect(sceneFigureKey(state(), records, "b", "scout", null)).not.toBe(before);
  });
});

describe("memory", () => {
  it("keeps valid choices and drops the rest", () => {
    const saved = new Map<string, string>();
    const storage = {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => void saved.set(key, value),
    };
    const memory = { ...defaultSceneMemory(), team: "farm", cls: "scout" as const };
    writeSceneMemory(storage, { ...memory, held: { scout: 45 } });
    expect(readSceneMemory(storage)).toEqual({ ...memory, held: { scout: 45 } });
    saved.set("execs:home", '{"cls":"wizard","held":{"scout":"bat","mage":1},"team":4}');
    expect(readSceneMemory(storage)).toEqual(defaultSceneMemory());
    saved.set("execs:home", "{");
    expect(readSceneMemory(storage)).toEqual(defaultSceneMemory());
  });

  it("falls back when the remembered weapon or place is gone", () => {
    const memory = { ...defaultSceneMemory(), held: { scout: 999 } };
    expect(heldWeapon(state(), "scout", memory)).toBeNull();
    expect(viewWeapon(state(), "scout", memory)?.item).toBe(13);
  });

  it("offers each view its own places", () => {
    const team = scenePlaces(state(), "team");
    const eye = scenePlaces(state(), "view");
    expect(team.map((place) => place.id)).toEqual(["yard", "farm"]);
    expect(eye.map((place) => place.id)).toEqual(["yard", "canal"]);
    expect(scenePlaceId(team, "canal")).toBe("yard");
    expect(scenePlaceId(team, "farm")).toBe("farm");
    expect(scenePlaceId([], "farm")).toBeNull();
  });
});

describe("profile settings in the scene", () => {
  it("draws TF2's own graphics without mastercomfig", () => {
    expect(sceneLevel("vanilla", "ultra")).toBe("stock");
    expect(sceneLevel("comfig", "ultra")).toBe("ultra");
    expect(sceneLevel("comfig", "medium_low")).toBe("low");
  });

  it("knows when a crosshair pack is in use", () => {
    expect(crosshairPackLive(null)).toBe(false);
    expect(crosshairPackLive({ inactive: true } as never)).toBe(false);
    expect(crosshairPackLive({ shape: "dot" } as never)).toBe(true);
  });
});
