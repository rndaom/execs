import type { DeadlockSceneState } from "../lib/bridge";
import { DEADLOCK_TAB_LABELS, type DeadlockTab, deadlockPanel } from "../lib/deadlock-ui";

/** Where the player is on Home: a hero, that hero's list beside him, or your own view. */
export type HomeView = { at: "hero" | "looks" | "eye" };

/** What Home remembers between visits. Nothing here reaches Deadlock or a profile. */
export type HomeMemory = {
  hero: string | null;
  places: { hero: string | null; view: string | null };
};

const HOME_KEY = "execs:deadlock-home";
const OPEN_KEY = "execs:deadlock-open";

function read(storage: Pick<Storage, "getItem"> | null, key: string): Record<string, unknown> {
  try {
    const stored: unknown = JSON.parse(storage?.getItem(key) ?? "null");
    return stored && typeof stored === "object" ? (stored as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function write(storage: Pick<Storage, "setItem"> | null, key: string, value: unknown): void {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    // Remembering is a convenience.
  }
}

const text = (value: unknown) => (typeof value === "string" ? value : null);

export function readHomeMemory(storage: Pick<Storage, "getItem"> | null): HomeMemory {
  const { hero, place, view } = read(storage, HOME_KEY);
  return { hero: text(hero), places: { hero: text(place), view: text(view) } };
}

export function writeHomeMemory(
  storage: Pick<Storage, "setItem"> | null,
  { hero, places }: HomeMemory,
): void {
  write(storage, HOME_KEY, { hero, place: places.hero, view: places.view });
}

/** What was open when the player went to the other game, for as long as the app is open. */
export function readOpen(storage: Pick<Storage, "getItem"> | null): {
  tab: DeadlockTab;
  view: HomeView;
} {
  const { tab: name, at: place } = read(storage, OPEN_KEY);
  const tab =
    typeof name === "string" && Object.hasOwn(DEADLOCK_TAB_LABELS, name)
      ? (name as DeadlockTab)
      : "home";
  // A panel is beside your own view.
  if (deadlockPanel(tab)) return { tab, view: { at: "eye" } };
  return { tab, view: { at: place === "eye" || place === "looks" ? place : "hero" } };
}

export function writeOpen(
  storage: Pick<Storage, "setItem"> | null,
  tab: DeadlockTab,
  view: HomeView,
): void {
  write(storage, OPEN_KEY, { tab, at: view.at });
}

/** Where nothing is made for your own view, it is shown in a hero's place. */
export function placesOf(state: DeadlockSceneState | null, kind: "hero" | "view") {
  const places = state?.places ?? [];
  const own = places.filter((place) => place.kind === kind);
  return own.length ? own : places.filter((place) => place.kind === "hero");
}

/** The remembered one where it is still offered, or the first. */
export function chosen<T extends { id: string }>(
  offered: readonly T[],
  remembered: string | null,
): T | undefined {
  return offered.find(({ id }) => id === remembered) ?? offered[0];
}
