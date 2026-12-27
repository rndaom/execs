import { useSyncExternalStore } from "react";
import type { GameBananaSort } from "../lib/bridge";
import { GAMEBANANA_DEFAULT_SORT, GAMEBANANA_SORTS } from "../lib/gamebanana-browser-ui";
import { browserStorage } from "../lib/settings-ui";

const STORAGE_KEY = "execs.gamebanana.sort";
const watchers = new Set<() => void>();
/** Used where nothing can be stored. */
let unstored: GameBananaSort = GAMEBANANA_DEFAULT_SORT;

function read(): GameBananaSort {
  const storage = browserStorage();
  if (!storage) return unstored;
  const stored = storage.getItem(STORAGE_KEY);
  return GAMEBANANA_SORTS.find(({ id }) => id === stored)?.id ?? GAMEBANANA_DEFAULT_SORT;
}

function choose(sort: GameBananaSort) {
  try {
    const storage = browserStorage();
    if (storage) storage.setItem(STORAGE_KEY, sort);
    else unstored = sort;
  } catch {
    // Remembering it is a convenience, not a requirement.
  }
  for (const changed of watchers) changed();
}

function watch(changed: () => void) {
  watchers.add(changed);
  return () => {
    watchers.delete(changed);
  };
}

/** The order of TF2's GameBanana lists: one choice for all of them, kept between visits. */
export function useGameBananaSort(): [GameBananaSort, (sort: GameBananaSort) => void] {
  return [useSyncExternalStore(watch, read), choose];
}
