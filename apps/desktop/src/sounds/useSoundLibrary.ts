import { useEffect, useMemo, useState } from "react";
import type { Api } from "../lib/api";
import type { ComfigHitsound, HitsoundKind, PickedHitsound } from "../lib/bridge";
import {
  comfigEntries,
  filterSoundLibrary,
  ownEntry,
  pageSoundLibrary,
  readSoundFavorites,
  type SoundFilter,
  type SoundLibraryEntry,
  type SoundSort,
  soundAccessibleNames,
  stockEntries,
  writeSoundFavorites,
} from "../lib/sound-library";

/** Files added by hand, or every sound from one GameBanana upload. */
export type AddedSounds = { files: PickedHitsound[]; from?: string };

/** The library's sources, and what of it is on screen. */
export function useSoundLibrary(
  api: Pick<Api, "listStockHitsounds" | "comfigHitsoundIndex">,
  picked: AddedSounds,
  target: HitsoundKind,
  /** Off for a game that has none of TF2's own sounds. */
  stock = true,
) {
  const [stockStems, setStockStems] = useState<string[] | null>(null);
  const [comfigIndex, setComfigIndex] = useState<ComfigHitsound[] | null>(null);
  const [stockError, setStockError] = useState<string | null>(null);
  const [comfigError, setComfigError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SoundSort>("suggested");
  const [filter, setFilter] = useState<SoundFilter>("all");
  const [favorites, setFavorites] = useState<Set<string>>(readSoundFavorites);
  const [page, setPage] = useState(0);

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

  const all = useMemo<SoundLibraryEntry[]>(
    () => [
      ...picked.files.map((file) => ownEntry(file, picked.from)),
      ...(stock ? stockEntries() : []),
      ...comfigEntries(comfigIndex ?? []),
    ],
    [picked, stock, comfigIndex],
  );
  const rows = useMemo(
    () => filterSoundLibrary(all, query, sort, { filter, favorites, target }),
    [all, query, sort, filter, favorites, target],
  );
  const paged = useMemo(() => pageSoundLibrary(rows, page), [rows, page]);
  const names = useMemo(() => soundAccessibleNames(all), [all]);
  const single = useMemo(() => {
    const labels = new Map<string, boolean>();
    for (const { label } of all) labels.set(label, !labels.has(label));
    return labels;
  }, [all]);
  const first = <T>(set: (value: T) => void) => {
    return (value: T) => {
      set(value);
      setPage(0);
    };
  };
  return {
    total: all.length,
    count: rows.length,
    paged,
    names,
    /** Whether no other sound has the same name. */
    single: (entry: SoundLibraryEntry) => single.get(entry.label) === true,
    loading,
    stockError,
    comfigError,
    reload: () => setReloadKey((current) => current + 1),
    query,
    setQuery: first(setQuery),
    sort,
    setSort: first(setSort),
    filter,
    setFilter: first(setFilter),
    setPage,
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
