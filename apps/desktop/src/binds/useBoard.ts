import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type RecorderOutcome, UNBINDABLE_KEY_NOTICE_MS } from "../lib/binds-ui";
import { drawnKey } from "./keys";
import { type KeyModifier, useKeyRecorder } from "./useKeyRecorder";

/** What a key is picked for. */
export type Target = {
  name: string;
  /** The key it leaves; without one it is a key more. */
  from: string | null;
};

/** The search and the strip that waits for a key; anything else is a key. */
const FINDER = "finder";
const WAITING = "waiting";
const CLOSED = { open: false, term: "" };
const NO_KEYS: readonly string[] = [];

/** What waits for the player on a page of keys, and where the keyboard goes next. */
export function useBoard<T extends Target>({
  place,
  canRecord,
  chords = () => false,
  outcomeOf,
  onTake,
}: {
  /** The profile and page; another one ends what was begun. */
  place: string;
  canRecord: boolean;
  /** Whether a modifier held with the key belongs to it. */
  chords?: (target: T) => boolean;
  outcomeOf: (key: string | null) => RecorderOutcome;
  /** The key that was pressed or clicked while one was waited for. */
  onTake: (target: T, key: string, modifier?: KeyModifier) => void;
}) {
  const [recording, setRecording] = useState<T | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  /** A key picked for something that already does something else. */
  const [taken, setTaken] = useState<{ target: T; key: string; modifier?: KeyModifier } | null>(
    null,
  );
  const [notice, setNotice] = useState<string | null>(null);
  /** The key whose menu is open. */
  const [selected, setSelected] = useState<string | null>(null);
  const [cursor, setCursor] = useState("w");
  const [find, setFind] = useState(CLOSED);
  /** The keys of what was found last. */
  const [shown, setShown] = useState(NO_KEYS);

  const keys = useRef<HTMLDivElement | null>(null);
  const finder = useRef<HTMLInputElement | null>(null);
  const waiting = useRef<HTMLDivElement | null>(null);
  /** Where the keyboard goes once what has it is gone. */
  const focusNext = useRef<string | null>(null);
  useLayoutEffect(() => {
    const next = focusNext.current;
    if (next === null) return;
    focusNext.current = null;
    const goal =
      next === FINDER
        ? finder.current
        : next === WAITING
          ? waiting.current
          : drawnKey(keys.current, next);
    goal?.focus({ preventScroll: true });
  });
  /** A key, or the search without one. */
  const focus = (key: string | null) => {
    focusNext.current = key ?? FINDER;
  };

  /** Ends whatever waits for the player. */
  function settle() {
    setRecording(null);
    setHint(null);
    setTaken(null);
    setSelected(null);
    setFind(CLOSED);
    setShown(NO_KEYS);
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: another profile, or leaving the page, ends what was begun.
  useEffect(() => {
    settle();
    setNotice(null);
  }, [place]);
  useEffect(() => {
    if (!canRecord) {
      setRecording(null);
      setTaken(null);
    }
  }, [canRecord]);
  // The hint is transient: it explains one rejected key, then gets out of the
  // way so the strip reads true again.
  useEffect(() => {
    if (hint === null) return;
    const timer = window.setTimeout(() => setHint(null), UNBINDABLE_KEY_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [hint]);

  /** Waits for a key for the target. */
  function record(target: T) {
    settle();
    setNotice(null);
    if (!canRecord) return;
    focusNext.current = WAITING;
    setRecording(target);
  }
  function stopRecording() {
    const target = recording ?? taken?.target;
    settle();
    if (target) focus(target.from);
  }
  function take(target: T, key: string, modifier?: KeyModifier) {
    settle();
    onTake(target, key, chords(target) ? modifier : undefined);
  }

  useKeyRecorder({
    on: recording !== null && canRecord,
    chords: recording !== null && chords(recording),
    within(target) {
      const page = keys.current?.closest(".page");
      return !page || (target instanceof Node && page.contains(target));
    },
    onKey(key, modifier) {
      if (!recording) return true;
      const outcome = outcomeOf(key);
      if (outcome.kind === "unbindable") {
        // Keep listening: it must not wait on without a word because the game
        // has no name for the key.
        setHint(outcome.message);
        return false;
      }
      if (outcome.kind === "cancel") stopRecording();
      else take(recording, outcome.key, modifier);
      return true;
    },
    onStop: settle,
    onFail() {
      stopRecording();
      setNotice("Mouse capture could not start. Try again.");
    },
  });

  return {
    canRecord,
    refs: { keys, finder, waiting },
    recording,
    hint,
    taken,
    notice,
    selected,
    cursor,
    find,
    shown,
    settle,
    record,
    stopRecording,
    focus,
    say: setNotice,
    /** Asks about a key that does something else already. */
    ask: setTaken,
    open: (key: string) => setSelected(key),
    search: (term: string) => setFind({ open: true, term }),
    closeSearch: () => setFind(CLOSED),
    show: setShown,
    /** A key was clicked, or reached with the keyboard. */
    press(key: string, modifier?: KeyModifier) {
      if (recording) {
        take(recording, key, modifier);
        return;
      }
      const again = selected === key;
      settle();
      setNotice(null);
      if (!again) setSelected(key);
    },
    reach(key: string) {
      setCursor(key);
      if (!shown.includes(key)) setShown(NO_KEYS);
    },
    /** Closes the menu of a key; with `back`, the keyboard returns to the key. */
    close(back: boolean) {
      setSelected(null);
      if (back) focusNext.current = selected;
    },
  };
}

export type BoardState<T extends Target> = ReturnType<typeof useBoard<T>>;
