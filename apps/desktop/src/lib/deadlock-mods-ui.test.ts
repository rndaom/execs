import { describe, expect, it } from "vitest";
import { modView, sceneOf } from "../deadlock-scene/mods-test-helpers";
import type { DeadlockModConflict, DeadlockModView, DeadlockSceneTouch } from "./bridge";
import {
  arranged,
  changeBack,
  changedMods,
  findDeadlockMods,
  groupDeadlockMods,
  heroCovered,
  heroModChange,
  heroModNote,
  heroModsArrived,
  modClashes,
  modNames,
  modsArrived,
  modTrouble,
  movedBeside,
} from "./deadlock-mods-ui";

const HAZE = "hero_haze";
const touch = (kind: DeadlockSceneTouch["kind"], hero?: string, files = 1): DeadlockSceneTouch => ({
  kind,
  hero,
  files,
});

const TOUCHES = {
  skin: [touch("model", HAZE, 3), touch("texture", HAZE, 9)],
  other: [touch("model", HAZE, 3), touch("texture", HAZE, 4)],
  portrait: [touch("portrait", HAZE, 4)],
  voice: [touch("sound", HAZE, 30)],
  pack: [touch("model", HAZE, 3), touch("model", "hero_forge", 3)],
  hud: [touch("hud", undefined, 5)],
};
const view = (id: string, enabled = true, more: Partial<DeadlockModView> = {}) =>
  modView(id, { enabled, ...more });
const scene = (...mods: DeadlockModView[]) => sceneOf(mods, TOUCHES).mods;

describe("choosing a mod for a hero", () => {
  it("switches off a skin that is replaced and leaves the portraits on", () => {
    const mods = scene(view("skin"), view("other", false), view("portrait"));
    expect(heroModChange(mods, HAZE, "looks", "other")).toEqual({
      switches: [
        { id: "skin", enabled: false },
        { id: "other", enabled: true },
      ],
    });
  });

  it("puts it in front of a mod that also changes another hero, which stays on", () => {
    const mods = scene(view("hud"), view("pack"), view("skin", false));
    expect(heroModChange(mods, HAZE, "looks", "skin")).toEqual({
      switches: [{ id: "skin", enabled: true }],
      order: ["hud", "skin", "pack"],
    });
  });

  it("brings a mod that is covered by another to the front", () => {
    const mods = scene(view("pack"), view("skin"));
    expect([...heroCovered(mods, HAZE, "looks")]).toEqual([["skin", "pack"]]);
    expect(heroModChange(mods, HAZE, "looks", "skin").order).toEqual(["skin", "pack"]);
  });

  it("switches it off when it is chosen again", () => {
    expect(heroModChange(scene(view("skin")), HAZE, "looks", "skin")).toEqual({
      switches: [{ id: "skin", enabled: false }],
    });
  });

  it("goes back to the game's own looks without touching the sounds", () => {
    const mods = scene(view("skin"), view("voice"), view("portrait"));
    expect(heroModChange(mods, HAZE, "looks", null).switches?.map(({ id }) => id)).toEqual([
      "skin",
      "portrait",
    ]);
  });

  it("gives a new skin the place of the old one", () => {
    const mods = scene(view("skin"), view("voice"), view("other"));
    const change = heroModsArrived(mods, HAZE, ["other"]);
    expect(change.switches).toEqual([{ id: "skin", enabled: false }]);
  });

  it("says what a mod's name may not", () => {
    const [pack, portrait] = scene(view("pack"), view("portrait"));
    expect(heroModNote(pack, HAZE, "looks")).toBe("Changes 2 heroes");
    expect(heroModNote(portrait, HAZE, "looks")).toBe("Only portraits");
  });
});

describe("taking a change back", () => {
  it("keeps mods installed since and leaves out those that are gone", () => {
    const before = [view("a"), view("b"), view("c")];
    const change = { switches: [{ id: "a", enabled: false }], order: ["c", "a", "b"] };
    const now = [view("new"), ...changedMods(before, change).filter(({ id }) => id !== "b")];
    expect(now.map(({ id }) => id)).toEqual(["new", "c", "a"]);
    expect(changeBack(before, change, now)).toEqual({
      switches: [{ id: "a", enabled: true }],
      order: ["new", "a", "c"],
    });
  });

  it("has nothing to do once the mod was switched by hand", () => {
    const before = [view("a")];
    expect(changeBack(before, { switches: [{ id: "a", enabled: false }] }, before)).toBeNull();
  });

  it("orders some mods and leaves the others where they are", () => {
    expect(arranged(["a", "b", "c", "d"], ["d", "b"])).toEqual(["a", "d", "c", "b"]);
  });
});

describe("the list of installed mods", () => {
  const mods = [view("hud"), view("pack"), view("voice"), view("skin", false), view("loose")];
  const state = sceneOf(mods, TOUCHES);

  it("goes by hero, then by what a mod changes", () => {
    expect(
      groupDeadlockMods(mods, state).map(({ title, mods: own }) => [
        title,
        ...own.map(({ id }) => id),
      ]),
    ).toEqual([
      ["Haze", "voice", "skin"],
      ["Several heroes", "pack"],
      ["HUD", "hud"],
      ["Other", "loose"],
    ]);
  });

  it("is one list until the scene is read", () => {
    expect(groupDeadlockMods(mods, null)).toEqual([{ id: "all", mods }]);
  });

  it("finds mods by the hero they change", () => {
    expect(findDeadlockMods(mods, state, "haze").map(({ id }) => id)).toEqual([
      "pack",
      "voice",
      "skin",
    ]);
    expect(findDeadlockMods(mods, state, " HAZE sk").map(({ id }) => id)).toEqual(["skin"]);
  });
});

describe("mods with the same files", () => {
  const conflict = (winnerId: string, loserId: string, sharedCount: number) =>
    ({
      winnerId,
      winnerName: winnerId,
      loserId,
      loserName: loserId,
      sharedCount,
      samplePaths: [],
    }) as unknown as DeadlockModConflict;
  const conflicts = [conflict("b", "d", 1), conflict("a", "d", 6), conflict("c", "e", 2)];

  it("names one mod with all it wins over or loses to", () => {
    const mods = ["a", "b", "c", "d", "e", "f"].map((id) => view(id));
    const told = (clashes: ReturnType<typeof modClashes>) =>
      clashes.map(({ id, wins, with: others }) => [
        id,
        wins ? "wins over" : "loses to",
        ...others.map(({ winnerId, loserId }) => (wins ? loserId : winnerId)),
      ]);
    expect(told(modClashes(mods, conflicts))).toEqual([
      ["c", "wins over", "e"],
      ["d", "loses to", "a", "b"],
    ]);
    const off = mods.map((mod) => (mod.id === "a" ? { ...mod, enabled: false } : mod));
    expect(told(modClashes(off, conflicts))).toEqual([
      ["b", "wins over", "d"],
      ["c", "wins over", "e"],
    ]);
  });

  it("moves one mod beside another", () => {
    expect(movedBeside(["a", "b", "c", "d"], "d", "b", "before")).toEqual(["a", "d", "b", "c"]);
    expect(movedBeside(["a", "b", "c", "d"], "a", "c", "after")).toEqual(["b", "c", "a", "d"]);
  });

  it("names a mod after its listing, and its file where that says more", () => {
    const named = (...names: string[]) => {
      const nameOf = modNames(names.map((name) => ({ id: name, name })));
      return names.map((name) => nameOf(name));
    };
    const note = "To install manually, unzip and put the file there";
    expect(
      named("Engineer — Only Blue", "HUD++", "Get down! — get_down", `Teeth — ${note}`),
    ).toEqual([
      { name: "Engineer", part: "Only Blue" },
      { name: "HUD++" },
      { name: "Get down!" },
      { name: "Teeth" },
    ]);
    expect(named(`Teeth — ${note}`, "Teeth — Loud")).toEqual([
      { name: "Teeth", part: note },
      { name: "Teeth", part: "Loud" },
    ]);
  });

  it("puts a new mod right before the first one it would lose to", () => {
    expect(modsArrived(["x", "a", "b", "d"], ["d"], conflicts)).toEqual({
      order: ["x", "d", "a", "b"],
    });
    expect(modsArrived(["x", "a"], ["a"], conflicts)).toEqual({});
  });
});

describe("mods an update left behind", () => {
  it("names the layout and what it lacks", () => {
    const trouble = modTrouble(
      view("a", true, {
        layoutIssues: [
          { layoutPath: "panorama/layout/top_bar.vxml_c", missingIds: ["mod_broker", "ping"] },
        ],
      }),
    );
    expect(trouble?.note).toContain("top_bar.xml has no mod_broker, ping");
  });

  it("names the build a mod was made for only when it is another one", () => {
    const mod = view("a", true, { builtForClient: "6400", clientMismatch: true });
    expect(modTrouble(mod)?.problem).toBe("Made for Deadlock build 6400");
    expect(modTrouble({ ...mod, clientMismatch: false })).toBeUndefined();
  });
});
