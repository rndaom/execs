import { createContext, useContext, useEffect, useSyncExternalStore } from "react";

/** What an answer did, for the one line that says so. */
export type Said = {
  said: string;
  /** Only where the change can really be taken back. False when that failed. */
  undo?: () => Promise<boolean>;
};

export type CheckChoice = {
  id: string;
  label: string;
  note?: string;
  picture?: string;
  /** Shown as typed text above the label. */
  code?: string;
  /** What holds now. */
  on?: boolean;
  /** Nothing brings it back, so it asks for a second click. */
  forGood?: boolean;
  /** Why only this choice can't be taken now. */
  blocked?: string;
  /** Changes no file, so it also works while the game runs. */
  free?: boolean;
  /** Null when nothing was done; the question then stays. */
  run: () => Promise<Said | null>;
};

export type CheckIcon = "pack" | "damaged" | "folder" | "off" | "file" | "old";

/** One thing that waits for the player, with everything needed to settle it. */
export type Check = {
  id: string;
  icon?: CheckIcon;
  title: string;
  why: string;
  files?: readonly string[];
  /** Pick one of these, side by side. */
  pair?: boolean;
  foot?: string;
  problem?: string | null;
  choices: readonly CheckChoice[];
};

/** One answer for several questions of a kind. */
export type CheckGroup = {
  id: string;
  title: string;
  /** The questions it answers. */
  of: readonly string[];
  choice: CheckChoice;
};

export type CheckSource = { checks: readonly Check[]; groups?: readonly CheckGroup[] };

/** From this many questions of a kind on, one answer for all of them is offered. */
export const GROUP_FROM = 3;

const EMPTY: CheckSource = { checks: [] };

/** What to show, without the functions, which are new in every render. */
const shape = (source: CheckSource) => JSON.stringify(source);

/** What waits for the player, from everywhere in the app, and whether its list is open. */
export function createChecksStore() {
  const sources = new Map<string, CheckSource>();
  const listeners = new Set<() => void>();
  let snapshot = { checks: [] as Check[], groups: [] as CheckGroup[], open: false };
  const publish = (open = snapshot.open) => {
    const all = [...sources.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, source]) => source);
    snapshot = {
      checks: all.flatMap(({ checks }) => checks),
      groups: all.flatMap(({ groups = [] }) => groups),
      open,
    };
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    put(from: string, source: CheckSource | null) {
      const before = sources.get(from) ?? EMPTY;
      const next = source?.checks.length ? source : EMPTY;
      if (next !== EMPTY) sources.set(from, next);
      else sources.delete(from);
      if (shape(before) !== shape(next)) publish();
    },
    /** The newest version of a choice, whose function knows the state of now. */
    choice(check: string, id: string): CheckChoice | undefined {
      for (const { checks, groups = [] } of sources.values()) {
        const found =
          checks.find((entry) => entry.id === check)?.choices.find((entry) => entry.id === id) ??
          groups.find((entry) => entry.id === check)?.choice;
        if (found) return found;
      }
      return undefined;
    },
    open: () => publish(true),
    close: () => {
      if (snapshot.open) publish(false);
    },
    toggle: () => publish(!snapshot.open),
  };
}

export type ChecksStore = ReturnType<typeof createChecksStore>;

export const ChecksContext = createContext<ChecksStore>(createChecksStore());

export function useChecks() {
  const store = useContext(ChecksContext);
  const { checks, groups, open } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return { store, checks, groups, open };
}

/** Keeps `source` in the list for as long as the component is there. */
export function useAddChecks(from: string, source: CheckSource | null, own?: ChecksStore) {
  const above = useContext(ChecksContext);
  const store = own ?? above;
  useEffect(() => store.put(from, source));
  useEffect(() => () => store.put(from, null), [store, from]);
}

const SETTLED_KEY = "execs:settled-checks";
const MAX_SETTLED = 500;
const settledListeners = new Set<() => void>();
let settledText: string | null = null;
let settled: readonly string[] = [];

function readSettled(): readonly string[] {
  let text: string | null = null;
  try {
    text = window.localStorage.getItem(SETTLED_KEY);
  } catch {
    // Without a memory it asks again next time.
  }
  if (text !== settledText) {
    settledText = text;
    try {
      const list: unknown = JSON.parse(text ?? "[]");
      settled = Array.isArray(list) ? list.filter((entry) => typeof entry === "string") : [];
    } catch {
      settled = [];
    }
  }
  return settled;
}

function writeSettled(next: readonly string[]) {
  try {
    window.localStorage.setItem(SETTLED_KEY, JSON.stringify(next.slice(-MAX_SETTLED)));
  } catch {
    // Without a memory it asks again next time.
  }
  for (const listener of settledListeners) listener();
}

export const settleChecks = (...added: string[]) =>
  writeSettled([...readSettled().filter((key) => !added.includes(key)), ...added]);

const unsettleChecks = (...gone: string[]) =>
  writeSettled(readSettled().filter((key) => !gone.includes(key)));

function onSettled(listener: () => void) {
  settledListeners.add(listener);
  return () => {
    settledListeners.delete(listener);
  };
}

/** Questions the player answered with "it is fine as it is". */
export function useSettled() {
  const keys = useSyncExternalStore(onSettled, readSettled);
  return { keys, settle: settleChecks, unsettle: unsettleChecks };
}
