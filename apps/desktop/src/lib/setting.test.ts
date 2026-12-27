import { describe, expect, it } from "vitest";
import {
  LOST,
  type Parts,
  type SettingRules,
  type SettingState,
  settingBack,
  settingChange,
  settingDiscard,
  settingInitial,
  settingRead,
  settingSettle,
  settingTake,
  settingUnsaved,
} from "./setting";

const plain: SettingRules = {};
let ids = 0;
const start = (seed: Parts) => settingInitial("A", seed);
const change = (state: SettingState, update: Parts, onto?: number) =>
  settingChange(plain, state, { ...state.draft, ...update }, ++ids, onto);
const take = (state: SettingState, rules = plain) => settingTake(rules, state) as SettingState;
const read = (state: SettingState, seed: Parts) => settingRead(plain, state, "A", seed);
const settle = (state: SettingState, ok: boolean, keep?: boolean) =>
  settingSettle(plain, state, ok, keep);
const back = (state: SettingState) =>
  settingBack(
    plain,
    state,
    state.steps.filter((step) => !step.back).at(-1)?.id ?? 0,
  ) as SettingState;
/** Saves everything that waits; the profile then holds it. */
const save = (state: SettingState) => {
  const taken = take(state);
  return settle(read(taken, taken.sent as Parts), true);
};

describe("a setting that saves itself", () => {
  it("keeps a choice that goes back to the saved value while a save runs", () => {
    let state = take(change(start({ size: 30 }), { size: 40 }));
    state = change(state, { size: 30 });
    state = settle(read(state, { size: 40 }), true);
    expect(state.draft).toEqual({ size: 30 });
    expect(settingUnsaved(plain, state)).toBe(true);
    expect(take(state).sent).toEqual({ size: 30 });
  });

  it("keeps such a choice when the save failed after it had written the file", () => {
    let state = take(change(start({ size: 30 }), { size: 40 }));
    state = change(state, { size: 30 });
    state = settle(read(state, { size: 40 }), false);
    expect(state.draft).toEqual({ size: 30 });
    expect(settingUnsaved(plain, state)).toBe(true);
  });

  it("drops a change that was not saved yet, and leaves an older one waiting", () => {
    let state = change(change(start({ size: 30, red: 0 }), { size: 40 }), { red: 9 });
    state = back(state);
    expect(state.draft).toEqual({ size: 40, red: 0 });
    expect(state.steps).toHaveLength(1);
    state = back(state);
    expect(settingUnsaved(plain, state)).toBe(false);
    expect(settingTake(plain, state)).toBeNull();
  });

  it("takes two saved changes back one after the other, before either is saved", () => {
    let state = save(change(save(change(start({ a: 1, b: 1 }), { a: 2 })), { b: 2 }));
    state = back(back(state));
    expect(state.draft).toEqual({ a: 1, b: 1 });
    state = save(state);
    expect(state.steps).toEqual([]);
  });

  it("offers a step again when taking it back was not saved", () => {
    let state = back(save(change(start({ size: 30 }), { size: 40 })));
    state = settle(take(state), false);
    expect(state.draft).toEqual({ size: 40 });
    expect(state.steps).toMatchObject([{ back: null }]);
    expect(settingUnsaved(plain, state)).toBe(false);
  });

  it("leaves what was changed outside alone, also in an older step", () => {
    let state = save(change(start({ size: 30, red: 0 }), { size: 40, red: 9 }));
    state = read(state, { size: 50, red: 9 });
    state = back(state);
    expect(state.draft).toEqual({ size: 50, red: 0 });
    state = read(save(change(start({ size: 30 }), { size: 40 })), { size: 50 });
    expect(settingBack(plain, state, state.steps[0].id)).toEqual({ gone: null });
  });

  it("takes a waiting change back to what the profile holds by then", () => {
    const state = read(change(start({ size: 30 }), { size: 40 }), { size: 50 });
    expect(state.draft).toEqual({ size: 40 });
    expect(back(state).draft).toEqual({ size: 50 });
  });

  it("brings back a part that was removed", () => {
    const state = save(change(start({ f6: "+duck", f7: "+jump" }), { f6: undefined }));
    expect(state.steps).toHaveLength(1);
    expect(back(state).draft).toEqual({ f6: "+duck", f7: "+jump" });
  });

  it("goes on with one step while a slider moves, until a save takes it", () => {
    let state = change(start({ size: 30 }), { size: 31 });
    state = change(state, { size: 35 }, state.steps[0].id);
    expect(state.steps).toMatchObject([{ before: { size: 30 }, after: { size: 35 } }]);
    state = take(state);
    state = change(state, { size: 36 }, state.steps[0].id);
    expect(state.steps).toHaveLength(2);
  });

  it("puts back what the profile holds when failed changes are not kept", () => {
    let state = take(change(start({ a: 1, b: 1 }), { a: 2 }));
    state = change(state, { b: 2 });
    state = settle(state, false, false);
    expect(state.draft).toEqual({ a: 1, b: 2 });
    expect(state.steps).toMatchObject([{ after: { b: 2 } }]);
  });

  it("drops a step whose earlier value is gone for good, and the older ones it stood on", () => {
    const rules: SettingRules = {
      remember: (name, value) => (name === "file" && value === "mine" ? LOST : value),
    };
    let state = change(change(start({ size: 1 }), { file: "mine" }), { size: 2 });
    state = change(settingSettle(rules, take(state, rules), true), { file: "other" });
    state = settingSettle(rules, take(state, rules), true);
    expect(state.steps).toMatchObject([{ after: { size: 2 } }]);
  });

  it("starts again for another profile", () => {
    let state = take(change(start({ size: 30 }), { size: 40 }));
    state = settingRead(plain, state, "B", { size: 60 });
    expect(state.draft).toEqual({ size: 60 });
    expect(settingUnsaved(plain, state)).toBe(false);
    expect(state.steps).toEqual([]);
  });

  it("lets go of what is not saved", () => {
    let state = change(save(change(start({ size: 30 }), { size: 40 })), { size: 50 });
    state = settingDiscard(plain, state);
    expect(state.draft).toEqual({ size: 40 });
    expect(back(state).draft).toEqual({ size: 30 });
  });

  it("is saved again once all that isn't is a part that follows others", () => {
    const rules: SettingRules = { follows: (name) => name === "line" };
    const set = (state: SettingState, size: number) =>
      settingChange(rules, state, { size, line: true }, ++ids);
    let state = set(start({ size: 30 }), 40);
    state = set(settingSettle(rules, take(state, rules), false), 30);
    expect(state.draft).toEqual({ size: 30 });
    expect(settingUnsaved(rules, state)).toBe(false);
  });
});

/** Numbers that look random and are the same every time. */
function dice(seed: number) {
  let state = seed + 1;
  return (sides: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * sides);
  };
}

type Values = Record<string, number>;
type Entry = { id: number; name: string; value: number; undone: boolean; tried: boolean };
const NAMES = ["a", "b", "c"];
/** A part that is missing counts as 0, so that parts also come and go. */
const partsOf = (values: Values): Parts =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== 0));
const valuesOf = (parts: Parts): Values =>
  Object.fromEntries(NAMES.map((name) => [name, (parts[name] as number | undefined) ?? 0]));

/**
 * Sixty random moves. What the player should see is kept in the plainest way:
 * every change in the order it was made, without those that were taken back.
 */
function play(seed: number) {
  const roll = dice(seed);
  let profile: Values = { a: 0, b: 0, c: 0 };
  let state = settingInitial("A", partsOf(profile));
  let writes: Values | null = null;
  let count = 0;
  const log: Entry[] = [];
  const story: string[] = [];
  const value = (name: string) =>
    log.filter((entry) => entry.name === name && !entry.undone).at(-1)?.value ?? 0;
  const expected = () => Object.fromEntries(NAMES.map((name) => [name, value(name)]));

  const save = () => {
    const next = writes ? null : settingTake(plain, state);
    if (!next) return;
    state = next;
    writes = valuesOf(next.sent as Parts);
    for (const entry of [...log])
      if (!entry.undone || next.steps.some(({ id }) => id === entry.id)) entry.tried = entry.undone;
      else log.splice(log.indexOf(entry), 1);
    story.push(`save ${JSON.stringify(writes)}`);
  };
  const finish = (how: "saved" | "failed" | "half") => {
    if (!writes) return;
    const sent = writes;
    writes = null;
    const before = profile;
    if (how === "saved") profile = { ...sent };
    if (how === "half") profile = { ...profile, b: sent.b };
    if (how !== "failed") state = settingRead(plain, state, "A", partsOf(profile));
    state = settingSettle(plain, state, how === "saved");
    story.push(`${how} ${JSON.stringify(profile)}`);
    // What that save was to take back is there again, unless it is written or changed since.
    const back = log.filter((entry) => entry.undone && entry.tried);
    const again = new Set(
      how === "saved"
        ? []
        : back.filter(
            ({ name }) =>
              before[name] === profile[name] &&
              profile[name] !== value(name) &&
              log.filter((entry) => entry.name === name).at(-1)?.tried &&
              !log.some((entry) => entry.name === name && entry.undone && !entry.tried),
          ),
    );
    for (const entry of back)
      if (again.has(entry)) entry.undone = false;
      else if (how === "saved") log.splice(log.indexOf(entry), 1);
  };

  for (let turn = 0; turn < 60; turn += 1) {
    const move = roll(10);
    if (move < 4) {
      const name = NAMES[roll(3)];
      const next = roll(3);
      if (value(name) === next) continue;
      state = settingChange(
        plain,
        state,
        partsOf({ ...valuesOf(state.draft), [name]: next }),
        ++count,
      );
      log.push({ id: count, name, value: next, undone: false, tried: false });
      story.push(`change ${name} ${next}`);
    } else if (move < 6) {
      const last = state.steps.filter((step) => !step.back).at(-1);
      if (!last) continue;
      const taken = settingBack(plain, state, last.id);
      const next = taken && "draft" in taken ? taken : null;
      story.push(`undo ${JSON.stringify(last.after)} ${next ? "" : "gone"}`);
      state = next ?? { ...state, steps: state.steps.filter((step) => step !== last) };
      const at = log.findIndex(({ id }) => id === last.id);
      if (!next || at < 0) continue;
      if (last.sent) log[at].undone = true;
      else log.splice(at, 1);
    } else if (move < 8) save();
    else if (move === 8) finish((["failed", "half", "saved", "saved"] as const)[roll(4)]);
    else if (!writes) {
      const name = NAMES[roll(3)];
      const other = 100 + ++count;
      // A change of the player's that is still to be saved stays on top of it.
      const waits = value(name) !== profile[name];
      const at = log.findIndex(
        ({ id, name: of, undone }) =>
          of === name && !undone && state.steps.some((step) => step.id === id && !step.sent),
      );
      log.splice(!waits || at < 0 ? log.length : at, 0, {
        id: -count,
        name,
        value: other,
        undone: false,
        tried: false,
      });
      profile = { ...profile, [name]: other };
      state = settingRead(plain, state, "A", partsOf(profile));
      story.push(`outside ${name} ${other}`);
    }
    if (JSON.stringify(valuesOf(state.draft)) !== JSON.stringify(expected())) break;
  }
  for (let turn = 0; settingUnsaved(plain, state) && turn < 4; turn += 1) {
    finish("saved");
    save();
    finish("saved");
  }
  return { story, shown: valuesOf(state.draft), profile, expected: expected() };
}

describe("any order of changes, Undos and saves", () => {
  it("ends with the same on screen, in the profile and as the player made it", () => {
    for (let seed = 0; seed < 4000; seed += 1) {
      const { story, shown, profile, expected } = play(seed);
      expect({ shown, profile }, `${seed}: ${story.join(", ")}`).toEqual({
        shown: expected,
        profile: expected,
      });
    }
  });
});
