import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Api } from "../lib/api";
import type {
  GameBananaCategory,
  GameBananaPage,
  GameBananaSection,
  GameBananaSort,
} from "../lib/bridge";
import type { GameId } from "../lib/game";
import {
  GAMEBANANA_SEARCH_DEBOUNCE_MS,
  type GameBananaPageCache,
  type GameBananaPageSnapshot,
  type GameBananaRequest,
  gameBananaQueryError,
  gameBananaRequestKey,
  normalizeGameBananaQuery,
  readGameBananaPageCache,
  writeGameBananaPageCache,
} from "../lib/gamebanana-browser-ui";
import { readMaturePreference, writeMaturePreference } from "../lib/mods-ui";
import { useGameBananaSort } from "./useGameBananaSort";

const DEADLOCK_SORT: GameBananaSort = "new";

type RequestIdentity = GameBananaRequest & { key: string };

type PageResource =
  | { status: "idle" }
  | { status: "loading"; request: RequestIdentity; fallback: GameBananaPageSnapshot | null }
  | { status: "ready"; request: RequestIdentity; snapshot: GameBananaPageSnapshot }
  | {
      status: "stale";
      request: RequestIdentity;
      snapshot: GameBananaPageSnapshot;
      message: string;
    }
  | { status: "error"; request: RequestIdentity; message: string };

export type GameBananaCategoriesResource =
  | { status: "idle"; records: GameBananaCategory[] }
  | { status: "loading"; records: GameBananaCategory[] }
  | { status: "ready"; records: GameBananaCategory[] }
  | { status: "error"; records: GameBananaCategory[]; message: string };

export type GameBananaBrowserModel = {
  /** GameBanana's Mods or Sounds section; each has its own categories. */
  section: GameBananaSection;
  setSection: (section: GameBananaSection) => void;
  query: string;
  setQuery: (query: string) => void;
  submitSearch: () => void;
  sort: GameBananaSort;
  setSort: (sort: GameBananaSort) => void;
  category: number | null;
  setCategory: (category: number | null) => void;
  includeMature: boolean;
  setIncludeMature: (include: boolean) => void;
  pageNumber: number;
  goToPage: (page: number) => void;
  reset: () => void;
  page: GameBananaPage | null;
  loading: boolean;
  stale: boolean;
  error: string | null;
  refresh: () => void;
  retry: () => void;
  categories: GameBananaCategoriesResource;
  retryCategories: () => void;
};

const defaultClock = () => Date.now();

function identity(request: GameBananaRequest, game: GameId): RequestIdentity {
  const normalized = { ...request, query: normalizeGameBananaQuery(request.query) };
  return { ...normalized, key: `${game}:${gameBananaRequestKey(normalized)}` };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Check your connection and try again.";
}

export function useGameBananaBrowser({
  api,
  active,
  game = "tf2",
  initialSection = "mod",
  lockedSection,
  rootCategory,
  now = defaultClock,
}: {
  api: Api;
  active: boolean;
  game?: GameId;
  initialSection?: GameBananaSection;
  lockedSection?: GameBananaSection;
  /** Optional parent category id that scopes "All" results and loads its subcategories. */
  rootCategory?: number;
  /** Injectable monotonic-enough wall clock for deterministic cache tests. */
  now?: () => number;
}): GameBananaBrowserModel {
  const [section, setSectionValue] = useState<GameBananaSection>(lockedSection ?? initialSection);
  const [query, setQueryValue] = useState("");
  const [term, setTerm] = useState("");
  const [kept, keepSort] = useGameBananaSort();
  const [own, setOwnSort] = useState(DEADLOCK_SORT);
  const sort = game === "tf2" ? kept : own;
  const [category, setCategoryValue] = useState<number | null>(null);
  const [includeMature, setIncludeMatureValue] = useState(readMaturePreference);
  const [pageNumber, setPageNumber] = useState(1);
  // Another list can change the order too; page 3 of that is somewhere else.
  const [pagedSort, setPagedSort] = useState(sort);
  if (pagedSort !== sort) {
    setPagedSort(sort);
    setPageNumber(1);
  }
  const [resource, setResource] = useState<PageResource>({ status: "idle" });
  const [categories, setCategoriesValue] = useState<GameBananaCategoriesResource>({
    status: "idle",
    records: [],
  });

  const cache = useRef<GameBananaPageCache>(new Map());
  const requestSequence = useRef(0);
  const categorySequence = useRef(0);
  const categoryPending = useRef<number | null>(null);
  // Each section and game keeps its own categories, so switching back costs nothing.
  const categoriesBySection = useRef(new Map<string, GameBananaCategoriesResource>());
  const sectionRef = useRef(section);
  sectionRef.current = section;
  const lockedSectionRef = useRef(lockedSection);
  lockedSectionRef.current = lockedSection;
  const rootCategoryRef = useRef(rootCategory);
  const gameRef = useRef(game);
  gameRef.current = game;
  const mounted = useRef(true);
  const categoriesRef = useRef(categories);
  const nowRef = useRef(now);
  nowRef.current = now;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      requestSequence.current += 1;
      categorySequence.current += 1;
      categoryPending.current = null;
    };
  }, []);

  const effectiveCategory = category ?? rootCategory ?? null;

  const request = useMemo(
    () =>
      identity(
        {
          section,
          query: term,
          sort,
          category: effectiveCategory,
          page: pageNumber,
          includeMature,
        },
        game,
      ),
    [section, term, sort, effectiveCategory, pageNumber, includeMature, game],
  );
  const desiredRequest = useMemo(
    () =>
      identity(
        { section, query, sort, category: effectiveCategory, page: pageNumber, includeMature },
        game,
      ),
    [section, query, sort, effectiveCategory, pageNumber, includeMature, game],
  );

  const loadRequest = useCallback(
    async (next: RequestIdentity, refreshNative: boolean) => {
      const validation = gameBananaQueryError(next.query);
      const token = ++requestSequence.current;
      if (validation) {
        setResource({ status: "error", request: next, message: validation });
        return;
      }

      const cached = readGameBananaPageCache(cache.current, next.key, nowRef.current());
      if (!refreshNative && cached?.freshness === "fresh") {
        setResource({ status: "ready", request: next, snapshot: cached.snapshot });
        return;
      }

      const fallback = cached?.snapshot ?? null;
      setResource({ status: "loading", request: next, fallback });
      try {
        const result =
          game === "tf2"
            ? await api.searchGameBananaMods(
                next.query,
                next.sort,
                next.category,
                next.page,
                next.includeMature,
                refreshNative,
                next.section,
              )
            : await api.searchGameBananaMods(
                next.query,
                next.sort,
                next.category,
                next.page,
                next.includeMature,
                refreshNative,
                next.section,
                game,
              );
        if (!mounted.current || token !== requestSequence.current) return;
        const snapshot = writeGameBananaPageCache(
          cache.current,
          next.key,
          result,
          nowRef.current(),
        );
        setResource({ status: "ready", request: next, snapshot });
      } catch (error) {
        if (!mounted.current || token !== requestSequence.current) return;
        const message = errorMessage(error);
        if (fallback) {
          setResource({
            status: "stale",
            request: next,
            snapshot: fallback,
            message: `Could not refresh GameBanana. Showing saved results. ${message}`,
          });
        } else {
          setResource({ status: "error", request: next, message });
        }
      }
    },
    [api, game],
  );

  useEffect(() => {
    if (active) void loadRequest(request, false);
  }, [active, request, loadRequest]);

  useEffect(() => {
    const normalized = normalizeGameBananaQuery(query);
    if (normalized === term) return;
    const timer = window.setTimeout(() => {
      setTerm(normalized);
      setPageNumber(1);
    }, GAMEBANANA_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query, term]);

  const publishCategories = useCallback(
    (
      ownerGame: GameId,
      ownerSection: GameBananaSection,
      ownerRootCategory: number | undefined,
      next: GameBananaCategoriesResource,
    ) => {
      categoriesBySection.current.set(
        `${ownerGame}:${ownerSection}:${ownerRootCategory ?? "root"}`,
        next,
      );
      if (
        ownerGame !== gameRef.current ||
        ownerSection !== sectionRef.current ||
        ownerRootCategory !== rootCategoryRef.current
      ) {
        return;
      }
      categoriesRef.current = next;
      setCategoriesValue(next);
    },
    [],
  );

  const loadCategories = useCallback(
    async (refresh: boolean) => {
      const ownerGame = gameRef.current;
      const ownerSection = sectionRef.current;
      const ownerRootCategory = rootCategoryRef.current;
      const token = ++categorySequence.current;
      categoryPending.current = token;
      publishCategories(ownerGame, ownerSection, ownerRootCategory, {
        status: "loading",
        records: categoriesRef.current.records,
      });
      try {
        const records =
          ownerRootCategory !== undefined
            ? await api.gameBananaModCategories(refresh, ownerSection, ownerGame, ownerRootCategory)
            : ownerGame === "tf2"
              ? await api.gameBananaModCategories(refresh, ownerSection)
              : await api.gameBananaModCategories(refresh, ownerSection, ownerGame);
        if (!mounted.current || token !== categorySequence.current) return;
        publishCategories(ownerGame, ownerSection, ownerRootCategory, { status: "ready", records });
      } catch (error) {
        if (!mounted.current || token !== categorySequence.current) return;
        publishCategories(ownerGame, ownerSection, ownerRootCategory, {
          status: "error",
          records: categoriesRef.current.records,
          message: errorMessage(error),
        });
      } finally {
        if (categoryPending.current === token) categoryPending.current = null;
      }
    },
    [api, publishCategories],
  );

  useEffect(() => {
    if (!lockedSection || lockedSection === sectionRef.current) return;
    sectionRef.current = lockedSection;
    const known = categoriesBySection.current.get(
      `${gameRef.current}:${lockedSection}:${rootCategoryRef.current ?? "root"}`,
    ) ?? {
      status: "idle",
      records: [],
    };
    categoriesRef.current = known;
    setCategoriesValue(known);
    categorySequence.current += 1;
    categoryPending.current = null;
    setSectionValue(lockedSection);
    setCategoryValue(null);
    setPageNumber(1);
  }, [lockedSection]);

  useEffect(() => {
    if (rootCategory === rootCategoryRef.current) return;
    rootCategoryRef.current = rootCategory;
    const known = categoriesBySection.current.get(
      `${gameRef.current}:${sectionRef.current}:${rootCategory ?? "root"}`,
    ) ?? {
      status: "idle",
      records: [],
    };
    categoriesRef.current = known;
    setCategoriesValue(known);
    categorySequence.current += 1;
    categoryPending.current = null;
    setCategoryValue(null);
    setPageNumber(1);
  }, [rootCategory]);

  // Intentionally depends on activation, game, section and rootCategory, not
  // category status: a failure stays visible until Retry, while a hide/reopen
  // starts one new attempt. Successful completion after hiding remains
  // publishable because hiding is not unmounting.
  useEffect(() => {
    void section;
    void game;
    void rootCategory;
    if (
      active &&
      (categoriesRef.current.status === "idle" ||
        categoriesRef.current.status === "error" ||
        (categoriesRef.current.status === "loading" && categoryPending.current === null))
    ) {
      void loadCategories(categoriesRef.current.status === "error");
    }
  }, [active, game, section, rootCategory, loadCategories]);

  const setSection = useCallback((next: GameBananaSection) => {
    if (lockedSectionRef.current) return;
    if (next === sectionRef.current) return;
    // Show what this section already has; the effect above loads the rest.
    sectionRef.current = next;
    const known = categoriesBySection.current.get(
      `${gameRef.current}:${next}:${rootCategoryRef.current ?? "root"}`,
    ) ?? {
      status: "idle",
      records: [],
    };
    categoriesRef.current = known;
    setCategoriesValue(known);
    categorySequence.current += 1;
    categoryPending.current = null;
    setSectionValue(next);
    setCategoryValue(null);
    setPageNumber(1);
  }, []);
  // The page returns to 1 together with the debounced term.
  const setQuery = useCallback((next: string) => setQueryValue(next), []);
  const setSort = game === "tf2" ? keepSort : setOwnSort;
  const setCategory = useCallback((next: number | null) => {
    setCategoryValue(next);
    setPageNumber(1);
  }, []);
  const setIncludeMature = useCallback((next: boolean) => {
    setIncludeMatureValue(next);
    setPageNumber(1);
    writeMaturePreference(next);
  }, []);
  const goToPage = useCallback((next: number) => setPageNumber(Math.max(1, next)), []);

  const submitSearch = useCallback(() => {
    const normalized = normalizeGameBananaQuery(query);
    if (normalized !== term || pageNumber !== 1) {
      setTerm(normalized);
      setPageNumber(1);
      return;
    }
    void loadRequest(request, true);
  }, [query, term, pageNumber, loadRequest, request]);

  const refresh = useCallback(() => void loadRequest(request, true), [loadRequest, request]);
  const retry = refresh;
  const retryCategories = useCallback(() => void loadCategories(true), [loadCategories]);
  const reset = useCallback(() => {
    setQueryValue("");
    setTerm("");
    setOwnSort(DEADLOCK_SORT);
    setCategoryValue(null);
    setPageNumber(1);
  }, []);

  const requestSettled = desiredRequest.key === request.key;
  const resourceMatches = resource.status !== "idle" && resource.request.key === request.key;
  let visiblePage: GameBananaPage | null = null;
  let loading = !requestSettled;
  let stale = false;
  let error: string | null = gameBananaQueryError(desiredRequest.query);

  if (requestSettled && resourceMatches) {
    if (resource.status === "loading") {
      loading = true;
      visiblePage = resource.fallback?.page ?? null;
      stale = resource.fallback !== null;
    } else if (resource.status === "ready") {
      visiblePage = resource.snapshot.page;
    } else if (resource.status === "stale") {
      visiblePage = resource.snapshot.page;
      stale = true;
      error = resource.message;
    } else if (resource.status === "error") {
      error = resource.message;
    }
  }

  return {
    section,
    setSection,
    query,
    setQuery,
    submitSearch,
    sort,
    setSort,
    category,
    setCategory,
    includeMature,
    setIncludeMature,
    pageNumber,
    goToPage,
    reset,
    page: visiblePage,
    loading,
    stale,
    error,
    refresh,
    retry,
    categories,
    retryCategories,
  };
}
