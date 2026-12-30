import { describe, expect, it } from "vitest";
import {
  cloneDeadlockBindsConfig,
  DEADLOCK_BIND_ACTIONS,
  emptyDeadlockBindsConfig,
} from "./deadlock-binds-ui";
import {
  clearDeadlockUse,
  deadlockElsewhere,
  deadlockFace,
  deadlockKeyTitle,
  deadlockKeyUses,
  findDeadlockChoices,
  freeDeadlockSlot,
  setDeadlockSlot,
} from "./deadlock-board";

const none = emptyDeadlockBindsConfig();
const action = (id: string) => {
  const found = DEADLOCK_BIND_ACTIONS.find((entry) => entry.id === id);
  if (!found) throw new Error(`no action ${id}`);
  return found;
};
const draftOf = (config: Parameters<typeof cloneDeadlockBindsConfig>[0]) =>
  cloneDeadlockBindsConfig(config);

describe("what a key does", () => {
  it("puts both keys of an action on the drawing, also under another spelling", () => {
    const uses = deadlockKeyUses(
      draftOf({ actions: { Reload: { key: "K", key2: "APOSTROPHE", modifier2: "ALT" } } }),
      none,
      {},
    );
    expect(uses.get("k")?.map(({ id }) => id)).toEqual(["Reload:primary"]);
    expect(uses.get("'")).toMatchObject([{ id: "Reload:secondary", modifier: "ALT" }]);
  });

  it("lists what it does by itself first, and a match before the rest", () => {
    const uses = deadlockKeyUses(
      draftOf({
        actions: {
          DownDash: { key: "K", modifier: "ALT" },
          SpectatorNextTarget: { key: "K" },
          Reload: { key: "K" },
        },
        consoleBinds: { K: "disconnect" },
      }),
      none,
      {},
    ).get("k");
    expect(uses?.map(({ id }) => id)).toEqual([
      "Reload:primary",
      "command",
      "SpectatorNextTarget:primary",
      "DownDash:primary",
    ]);
    expect(deadlockFace(uses)).toMatchObject({
      words: ["Reload", "disconnect"],
      held: { key: "Alt", word: "Down dash" },
      main: true,
    });
  });

  it("leaves out a command that was taken off its key and is not saved yet", () => {
    const live = draftOf({ consoleBinds: { F8: "disconnect", F9: "stopsound" } });
    const uses = deadlockKeyUses(none, live, { F8: "disconnect" });
    expect(uses.get("f8")).toBeUndefined();
    expect(uses.get("f9")).toMatchObject([{ command: "stopsound", owned: false }]);
  });

  it("names the actions of the game that have no setting here", () => {
    const live = draftOf({
      actions: { SpectatorPlayer1: { key: "1" }, Reload: { key: "1" }, CursorUp: { key: "NONE" } },
    });
    const elsewhere = deadlockElsewhere(none, live);
    expect([...elsewhere]).toEqual([["1", ["spectator player 1"]]]);
    expect(deadlockKeyTitle([], elsewhere.get("1"))).toBe("Also spectator player 1");
  });
});

describe("what a key can do", () => {
  const uses = deadlockKeyUses(
    draftOf({ actions: { Reload: { key: "K", modifier: "ALT", key2: "L" } } }),
    none,
    {},
  );
  const typed = { problem: null, findings: [] };
  const labels = (term: string, options = {}) =>
    findDeadlockChoices(term, uses, typed, options)
      .flatMap(({ choices }) => choices)
      .map(({ label }) => label);

  it("offers every action without a search", () => {
    for (const { label } of DEADLOCK_BIND_ACTIONS) expect(labels("")).toContain(label);
  });

  it("finds by name and by key, with the keys in order", () => {
    const [group] = findDeadlockChoices("reload", uses, typed);
    expect(group.choices[0]).toMatchObject({ keys: ["k", "l"], names: ["Alt + K", "L"] });
    expect(labels("alt + k", { byKey: true })[0]).toBe("Reload");
  });

  it("offers what was typed as a command, unless a key is held for it", () => {
    expect(labels("stopsound")).toContain("stopsound");
    expect(labels("stopsound", { commands: false })).toEqual([]);
  });
});

describe("the two keys of an action", () => {
  it("fills the free one and keeps the other", () => {
    const next = draftOf({ actions: { Reload: { key: "NONE", key2: "L" } } });
    expect(freeDeadlockSlot(action("Reload"), next, none)).toBe("primary");
    setDeadlockSlot(next, none, action("Reload"), "primary", "K", "ALT");
    expect(next.actions.Reload).toEqual({ key: "K", modifier: "ALT", key2: "L" });
    expect(freeDeadlockSlot(action("Reload"), next, none)).toBeNull();
  });

  it("starts from what Deadlock has when one is taken away", () => {
    const live = draftOf({ actions: { Reload: { key: "K", key2: "L" } } });
    const next = draftOf(none);
    const [use] = deadlockKeyUses(next, live, {}).get("k") ?? [];
    clearDeadlockUse(next, live, use);
    expect(next.actions).toEqual({ Reload: { key: "NONE", key2: "L" } });
  });
});
