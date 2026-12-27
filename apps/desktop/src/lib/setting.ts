/**
 * One setting that saves itself: what the profile holds, what the player has
 * made of it, and every change that can still be taken back.
 *
 * A setting is made of named parts, so that a save, a profile read again and
 * an Undo each touch only what they are about. The player's last choice for a
 * part stays until it is saved or taken back, whatever is read or written in
 * the meantime.
 */

/** Values by name. A name that is missing and one that is undefined are the same. */
export type Parts = Readonly<Record<string, unknown>>;

/** What `remember` answers when an earlier value can't be made again. */
export const LOST = Symbol("lost");

export type SettingRules = {
  /** What to compare a part by; the value itself when left out. */
  key?: (name: string, value: unknown) => unknown;
  /** Parts that only follow others, such as the order of lines. They are no change of their own. */
  follows?: (name: string) => boolean;
  /**
   * `value` in a form that can still be saved once the save from `from` to `to`
   * is done, for values that point at something the profile holds.
   */
  remember?: (name: string, value: unknown, from: Parts, to: Parts) => unknown;
  /** Why these parts can't be saved, for values that name something which may be gone. */
  gone?: (parts: Parts) => string | null;
};

/** One change the player made, with just the parts it changed. */
export type SettingStep = {
  id: number;
  before: Parts;
  after: Parts;
  /** A save took it: it is being saved, or it is saved. */
  sent: boolean;
  saved: boolean;
  /** A save of it failed, and what that left in the profile is not read yet. */
  tried?: boolean;
  /** Its parts that such a save left in the profile, while others are still to be saved. */
  held?: readonly string[];
  /** Taken back: still to be saved, or in the save that runs now. */
  back: null | "waiting" | "sent";
};

export type SettingState = {
  /** Which profile, and which thing in it, the parts belong to. */
  record: string;
  /** What was read last. */
  read: Parts | null;
  saved: Parts;
  /** What the player sees. */
  draft: Parts;
  /** What the running save writes. */
  sent: Parts | null;
  /** What came back while that save ran. */
  came: Parts | null;
  /** What failed saves were writing, until the profile is read again. */
  missed: readonly Parts[];
  /** Earlier values as they can still be saved after that save, by step. */
  remembered: ReadonlyMap<number, Parts | typeof LOST>;
  steps: readonly SettingStep[];
  /** The steps of the records before this one, for when one of them comes back. */
  others: ReadonlyMap<string, readonly SettingStep[]>;
};

const MAX_STEPS = 30;
const NOTHING: ReadonlyMap<number, Parts | typeof LOST> = new Map();

export function settingInitial(record: string, seed: Parts | null): SettingState {
  const saved = seed ?? {};
  return {
    record,
    read: seed,
    saved,
    draft: saved,
    sent: null,
    came: null,
    missed: [],
    remembered: NOTHING,
    steps: [],
    others: new Map(),
  };
}

/** Every step there is, also those of other records. */
export const settingSteps = ({ others, steps }: SettingState): SettingStep[] => [
  ...[...others.values()].flat(),
  ...steps,
];

function same(rules: SettingRules, name: string, a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === undefined || b === undefined) return false;
  const key = rules.key ?? ((_: string, value: unknown) => value);
  return JSON.stringify(key(name, a)) === JSON.stringify(key(name, b));
}

/** The names of the parts in which `a` and `b` differ. */
export function changedParts(rules: SettingRules, a: Parts, b: Parts): string[] {
  if (a === b) return [];
  const names = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...names].filter((name) => !same(rules, name, a[name], b[name]));
}

/** `parts` with other values for some names. */
function withParts(parts: Parts, update: Parts): Parts {
  const next: Record<string, unknown> = { ...parts, ...update };
  for (const name of Object.keys(update)) if (update[name] === undefined) delete next[name];
  return next;
}

const pick = (parts: Parts, names: readonly string[]): Parts =>
  Object.fromEntries(names.map((name) => [name, parts[name]]));

const names = (step: SettingStep) => Object.keys(step.after);

/** The player's parts are not all saved yet. */
export function settingUnsaved(rules: SettingRules, state: SettingState): boolean {
  return state.sent !== null || changedParts(rules, state.saved, state.draft).length > 0;
}

/** The newest changes of this part, oldest first, when they are taken back and nothing else is. */
function goingBack(rules: SettingRules, state: SettingState, name: string): SettingStep[] {
  const steps = state.steps.filter((step) => name in step.after);
  const back = steps.slice(steps.map((step) => step.back === null).lastIndexOf(true) + 1);
  return back.length > 0 && same(rules, name, state.draft[name], back[0].before[name]) ? back : [];
}

/** Of the newest of `steps` that are taken back, those whose change of this part the profile still holds. */
function stillThere(
  rules: SettingRules,
  steps: readonly SettingStep[],
  name: string,
  saved: Parts,
): SettingStep[] {
  const own = steps.filter((step) => name in step.after);
  const back = own.slice(own.map((step) => step.back === null).lastIndexOf(true) + 1);
  const holds = back.map((step) => same(rules, name, step.after[name], saved[name]));
  return back.slice(0, holds.lastIndexOf(true) + 1);
}

/**
 * The steps to keep while another record is shown: of each part the changes up
 * to the one that the profile holds. What was not saved is gone.
 */
function stepsToKeep(rules: SettingRules, state: SettingState): SettingStep[] {
  const { steps, saved } = state;
  const kept = (step: SettingStep, at: number) =>
    names(step).filter((name) => {
      const holds = (other: SettingStep) =>
        name in other.after && same(rules, name, other.after[name], saved[name]);
      const first = steps.find((other) => name in other.after);
      // Not read, or changed outside: Undo says so when it gets there.
      if (
        !state.read ||
        !(steps.some(holds) || same(rules, name, first?.before[name], saved[name]))
      )
        return step.saved;
      const last = steps.map(holds).lastIndexOf(true);
      // One that was taken back before a newer change is not between the two values.
      const replaced = steps
        .slice(at, last + 1)
        .some((other) => !other.back && name in other.after);
      return at <= last && (!step.back || !replaced);
    });
  return steps.flatMap((step, at) => {
    const parts = kept(step, at);
    if (parts.length === 0) return [];
    const [before, after] = [pick(step.before, parts), pick(step.after, parts)];
    return [{ ...step, before, after, sent: true, saved: true, back: null, tried: false }];
  });
}

/** Without the steps that are taken back and saved, or that change nothing any more. */
function settled(rules: SettingRules, state: SettingState): SettingState {
  const steps: SettingStep[] = [];
  for (const step of [...state.steps].reverse()) {
    const waits = step.back === "waiting" && state.sent === null && !step.tried;
    const stays = waits
      ? names(step).some(
          (name) =>
            !same(rules, name, state.draft[name], state.saved[name]) ||
            // Taking a newer change back leads to this one's earlier value again.
            steps.some((newer) => name in newer.after),
        )
      : changedParts(rules, step.before, step.after).length > 0;
    if (stays) steps.unshift(step);
  }
  return steps.length === state.steps.length ? state : { ...state, steps };
}

/**
 * The profile was read. The player's own parts stay; everything else, also what
 * was changed outside this app, is as it was read. Reading during a save is
 * kept until the save says how it went.
 */
export function settingRead(
  rules: SettingRules,
  state: SettingState,
  record: string,
  seed: Parts | null,
): SettingState {
  if (record !== state.record) {
    const others = new Map(state.others);
    others.set(state.record, stepsToKeep(rules, state));
    const steps = others.get(record) ?? [];
    others.delete(record);
    return { ...settingInitial(record, seed), steps, others };
  }
  if (!seed || (state.read && changedParts(rules, state.read, seed).length === 0)) return state;
  if (state.sent) return { ...state, read: seed, came: seed };
  const outside = changedParts(rules, state.saved, seed);
  /** A save that failed wrote this change, or a newer one of the same part. */
  const written = (at: number, name: string) =>
    outside.includes(name) &&
    state.steps
      .slice(at)
      .some(
        (step) =>
          step.tried && name in step.after && same(rules, name, step.after[name], seed[name]),
      );
  /** The first of the player's changes of this part that is still to be saved. */
  const firstUnsaved = (name: string) =>
    state.steps.findIndex((step) => name in step.after && !step.sent && !step.back);
  const theirs = outside.filter(
    (name) =>
      !written(0, name) &&
      (same(rules, name, state.draft[name], state.saved[name]) ||
        (goingBack(rules, state, name).length > 0 && firstUnsaved(name) < 0)),
  );
  const steps = state.steps.map((step, at): SettingStep => {
    const kept = step.held?.filter((name) => !outside.includes(name));
    if (!step.tried) return step.held ? { ...step, held: kept } : step;
    const held = names(step).filter((name) => written(at, name) || kept?.includes(name));
    const saved = held.length === names(step).length || (step.back !== null && held.length > 0);
    return { ...step, tried: false, sent: saved, saved, held };
  });
  for (const name of outside) {
    // Taking back a change that waits leads to what the profile holds now.
    const at = firstUnsaved(name);
    const own = state.missed.some((sent) => same(rules, name, sent[name], seed[name]));
    if (at >= 0 && !own && !written(0, name))
      steps[at] = { ...steps[at], before: withParts(steps[at].before, pick(seed, [name])) };
  }
  return settled(rules, {
    ...state,
    read: seed,
    missed: [],
    saved: seed,
    // The parts that did not change also take the form in which they were read.
    draft: withParts(
      state.draft,
      pick(seed, [
        ...theirs,
        ...Object.keys(seed).filter((name) => same(rules, name, state.draft[name], seed[name])),
      ]),
    ),
    steps,
  });
}

/**
 * The player changed something. With `onto` it goes on with that step, as a
 * slider does while it moves, as long as no save took the step. It has to change
 * the same parts, unless it is all one `drag`.
 */
export function settingChange(
  rules: SettingRules,
  state: SettingState,
  wanted: Parts,
  id: number,
  onto?: number,
  drag = false,
): SettingState {
  const unsaved = changedParts(rules, state.saved, wanted);
  // With every other part as saved, those that only follow are so too.
  const next = unsaved.every((name) => rules.follows?.(name))
    ? withParts(wanted, pick(state.saved, unsaved))
    : wanted;
  const changed = changedParts(rules, state.draft, next);
  if (changed.every((name) => rules.follows?.(name))) return state;
  const last = state.steps.at(-1);
  const goesOn =
    last !== undefined &&
    last.id === onto &&
    !last.sent &&
    (drag ||
      (changed.every((name) => name in last.after) &&
        names(last).every((name) => changed.includes(name) || rules.follows?.(name))));
  const step: SettingStep = goesOn
    ? {
        ...last,
        before: { ...pick(state.draft, changed), ...last.before },
        after: { ...last.after, ...pick(next, changed) },
      }
    : {
        id,
        before: pick(state.draft, changed),
        after: pick(next, changed),
        sent: false,
        saved: false,
        back: null,
      };
  return settled(rules, {
    ...state,
    draft: next,
    steps: [...(goesOn ? state.steps.slice(0, -1) : state.steps), step].slice(-MAX_STEPS),
  });
}

/** Everything that waits goes into the save that starts now; `sent` is what to write. */
export function settingTake(rules: SettingRules, state: SettingState): SettingState | null {
  const changed = changedParts(rules, state.saved, state.draft);
  if (changed.length === 0) return null;
  const { saved, draft } = state;
  const remembered = new Map<number, Parts | typeof LOST>();
  if (rules.remember)
    for (const step of state.steps) {
      const values: Record<string, unknown> = {};
      for (const name of names(step))
        if (changed.includes(name))
          values[name] = rules.remember(name, step.before[name], saved, draft);
      if (Object.values(values).includes(LOST)) remembered.set(step.id, LOST);
      else if (Object.keys(values).length > 0)
        remembered.set(step.id, withParts(step.before, values));
    }
  return {
    ...state,
    sent: draft,
    came: null,
    remembered,
    steps: state.steps.map((step) =>
      step.back ? { ...step, back: "sent" } : step.sent ? step : { ...step, sent: true },
    ),
  };
}

/** The steps without one that can't be taken back, and without the older ones it stood on. */
function without(steps: readonly SettingStep[], lost: SettingStep): SettingStep[] {
  const at = steps.indexOf(lost);
  return steps.filter(
    (step, index) => index > at || (index < at && !names(step).some((name) => name in lost.after)),
  );
}

/** The save is written, and the profile was read after it. */
function settledSave(rules: SettingRules, state: SettingState, sent: Parts): SettingState {
  const saved = state.came ?? sent;
  /** A value the save wrote, in the form in which the profile holds it. */
  const asSaved = (parts: Parts): Parts => ({
    ...parts,
    ...pick(
      saved,
      Object.keys(parts).filter((name) => same(rules, name, parts[name], sent[name])),
    ),
  });
  const all = new Set([...Object.keys(state.draft), ...Object.keys(sent), ...Object.keys(saved)]);
  // What was not changed again since is as the profile has it.
  let draft = withParts(
    state.draft,
    pick(
      saved,
      [...all].filter((name) => same(rules, name, state.draft[name], sent[name])),
    ),
  );
  let steps = state.steps
    .filter((step) => step.back !== "sent")
    .map((step): SettingStep => {
      const kept = state.remembered.get(step.id);
      const before = kept && kept !== LOST ? kept : step.before;
      return {
        ...step,
        before: asSaved(before),
        after: asSaved(step.after),
        saved: step.saved || step.sent,
      };
    });
  for (const [id, kept] of state.remembered) {
    const step = steps.find((entry) => entry.id === id);
    if (!step) continue;
    const back = names(step).filter((name) => goingBack(rules, state, name)[0]?.id === id);
    // Taken back while this save ran: the way back leads through what it left.
    if (step.back) draft = withParts(draft, pick(kept === LOST ? saved : step.before, back));
    if (kept === LOST) steps = without(steps, step);
  }
  return { ...state, saved, draft, steps };
}

/** Nothing or only a part of the save was written. */
function failedSave(
  rules: SettingRules,
  state: SettingState,
  sent: Parts,
  keep: boolean,
  known: boolean,
): SettingState {
  const saved = state.came ?? state.saved;
  const written = (name: string, value: unknown) =>
    same(rules, name, value, saved[name]) && !same(rules, name, value, state.saved[name]);
  const update: Record<string, unknown> = {};
  for (const name of new Set([...Object.keys(state.draft), ...Object.keys(saved)])) {
    const mine =
      !same(rules, name, state.draft[name], state.saved[name]) ||
      !same(rules, name, sent[name], state.saved[name]);
    if (!mine) update[name] = saved[name];
  }
  let steps = state.steps.map((step): SettingStep => {
    if (step.back !== "sent") return step;
    if (!known) return { ...step, back: "waiting" };
    // It could not be taken back, so what it changed is there again.
    const own = names(step).filter((name) => {
      const back = goingBack(rules, state, name);
      return (
        back.includes(step) &&
        // With another one taken back since, both still wait for the next save.
        back.every((entry) => entry.back === "sent") &&
        !same(rules, name, back[0].before[name], saved[name])
      );
    });
    if (own.length === 0) return { ...step, back: "waiting" };
    for (const name of own) update[name] = step.after[name];
    return { ...step, back: null };
  });
  // The way back from such a step leads through the older ones taken back with it.
  for (let at = steps.length - 2; at >= 0; at -= 1) {
    if (steps[at].back !== "waiting") continue;
    const again = names(steps[at]).some((name) => {
      const back = goingBack(rules, state, name);
      return (
        back.includes(state.steps[at]) &&
        steps.some((step, newer) => newer > at && !step.back && back.includes(state.steps[newer]))
      );
    });
    if (again) steps[at] = { ...steps[at], back: null };
  }
  const tried = steps;
  /** This change is in the profile, or it was until a newer one replaced it there. */
  const kept = (at: number, name: string) =>
    tried
      .slice(at)
      .some(
        (step) =>
          step.sent &&
          name in step.after &&
          (written(name, step.after[name]) || step.held?.includes(name)),
      );
  steps = tried.flatMap((step, at): SettingStep[] => {
    if (!step.sent || step.saved) return [step];
    if (names(step).every((name) => kept(at, name))) return [{ ...step, saved: true }];
    if (!step.back || !known) return [{ ...step, sent: false, tried: !known }];
    // Of one that was taken back meanwhile, only what came into the profile is left to take back.
    const there = names(step).filter((name) => kept(at, name));
    if (there.length === 0) return [];
    return [
      { ...step, before: pick(step.before, there), after: pick(step.after, there), saved: true },
    ];
  });
  if (!keep) {
    for (const [index, step] of state.steps.entries()) {
      if (!step.sent || step.saved || step.back) continue;
      if (steps.some(({ id, saved: written }) => id === step.id && written)) continue;
      const there = names(step).filter((name) => kept(index, name));
      const [before, after] = [pick(step.before, there), pick(step.after, there)];
      steps = steps.flatMap((entry) => {
        if (entry.id !== step.id) return [entry];
        return there.length > 0 ? [{ ...step, before, after, saved: true }] : [];
      });
      for (const name of names(step)) {
        if (there.includes(name)) continue;
        // A newer change now starts from what the profile holds.
        const at = steps.findIndex((entry) => entry.id > step.id && name in entry.after);
        if (at >= 0)
          steps[at] = { ...steps[at], before: withParts(steps[at].before, pick(saved, [name])) };
        else update[name] = saved[name];
        // Older ones that were to be taken back, but that the profile still holds, can be again.
        const older = steps.filter((entry) => entry.id < step.id);
        const again = stillThere(rules, older, name, saved);
        steps = steps.map((entry) =>
          entry.back === "waiting" && again.includes(entry) ? { ...entry, back: null } : entry,
        );
      }
    }
  }
  return { ...state, saved, draft: withParts(state.draft, update), steps };
}

/**
 * The save that ran is over. One that failed leaves the player's changes to be
 * saved again, or with `keep` off puts back what the profile holds; a step that
 * was being taken back can then be taken back again. With `known` off the profile
 * could not be read since, so nothing is let go of before it is.
 */
export function settingSettle(
  rules: SettingRules,
  state: SettingState,
  ok: boolean,
  keep = true,
  known = true,
): SettingState {
  const sent = state.sent ?? state.draft;
  const started = state.sent
    ? state
    : {
        ...state,
        steps: state.steps.map(
          (step): SettingStep => (step.back ? { ...step, back: "sent" } : { ...step, sent: true }),
        ),
      };
  const next = ok
    ? settledSave(rules, started, sent)
    : failedSave(rules, started, sent, keep || !known, known);
  const missed = ok || known ? [] : [...state.missed, sent];
  return settled(rules, { ...next, sent: null, came: null, missed, remembered: NOTHING });
}

/**
 * Takes one step back: only the parts it changed, and only where they still are
 * what it made them. Null while the profile is not read, which leaves the step
 * for later; `gone` when it can't be taken back any more, with a reason if there
 * is one of its own.
 */
export function settingBack(
  rules: SettingRules,
  state: SettingState,
  id: number,
): SettingState | { gone: string | null } | null {
  const step = state.steps.find((entry) => entry.id === id);
  if (!step) return { gone: null };
  if (!state.read) return null;
  const still = names(step).filter((name) =>
    same(rules, name, state.draft[name], step.after[name]),
  );
  const draft = withParts(state.draft, pick(step.before, still));
  if (!still.some((name) => !rules.follows?.(name))) return { gone: null };
  const gone = rules.gone?.(draft);
  if (gone) return { gone };
  const steps =
    step.sent || step.tried
      ? state.steps.map(
          (entry): SettingStep => (entry === step ? { ...step, back: "waiting" } : entry),
        )
      : state.steps.filter((entry) => entry !== step);
  return settled(rules, { ...state, draft, steps });
}

/** Lets go of everything that is not saved. */
export function settingDiscard(rules: SettingRules, state: SettingState): SettingState {
  return settled(rules, {
    ...state,
    draft: state.saved,
    steps: state.steps
      .filter((step) => step.sent)
      .map((step) => (step.back === "waiting" ? { ...step, back: null } : step)),
  });
}

export function settingWithout(state: SettingState, id: number): SettingState {
  const left = (steps: readonly SettingStep[]) => steps.filter((step) => step.id !== id);
  return {
    ...state,
    steps: left(state.steps),
    others: new Map([...state.others].map(([record, steps]) => [record, left(steps)])),
  };
}
