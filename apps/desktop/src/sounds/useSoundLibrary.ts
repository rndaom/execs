import { useEffect, useMemo, useState } from "react";
import type { Api } from "../lib/api";
import type { ComfigHitsound, HitsoundKind, PickedHitsound } from "../lib/bridge";
import {
  comfigEntries,
  filterSoundLibrary,
  ownEntry,
  readSoundFavorites,
  type SoundFilter,
  type SoundLibraryEntry,
  soundAccessibleNames,
  stockEntries,
  writeSoundFavorites,
} from "../lib/sound-library";

/** Files added by hand, or every sound from one GameBanana upload. */
export type AddedSounds = { files: PickedHitsound[]; from?: string };

const NO_MODS: SoundLibraryEntry[] = [];

/** Tiles to start with, and how many more come when the end is near. */
const STEP = 60;

/** GameBanana's sounds, whose list is part of the app; the rest works without it. */
export function useSoundMods<T>(read: () => Promise<T[]>): T[] {
  const [mods, setMods] = useState<T[]>([]);
  useEffect(() => {
    let cancelled = false;
    (async () => read())().then(
      (list) => !cancelled && setMods(list),
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [read]);
  return mods;
}

/** The library's sources, and what of it is on screen. */
export function useSoundLibrary(
  api: Pick<Api, "listStockHitsounds" | "comfigHitsoundIndex">,
  picked: AddedSounds,
  target: HitsoundKind,
  {
    stock = true,
    extra = null,
    extraId = null,
    mods = NO_MODS,
  }: {
    /** Off for a game that has none of TF2's own sounds. */
    stock?: boolean;
    /** One more sound for the slot being chosen. */
    extra?: SoundLibraryEntry | null;
    /** What its own list calls it, which then shows it instead. */
    extraId?: string | null;
    /** GameBanana's sounds. */
    mods?: SoundLibraryEntry[];
  } = {},
) {
  const [stockStems, setStockStems] = useState<string[] | null>(null);
  const [comfigIndex, setComfigIndex] = useState<ComfigHitsound[] | null>(null);
  const [stockError, setStockError] = useState<string | null>(null);
  const [comfigError, setComfigError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<SoundFilter>("all");
  const [favorites, setFavorites] = useState<Set<string>>(readSoundFavorites);
  const [limit, setLimit] = useState(STEP);

  useEffect(() => {
    void reloadKey;
    let cancelled = false;
    setLoading(true);
    setStockError(null);
    setComfigError(null);
    const stockRead = (stock ? api.listStockHitsounds() : Promise.resolve([]))
      .then((stems) => {
        if (!cancelled) setStockStems(stems);
      })
      .catch((err) => {
        if (cancelled) return;
        setStockError(err instanceof Error ? err.message : "They could not be read.");
        setStockStems((current) => current ?? []);
      });
    const comfigRead = api
      .comfigHitsoundIndex()
      .then((index) => {
        if (!cancelled) setComfigIndex(index);
      })
      .catch((err) => {
        if (!cancelled)
          setComfigError(err instanceof Error ? err.message : "The list could not be read.");
      });
    void Promise.all([stockRead, comfigRead]).then(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [api, stock, reloadKey]);

  const all = useMemo<SoundLibraryEntry[]>(() => {
    const comfig = comfigEntries(comfigIndex ?? []);
    const listed =
      extraId !== null &&
      ((comfigIndex === null && comfigError === null) ||
        [...mods, ...comfig].some(({ id }) => id === extraId));
    return [
      ...(extra && !listed ? [extra] : []),
      ...picked.files.map((file) => ownEntry(file, picked.from)),
      ...(stock ? stockEntries() : []),
      ...mods,
      ...comfig,
    ];
  }, [extra, extraId, picked, stock, mods, comfigIndex, comfigError]);
  const rows = useMemo(
    () => filterSoundLibrary(all, query, { filter, favorites, target }),
    [all, query, filter, favorites, target],
  );
  const shown = useMemo(() => rows.slice(0, limit), [rows, limit]);
  const names = useMemo(() => soundAccessibleNames(all), [all]);
  const single = useMemo(() => {
    const labels = new Map<string, boolean>();
    for (const { label } of all) labels.set(label, !labels.has(label));
    return labels;
  }, [all]);
  const first = <T>(set: (value: T) => void) => {
    return (value: T) => {
      set(value);
      setLimit(STEP);
    };
  };
  return {
    shown,
    /** Shows more of them, or undefined when all of them are. */
    more: limit < rows.length ? () => setLimit((now) => now + STEP) : undefined,
    names,
    /** Whether no other sound has the same name. */
    single: (entry: SoundLibraryEntry) => single.get(entry.label) === true,
    loading,
    stockError,
    comfigError,
    reload: () => setReloadKey((current) => current + 1),
    query,
    setQuery: first(setQuery),
    filter,
    setFilter: first(setFilter),
    favorites,
    toggleFavorite: (id: string) =>
      setFavorites((current) => {
        const next = new Set(current);
        if (!next.delete(id)) next.add(id);
        writeSoundFavorites(next);
        return next;
      }),
    /** Whether the player's game has this sound to play. */
    available: (entry: SoundLibraryEntry) => {
      const pick = entry.pickFor(target);
      return pick.kind !== "stock" || stockStems === null || stockStems.includes(pick.stem);
    },
  };
}

export type SoundLibraryState = ReturnType<typeof useSoundLibrary>;
