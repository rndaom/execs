import { createContext, useCallback, useContext, useEffect, useId, useRef } from "react";
import { useToast } from "../components/ui/Toast";
import type { PendingSave } from "../lib/settings-drafts";
import type { SettingsTab } from "../lib/settings-ui";

/** How long the user has to stop changing things before a save goes out. */
export const AUTOSAVE_DELAY_MS = 700;

/** How long a flush waits for what the save needs to be read. */
const HELD_LIMIT_MS = 3000;

/** Retained panes flush their debounce when hidden, and still observe unlocks. */
export const AutosaveActivity = createContext(true);

export const AutosavePending = createContext<
  ((id: string, pending: boolean, save?: PendingSave, tab?: SettingsTab) => void) | null
>(null);

/** Set before explicitly discarding/remounting retained panes. */
export const AutosaveDiscard = createContext<Readonly<{ current: boolean }> | null>(null);

/**
 * The scheduler behind `useAutosave`, as a pure step function.
 *
 * Every rule the panes depend on is here rather than tangled in effects and
 * timers: a burst of edits is one save, edits made *during* a save become one
 * follow-up save, nothing is written while TF2 holds the write lock, the draft
 * notice is said once per locked stretch, the pending save runs the moment the
 * lock lifts, and leaving a pane flushes rather than loses the debounce.
 */
export type AutosaveState = {
  /** Unsaved edits this scheduler still owes a save for. */
  dirty: boolean;
  /** The debounce elapsed while a save was already in flight. */
  due: boolean;
  /** A save is in flight. */
  saving: boolean;
  /** The draft notice has been shown for the current locked stretch. */
  announced: boolean;
};

export type AutosaveEvent =
  /** The draft changed. */
  | { type: "change"; locked: boolean }
  /** The debounce timer fired. */
  | { type: "elapsed"; locked: boolean }
  /** The save that was in flight finished, either way. */
  | { type: "settled"; locked: boolean }
  | { type: "failed"; locked: boolean }
  /** TF2 started. */
  | { type: "locked" }
  /** TF2 quit. */
  | { type: "unlocked" }
  /** The pane is going away. */
  | { type: "flush"; locked: boolean };

export type AutosaveEffect =
  | "none"
  /** (Re)start the debounce timer. */
  | "arm"
  /** Run the save now. */
  | "save"
  /** Tell the user the draft is kept until TF2 closes. */
  | "defer";

export type AutosaveStep = { state: AutosaveState; effect: AutosaveEffect };

export function autosaveInitial(): AutosaveState {
  return { dirty: false, due: false, saving: false, announced: false };
}

/** The draft notice, said once per locked stretch. */
function announce(state: AutosaveState): AutosaveStep {
  if (state.announced) {
    return { state, effect: "none" };
  }
  return { state: { ...state, announced: true }, effect: "defer" };
}

function begin(state: AutosaveState): AutosaveStep {
  return { state: { ...state, dirty: false, due: false, saving: true }, effect: "save" };
}

export function autosaveStep(state: AutosaveState, event: AutosaveEvent): AutosaveStep {
  switch (event.type) {
    case "failed": {
      if (state.dirty && state.due && !event.locked) {
        return begin({ ...state, saving: false });
      }
      const pending = { ...state, dirty: true, due: false, saving: false };
      return event.locked ? announce(pending) : { state: pending, effect: "none" };
    }
    case "change": {
      const dirty = { ...state, dirty: true };
      // While TF2 runs the edit is kept as a draft; nothing is armed, because
      // the lock lifting is what will start the save.
      return event.locked ? announce(dirty) : { state: dirty, effect: "arm" };
    }
    case "elapsed": {
      if (!state.dirty) {
        return { state, effect: "none" };
      }
      if (event.locked) {
        return announce(state);
      }
      // One save at a time: the queue serializes writes anyway, and a second
      // one now would be a save of the same draft.
      if (state.saving) {
        return { state: { ...state, due: true }, effect: "none" };
      }
      return begin(state);
    }
    case "settled": {
      const settled = { ...state, saving: false };
      if (!settled.due) {
        return { state: settled, effect: "none" };
      }
      // The debounce fired mid-save: everything typed during it collapses into
      // this one follow-up.
      if (!settled.dirty) {
        return { state: { ...settled, due: false }, effect: "none" };
      }
      return event.locked
        ? announce({ ...settled, due: false })
        : begin({ ...settled, due: false });
    }
    case "locked": {
      // A fresh stretch: the notice is owed again, and owed straight away when
      // the game started on top of unsaved edits.
      const armed = { ...state, announced: false };
      return armed.dirty ? announce(armed) : { state: armed, effect: "none" };
    }
    case "unlocked": {
      const free = { ...state, announced: false };
      if (free.dirty && free.saving) {
        return { state: { ...free, due: true }, effect: "none" };
      }
      if (!free.dirty) {
        return { state: free, effect: "none" };
      }
      return begin(free);
    }
    case "flush": {
      // Losing a debounced edit because the user clicked another pane is the
      // one failure autosave cannot have. Locked is the exception: the draft
      // survives the pane switch on its own.
      if (event.locked || !state.dirty) {
        return { state, effect: "none" };
      }
      if (state.saving) {
        return { state: { ...state, due: true }, effect: "none" };
      }
      return begin(state);
    }
  }
}

export type AutosaveOptions = {
  /** The draft differs from what is saved. */
  dirty: boolean;
  /** TF2 is running: keep the draft, write nothing. */
  locked: boolean;
  /** What to write is not known yet: keep the draft and save it once this ends. */
  held?: boolean;
  /** The player is still changing it; only a flush saves it now. */
  moving?: boolean;
  /** Runs the pane's existing write path; a promise is awaited before settling. */
  save: () => unknown;
  /**
   * Changes on every edit — the pane's serialized draft. `dirty` alone cannot
   * tell one edit from the next, so without this the debounce would never
   * restart while the user keeps dragging a slider.
   */
  token?: string;
  delay?: number;
  /** Whose settings these are, where one surface holds those of several tabs. */
  tab?: SettingsTab;
};

/**
 * Saves a pane's draft on its own, shortly after the user stops changing it.
 *
 * The write goes through whatever path the pane already used for its Apply
 * button, so writes stay serialized in `SettingsHost`'s queue and the profile
 * reload behind them is unchanged — and so the toast is driven from there,
 * once, for explicit and automatic saves alike. The only message this hook
 * raises itself is the draft notice, which no write path can know about.
 */
export function useAutosave({
  dirty,
  locked,
  held = false,
  moving = false,
  save,
  token,
  delay = AUTOSAVE_DELAY_MS,
  tab,
}: AutosaveOptions): { flush: () => Promise<boolean> } {
  const active = useContext(AutosaveActivity);
  const reportPending = useContext(AutosavePending);
  const discard = useContext(AutosaveDiscard);
  const discarded = useRef(false);
  const pendingId = useId();
  const mounted = useRef(true);
  const toast = useToast();
  const state = useRef<AutosaveState>(autosaveInitial());
  const timer = useRef<number | null>(null);
  const lockedRef = useRef(locked);
  const heldRef = useRef(held);
  const movingRef = useRef(moving);
  /** A save was due while it was held back. */
  const owed = useRef(false);
  const onReleased = useRef<(() => void)[]>([]);
  const saveRef = useRef(save);
  const tokenRef = useRef(token);
  const dirtyRef = useRef(dirty);
  /** The draft we last handed to the write path, so its echo is not re-saved. */
  const attempted = useRef<string | undefined>(undefined);
  const failed = useRef(false);
  const inFlight = useRef<Promise<void> | null>(null);
  const flushRef = useRef<() => Promise<boolean>>(() => Promise.resolve(false));
  const flushControl = useCallback(() => flushRef.current(), []);

  const report = useCallback(() => {
    if (mounted.current) {
      reportPending?.(
        pendingId,
        state.current.dirty || state.current.saving,
        {
          flush: flushControl,
          saving: state.current.saving,
          failed: failed.current,
          locked: lockedRef.current,
        },
        tab,
      );
    }
    if (!state.current.dirty && !state.current.saving) {
      // Reverting ends this draft's notice. Another edit during the same game
      // session must announce its new pending draft again.
      state.current = { ...state.current, announced: false };
      toast.resolveDraft(pendingId);
    }
  }, [reportPending, pendingId, flushControl, toast, tab]);

  saveRef.current = save;
  tokenRef.current = token;
  dirtyRef.current = dirty;
  lockedRef.current = locked;
  heldRef.current = held;
  movingRef.current = moving;

  const cancel = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  const dispatch = useCallback(
    function run(event: AutosaveEvent) {
      if (discarded.current || discard?.current) {
        return;
      }
      const next = autosaveStep(state.current, event);
      state.current = next.state;
      if (event.type === "failed") failed.current = true;
      if (
        next.effect === "save" &&
        (heldRef.current || (movingRef.current && event.type !== "flush"))
      ) {
        state.current = { ...next.state, dirty: true, saving: false };
        owed.current = true;
        report();
        return;
      }
      if (next.effect === "save") failed.current = false;
      report();
      if (next.effect === "arm") {
        cancel();
        timer.current = window.setTimeout(() => {
          timer.current = null;
          run({ type: "elapsed", locked: lockedRef.current });
        }, delay);
        return;
      }
      if (next.effect === "defer") {
        toast.deferDraft(pendingId);
        return;
      }
      if (next.effect === "save") {
        cancel();
        attempted.current = tokenRef.current;
        const submit = saveRef.current;
        // The write path owns the success and failure toasts; a rejection here
        // would only be a second report of the same thing.
        const work = Promise.resolve()
          .then(() => (discarded.current || discard?.current ? false : submit()))
          .then((result) => {
            // A failure that left nothing to save again is not kept.
            if (result === false && dirtyRef.current) {
              attempted.current = undefined;
              run({ type: "failed", locked: lockedRef.current });
            } else {
              run({ type: "settled", locked: lockedRef.current });
            }
          })
          .catch(() => {
            attempted.current = undefined;
            run({ type: "failed", locked: lockedRef.current });
          })
          .finally(() => {
            if (inFlight.current === work) inFlight.current = null;
          });
        inFlight.current = work;
      }
    },
    [cancel, delay, toast, report, discard, pendingId],
  );

  useEffect(() => {
    if (!dirty) {
      cancel();
      state.current = { ...state.current, dirty: false, due: false };
      failed.current = false;
      attempted.current = undefined;
      owed.current = false;
      report();
      return;
    }
    // A save that came back and reseeded the pane is not a new edit.
    if (token !== undefined && token === attempted.current) {
      return;
    }
    dispatch({ type: "change", locked: lockedRef.current });
  }, [dirty, token, dispatch, cancel, report]);

  useEffect(() => {
    if (held) return;
    for (const go of onReleased.current.splice(0)) go();
    if (moving || !owed.current) return;
    owed.current = false;
    if (state.current.dirty && !state.current.saving)
      dispatch({ type: "change", locked: lockedRef.current });
  }, [held, moving, dispatch]);

  useEffect(() => {
    if (locked) {
      cancel();
      dispatch({ type: "locked" });
      return;
    }
    // A save refused while the game was up must be retried, not treated as an
    // echo of itself.
    attempted.current = undefined;
    // The write may still fail, but this draft is no longer waiting for TF2.
    // Pending/failed draft protection is independent of the deferred notice.
    toast.resolveDraft(pendingId);
    dispatch({ type: "unlocked" });
  }, [locked, dispatch, cancel, toast, pendingId]);

  const flush = useCallback(async () => {
    if (heldRef.current && state.current.dirty)
      await new Promise<void>((go) => {
        onReleased.current.push(go);
        window.setTimeout(go, HELD_LIMIT_MS);
      });
    const requestedToken = tokenRef.current;
    cancel();
    dispatch({ type: "flush", locked: lockedRef.current });
    // Include any coalesced follow-up already owed when this flush began.
    while (inFlight.current) {
      await inFlight.current;
      if (tokenRef.current !== requestedToken) return false;
    }
    // The pane may be gone by now: what it still owed was saved on its way out.
    return (
      !discarded.current &&
      !state.current.dirty &&
      !state.current.saving &&
      tokenRef.current === requestedToken
    );
  }, [dispatch, cancel]);
  flushRef.current = flush;

  useEffect(() => {
    if (!active) {
      flush();
    }
  }, [active, flush]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: unmount only.
  useEffect(() => {
    mounted.current = true;
    return () => {
      if (discard?.current) {
        discarded.current = true;
        state.current = autosaveInitial();
      } else {
        // The last chance to save it.
        heldRef.current = false;
        dispatch({ type: "flush", locked: lockedRef.current });
      }
      cancel();
      mounted.current = false;
      reportPending?.(pendingId, false);
      toast.resolveDraft(pendingId);
    };
  }, []);

  return { flush };
}
