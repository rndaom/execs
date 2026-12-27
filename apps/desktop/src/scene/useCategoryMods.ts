import { useCallback, useEffect, useReducer } from "react";
import type { Api } from "../lib/api";
import type { GameBananaMod, GameBananaSection, GameBananaSort } from "../lib/bridge";
import type { GameId } from "../lib/game";
import { gameBananaQueryError, normalizeGameBananaQuery } from "../lib/gamebanana-browser-ui";
import { readMaturePreference } from "../lib/mods-ui";

type Listing = {
  records: GameBananaMod[];
  /** The page to ask for next, also after it failed. */
  next: number;
  complete: boolean;
  readAt: number;
  status: "idle" | "loading" | "failed";
};

const KEEP_MS = 10 * 60_000;
const MAX_PAGES = 15;
const MAX_LISTS = 60;
/** Each class or weapon by order and search, so going back costs no request. */
const kept = new Map<string, Listing>();
const watchers = new Set<() => void>();

function keep(key: string, listing: Listing) {
  // The list that changed last is the last to go.
  kept.delete(key);
  kept.set(key, listing);
  const oldest = kept.keys().next().value;
  if (kept.size > MAX_LISTS && oldest !== undefined) kept.delete(oldest);
  for (const redraw of watchers) redraw();
}

/** GameBanana's mods in the chosen order, page after page; null waits for a category. */
export function useCategoryMods(
  api: Pick<Api, "searchGameBananaMods">,
  category: number | null | "all",
  sort: GameBananaSort = "downloads",
  query = "",
  section: GameBananaSection = "mod",
  game: GameId = "tf2",
): {
  records: GameBananaMod[];
  loading: boolean;
  failed: boolean;
  complete: boolean;
  /** Why GameBanana can't search for this. */
  refused: string | null;
  more: () => void;
} {
  const mature = readMaturePreference();
  const term = normalizeGameBananaQuery(query);
  const refused = gameBananaQueryError(term);
  const key =
    category === null || refused
      ? null
      : JSON.stringify([game, section, category, mature, sort, term.toLowerCase()]);
  const [, redraw] = useReducer((count: number) => count + 1, 0);

  const load = useCallback(
    async (page: number) => {
      if (key === null || kept.get(key)?.status === "loading") return;
      const before = kept.get(key);
      const asked: Listing = {
        records: before?.records ?? [],
        next: page,
        complete: before?.complete ?? false,
        readAt: before?.readAt ?? 0,
        status: "loading",
      };
      keep(key, asked);
      let listing: Listing;
      try {
        const found = await api.searchGameBananaMods(
          term,
          sort,
          category === "all" ? null : category,
          page,
          mature,
          false,
          section,
          ...((game === "tf2" ? [] : [game]) as [GameId?]),
        );
        const shown = page === 1 ? [] : asked.records;
        const known = new Set(shown.map((mod) => mod.id));
        listing = {
          records: [...shown, ...found.records.filter((mod) => !known.has(mod.id))],
          next: page + 1,
          complete: found.complete || page >= MAX_PAGES,
          readAt: Date.now(),
          status: "idle",
        };
      } catch {
        listing = { ...asked, status: "failed" };
      }
      if (kept.get(key) === asked) keep(key, listing);
    },
    [api, category, game, key, mature, section, sort, term],
  );

  useEffect(() => {
    watchers.add(redraw);
    return () => {
      watchers.delete(redraw);
    };
  }, []);
  useEffect(() => {
    if (key === null) return;
    const saved = kept.get(key);
    if (!saved || Date.now() - saved.readAt > KEEP_MS) void load(1);
  }, [key, load]);

  const listing = key === null ? null : (kept.get(key) ?? null);
  const next = listing?.next ?? 1;
  const complete = listing?.complete ?? false;
  const failed = listing?.status === "failed";
  const more = useCallback(() => {
    if (failed || !complete) void load(next);
  }, [failed, complete, next, load]);
  return {
    records: listing?.records ?? [],
    // Before the first request there is nothing to show either.
    loading: key !== null && (listing === null || listing.status === "loading"),
    failed,
    complete,
    refused,
    more,
  };
}

/** Tests start without another test's listings. */
export function forgetCategoryMods() {
  kept.clear();
}
