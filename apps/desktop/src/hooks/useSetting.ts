import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { parseInvokeError } from "../lib/bridge";
import {
  changedParts,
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
  settingSteps,
  settingTake,
  settingUnsaved,
  settingWithout,
} from "../lib/setting";
import type { SettingsTab } from "../lib/settings-ui";
import { CHANGED_SINCE, nextStepId, UndoContext, type Undone } from "../scene/useSceneUndo";
import { useAutosave } from "./useAutosave";
import { useCommitted } from "./useCommitted";

const PLAIN: SettingRules = {};
const asParts = (value: unknown) => value as Parts;
/** What a save answers that was refused before it wrote anything. */
export const REFUSED = Symbol("refused");
const NO_WAY_BACK = "What was there before is gone.";

/**
 * For a setting with `keepFailed` off: TF2 that just started refuses a change
 * before any of it is written, so that one waits like the others.
 */
export async function saveUnlessRunning(
  write: (action: () => Promise<void>) => Promise<boolean>,
  action: () => Promise<void>,
): Promise<boolean | typeof REFUSED> {
  let refused = false;
  const saved = await write(async () => {
    try {
      await action();
    } catch (error) {
      refused = parseInvokeError(error).code === "GameRunning";
      throw error;
    }
  });
  return refused ? REFUSED : saved;
}

export type SettingOptions<T> = {
  /** Which profile, and which thing in it, this is about; another one starts afresh. */
  record: string;
  /** What the profile holds, or null while that is not known. */
  seed: T | null;
  /**
   * Parts that change on their own; a plain record of values needs neither of
   * these. Both have to stay the same function between renders.
   */
  split?: (value: T) => Parts;
  join?: (parts: Parts) => T;
  rules?: SettingRules;
  /** Off while what the profile holds is being read: changes wait for it, unsaved. */
  ready?: boolean;
  /** TF2 is running: keep the changes, write nothing. */
  locked: boolean;
  /**
   * Saves `next` of what `take` returns; false when that failed, or `REFUSED` when
   * nothing was written because it can't be now. Call `take` where the write
   * begins, so that nothing older can be written over a newer change. It returns
   * null when there is nothing left to save.
   */
  save: (take: () => { next: T; saved: T } | null) => Promise<unknown>;
  /** A save may keep something else than it was given; the seed then says what. */
  reread?: boolean;
  /** What Undo calls a change; without it a change is no step of Undo. */
  name?: (before: T, after: T) => string;
  /** Off for a change that can't simply be saved again; what the profile holds then shows again. */
  keepFailed?: boolean;
  delay?: number;
  tab?: SettingsTab;
};

export type Setting<T> = {
  /** What the player sees. */
  value: T;
  /** What the profile holds. */
  saved: T;
  /** Shows at once and saves by itself. */
  change: (update: T | ((now: T) => T), name?: string) => void;
  unsaved: boolean;
  /** A save runs. */
  saving: boolean;
  /** What is shown could not be saved. */
  failed: boolean;
  /** Saves now what waits. */
  flush: () => Promise<boolean>;
  /** Back to what the profile holds. */
  discard: () => void;
  /** The same, and no step of it can be taken back any more. */
  forget: () => void;
};

/** Whether the pointer is down, and how often it went down so far. */
const pointer = { down: false, count: 0, onUp: new Set<() => void>() };
/** The slider or number that moves by keys, and how often another control took over. */
const keys: { control: unknown; count: number } = { control: null, count: 0 };
if (typeof window !== "undefined") {
  const up = (event: Event) => {
    if (event.type === "blur" && event.target !== window) return;
    pointer.down = false;
    for (const go of pointer.onUp) go();
    pointer.onUp.clear();
  };
  window.addEventListener(
    "pointerdown",
    () => {
      pointer.down = true;
      pointer.count += 1;
    },
    true,
  );
  for (const type of ["pointerdown", "focusin"])
    window.addEventListener(type, () => (keys.control = null), true);
  for (const type of ["pointerup", "pointercancel", "blur"])
    window.addEventListener(type, up, true);
}

let holding = false;
/** Makes the change a timer makes while an arrow is held; all of them are one until it is let go of. */
export function whileHeld(step: () => void) {
  holding = true;
  try {
    step();
  } finally {
    holding = false;
  }
}

const byKeys = (control: unknown) => {
  if (keys.control !== control) {
    keys.control = control;
    keys.count += 1;
  }
  return `drag by keys ${keys.count}`;
};

/**
 * Names what the player is in the middle of: a slider or number that moves is one change
 * until it is let go of, and so are an arrow that is held and a text that is
 * typed. Null for a single change.
 */
function gesture(): string | null {
  const event = typeof window === "undefined" ? undefined : window.event;
  if (event?.type.startsWith("pointer")) return `drag ${pointer.count}`;
  if (holding) return `drag ${pointer.count}`;
  const target = event?.target as Partial<HTMLInputElement> | null | undefined;
  if (target?.tagName !== "INPUT" || target.type === "checkbox" || target.type === "radio")
    return null;
  if (event?.type === "keydown") return byKeys(target);
  if (event?.type !== "input") return null;
  if (pointer.down) return `drag ${pointer.count}`;
  const number = target.type === "range" || target.getAttribute?.("inputmode") === "decimal";
  if (!number) return `text ${pointer.count}`;
  return byKeys(target);
}

/**
 * A setting of the profile: every change shows at once, saves itself a moment
 * later and is a step of Undo from the start. `lib/setting.ts` has the rules.
 */
export function useSetting<T>({
  record,
  seed,
  split = asParts,
  join = asParts as (parts: Parts) => T,
  rules = PLAIN,
  ready = true,
  locked,
  save,
  reread = false,
  name,
  keepFailed = true,
  delay,
  tab,
}: SettingOptions<T>): Setting<T> {
  const undo = useContext(UndoContext);
  const committed = useCommitted();
  const parts = useMemo(() => (seed === null ? null : split(seed)), [seed, split]);
  const [state, setState] = useState(() => settingInitial(record, parts));
  // Everything is worked out from the newest state, not from the last one drawn.
  const now = useRef(state);
  const waiting = useRef(new Map<number, (done: Undone) => void>());
  const known = parts !== null;
  const latest = useRef({ rules, split, join, save, name, keepFailed, undo, known });
  latest.current = { rules, split, join, save, name, keepFailed, undo, known };

  const put = useCallback((next: SettingState) => {
    const before = now.current;
    if (next === before) return;
    now.current = next;
    setState(next);
    const steps = settingSteps(next);
    for (const { id } of settingSteps(before)) {
      const step = steps.find((entry) => entry.id === id);
      if (step?.back) continue;
      waiting.current.get(id)?.(!step);
      waiting.current.delete(id);
      if (!step) latest.current.undo.drop(id);
    }
  }, []);

  const shown = settingRead(rules, state, record, parts);
  useLayoutEffect(() => {
    put(settingRead(latest.current.rules, now.current, record, parts));
  }, [put, record, parts]);
  useEffect(
    () => () => {
      for (const { id } of settingSteps(now.current)) latest.current.undo.drop(id);
      for (const done of waiting.current.values()) done(true);
      waiting.current.clear();
    },
    [],
  );

  const flushNow = useRef(() => Promise.resolve(false));
  const back = useCallback(
    async (id: number): Promise<Undone> => {
      const next = settingBack(latest.current.rules, now.current, id);
      if (!next) return false;
      if ("gone" in next) {
        put(settingWithout(now.current, id));
        return { gone: next.gone ?? CHANGED_SINCE };
      }
      const done = new Promise<Undone>((resolve) => waiting.current.set(id, resolve));
      put(next);
      // What is taken back after it may need it saved.
      void committed().then(() => flushNow.current());
      return done;
    },
    [put, committed],
  );

  const [moving, setMoving] = useState(false);
  const stopped = useCallback(() => setMoving(false), []);
  const going = useRef<{ step: number; gesture: string } | null>(null);

  const change = useCallback(
    (update: T | ((value: T) => T), label?: string) => {
      const { rules, split, join, name, undo } = latest.current;
      const before = join(now.current.draft);
      const after = typeof update === "function" ? (update as (value: T) => T)(before) : update;
      const last = now.current.steps.at(-1)?.id;
      const id = nextStepId();
      const own = gesture();
      const goesOn =
        own !== null &&
        going.current?.gesture === own &&
        going.current.step === last &&
        (!name || undo.newest() === last);
      const { current } = now;
      const onto = goesOn ? last : undefined;
      put(settingChange(rules, current, split(after), id, onto, own?.startsWith("drag")));
      if (now.current === current) return;
      const step = now.current.steps.at(-1)?.id;
      going.current = own !== null && step !== undefined ? { step, gesture: own } : null;
      if (own !== null && pointer.down) {
        setMoving(true);
        pointer.onUp.add(stopped);
      }
      if (name && step === id)
        undo.add({ id, label: label ?? name(before, after), undo: () => back(id) });
    },
    [put, back, stopped],
  );

  const failedDraft = useRef<Parts | null>(null);
  const submit = async () => {
    const { save, join, rules, keepFailed } = latest.current;
    let mine: Parts | null = null;
    const take = () => {
      const next = settingTake(rules, now.current);
      if (!next) return null;
      mine = next.sent;
      put(next);
      return { next: join(next.sent as Parts), saved: join(next.saved) };
    };
    let ok = false;
    let refused = false;
    try {
      const answer = await save(take);
      refused = answer === REFUSED;
      ok = answer !== false && !refused;
    } catch {
      // The write reports why.
    }
    // The profile was read after the write; its answer has to be here first.
    await committed();
    const { current } = now;
    if (mine ? current.sent === mine : !ok) {
      if (ok)
        for (const [id, kept] of current.remembered) {
          if (kept !== LOST) continue;
          waiting.current.get(id)?.({ gone: NO_WAY_BACK });
          waiting.current.delete(id);
        }
      const kept = ok && reread ? { ...current, came: current.came ?? current.read } : current;
      // One that never began can simply be saved again.
      const keep = keepFailed || refused || mine === null;
      const next = settingSettle(rules, kept, ok, keep, latest.current.known);
      failedDraft.current = ok ? null : next.draft;
      put(next);
    }
    return ok;
  };

  const token = useMemo(() => {
    const { draft } = shown;
    const key = rules.key ?? ((_: string, value: unknown) => value);
    return JSON.stringify([
      shown.record,
      ...Object.keys(draft)
        .sort()
        .map((name) => [name, key(name, draft[name])]),
    ]);
  }, [shown, rules]);
  const { draft, saved } = shown;
  const unsaved = settingUnsaved(rules, shown);
  const failed =
    unsaved &&
    failedDraft.current !== null &&
    changedParts(rules, failedDraft.current, draft).length === 0;
  const { flush } = useAutosave({
    dirty: unsaved,
    locked,
    held: !ready,
    moving,
    token,
    save: submit,
    delay,
    tab,
  });

  flushNow.current = flush;

  const value = useMemo(() => join(draft), [draft, join]);
  return {
    value,
    saved: useMemo(() => join(saved), [saved, join]),
    change,
    unsaved,
    saving: shown.sent !== null,
    failed,
    flush,
    discard: useCallback(() => put(settingDiscard(latest.current.rules, now.current)), [put]),
    forget: useCallback(
      () => put({ ...settingDiscard(latest.current.rules, now.current), steps: [] }),
      [put],
    ),
  };
}
