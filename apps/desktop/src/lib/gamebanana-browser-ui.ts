import type {
  GameBananaDownloadVariant,
  GameBananaMod,
  GameBananaPage,
  GameBananaSection,
  GameBananaSort,
  GameBananaTotal,
} from "./bridge";
import type { GameId } from "./game";
import { compactCount } from "./hud-ui";
import { formatModBytes } from "./mods-ui";

export const GAMEBANANA_SORTS: { id: GameBananaSort; label: string }[] = [
  { id: "downloads", label: "Downloads" },
  { id: "likes", label: "Likes" },
  { id: "views", label: "Views" },
  { id: "new", label: "New" },
  { id: "updated", label: "Updated" },
];

export const DEADLOCK_GAMEBANANA_SORTS: { id: GameBananaSort; label: string }[] = [
  { id: "new", label: "New" },
  { id: "updated", label: "Updated" },
  { id: "downloads", label: "Popular" },
  { id: "likes", label: "Likes" },
  { id: "views", label: "Views" },
];

export const GAMEBANANA_DEFAULT_SORT: GameBananaSort = "downloads";
export const GAMEBANANA_SEARCH_DEBOUNCE_MS = 400;
export const GAMEBANANA_QUERY_MAX_SCALARS = 128;
export const GAMEBANANA_PAGE_CACHE_MAX_ENTRIES = 32;
export const GAMEBANANA_PAGE_CACHE_MAX_FRESH_MS = 10 * 60_000;
export const GAMEBANANA_PAGE_CACHE_STALE_GRACE_MS = 5 * 60_000;

export type GameBananaRequest = {
  section: GameBananaSection;
  query: string;
  sort: GameBananaSort;
  category: number | null;
  page: number;
  includeMature: boolean;
};

export function normalizeGameBananaQuery(query: string): string {
  return query.trim().replace(/\s+/g, " ");
}

export function gameBananaQueryError(query: string): string | null {
  const normalized = normalizeGameBananaQuery(query);
  if (normalized.includes(",")) return "Search terms cannot contain commas.";
  if (Array.from(normalized).length > GAMEBANANA_QUERY_MAX_SCALARS) {
    return `Search terms can be at most ${GAMEBANANA_QUERY_MAX_SCALARS} characters.`;
  }
  return null;
}

export function gameBananaRequestKey(request: GameBananaRequest): string {
  return [
    request.section,
    normalizeGameBananaQuery(request.query).toLowerCase(),
    request.sort,
    request.category ?? "all",
    Math.max(1, request.page),
    request.includeMature ? "rated" : "unrated",
  ].join("\u001f");
}

export type GameBananaPager = {
  label: string;
  pageCount: number | null;
  hasPrevious: boolean;
  hasNext: boolean;
};

export function gameBananaPager(
  page: number,
  total: GameBananaTotal,
  perPage: number,
  complete: boolean,
): GameBananaPager {
  const pageCount =
    total.kind === "exact" && total.value > 0 && perPage > 0
      ? Math.ceil(total.value / perPage)
      : null;
  return {
    label: pageCount === null ? `Page ${page}` : `Page ${page} of ${pageCount}`,
    pageCount,
    hasPrevious: page > 1,
    // GameBanana's completion flag is authoritative even when its count is
    // absent, capped, or temporarily disagrees with a filtered page.
    hasNext: !complete,
  };
}

export function gameBananaTotalLabel(total: GameBananaTotal): string | null {
  switch (total.kind) {
    case "exact":
      return `${total.value.toLocaleString()} ${total.value === 1 ? "result" : "results"}`;
    case "estimated":
      return `About ${total.value.toLocaleString()} ${total.value === 1 ? "result" : "results"}`;
    case "capped":
      return `${total.value.toLocaleString()}+ results`;
    case "unknown":
      return null;
  }
}

export function gameBananaPageScopeNote(page: GameBananaPage): string | null {
  const local = Object.entries(page.filters)
    .filter(([, scope]) => scope === "page")
    .map(([filter]) => filter);
  if (local.length === 0) return null;
  return "Safety filters apply to each GameBanana page, so a page can be empty before the results end.";
}

const DAY_SECONDS = 86_400;

/** "today", "3 days ago", "2 months ago" — terse, sentence case. */
export function relativeDate(unixSeconds: number, now: number = Date.now()): string {
  const elapsed = Math.max(0, Math.floor(now / 1000) - Math.floor(unixSeconds));
  if (elapsed < DAY_SECONDS) return "today";
  const days = Math.floor(elapsed / DAY_SECONDS);
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  if (days < 35) {
    const weeks = Math.floor(days / 7);
    return weeks === 1 ? "a week ago" : `${weeks} weeks ago`;
  }
  if (days < 365) {
    const months = Math.floor(days / 30);
    return months === 1 ? "a month ago" : `${months} months ago`;
  }
  const years = Math.floor(days / 365);
  return years === 1 ? "a year ago" : `${years} years ago`;
}

function validTimestamp(value: number | null): value is number {
  return value !== null && Number.isFinite(value) && value > 0;
}

function counted(value: number | null | undefined, thing: string): string | null {
  return value == null ? null : `${compactCount(value)} ${thing}${value === 1 ? "" : "s"}`;
}

/** The one fact a list is ordered by, or null when GameBanana doesn't tell it. */
export function gameBananaSortFact(
  mod: GameBananaMod,
  sort: GameBananaSort,
  now: number = Date.now(),
): string | null {
  switch (sort) {
    case "downloads":
      return counted(mod.downloads, "download");
    case "likes":
      return counted(mod.likes, "like");
    case "views":
      return counted(mod.views, "view");
    case "new":
      return validTimestamp(mod.addedAt) ? relativeDate(mod.addedAt, now) : null;
    case "updated":
      return validTimestamp(mod.updatedAt) ? relativeDate(mod.updatedAt, now) : null;
  }
}

/** The order's fact with the likes and downloads beside it, for Deadlock's cards. */
export function gameBananaMetaLine(
  mod: GameBananaMod,
  sort: GameBananaSort,
  now: number = Date.now(),
): string {
  const parts: string[] = [];
  const fact = gameBananaSortFact(mod, sort, now);
  const dated = sort === "new" ? "Added " : sort === "updated" ? "Updated " : "";
  if (fact) parts.push(`${dated}${fact}`);
  if (sort !== "likes" && mod.likes != null) parts.push(`▲ ${compactCount(mod.likes)}`);
  if (sort !== "downloads" && mod.downloads != null) {
    parts.push(`${compactCount(mod.downloads)} downloads`);
  }
  return parts.length > 0 ? parts.join(" · ") : "Details unavailable";
}

export type GameBananaPageSnapshot = {
  key: string;
  page: GameBananaPage;
  freshUntil: number;
  staleUntil: number;
  lastUsed: number;
};

export type GameBananaPageCache = Map<string, GameBananaPageSnapshot>;
export type GameBananaCachedPage = {
  freshness: "fresh" | "stale";
  snapshot: GameBananaPageSnapshot;
};

export function pruneGameBananaPageCache(cache: GameBananaPageCache, now: number): void {
  for (const [key, entry] of cache) {
    if (entry.staleUntil <= now) cache.delete(key);
  }
  while (cache.size > GAMEBANANA_PAGE_CACHE_MAX_ENTRIES) {
    const oldest = [...cache.values()].sort((a, b) => a.lastUsed - b.lastUsed)[0];
    if (!oldest) break;
    cache.delete(oldest.key);
  }
}

export function readGameBananaPageCache(
  cache: GameBananaPageCache,
  key: string,
  now: number,
): GameBananaCachedPage | null {
  pruneGameBananaPageCache(cache, now);
  const entry = cache.get(key);
  if (!entry) return null;
  const touched = { ...entry, lastUsed: now };
  cache.delete(key);
  cache.set(key, touched);
  return { freshness: touched.freshUntil > now ? "fresh" : "stale", snapshot: touched };
}

export function writeGameBananaPageCache(
  cache: GameBananaPageCache,
  key: string,
  page: GameBananaPage,
  now: number,
): GameBananaPageSnapshot {
  const freshFor = Math.min(GAMEBANANA_PAGE_CACHE_MAX_FRESH_MS, Math.max(0, page.cache.freshForMs));
  const freshUntil = now + freshFor;
  const snapshot = {
    key,
    page,
    freshUntil,
    staleUntil: freshUntil + GAMEBANANA_PAGE_CACHE_STALE_GRACE_MS,
    lastUsed: now,
  };
  cache.delete(key);
  cache.set(key, snapshot);
  pruneGameBananaPageCache(cache, now);
  return snapshot;
}

const FILE_DATE = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/** Size, upload date and why a file cannot be chosen, for the file chooser. */
export function gameBananaVariantFacts(
  variant: GameBananaDownloadVariant,
  dates: Intl.DateTimeFormat = FILE_DATE,
  game: GameId = "tf2",
): string {
  const facts = [variant.sizeBytes === null ? "Size unknown" : formatModBytes(variant.sizeBytes)];
  // Absolute dates tell an old version from a current one; relative ones blur.
  if (validTimestamp(variant.addedAt)) {
    facts.push(`Added ${dates.format(new Date(variant.addedAt * 1000))}`);
  }
  if (variant.splitPart) facts.push("Part of a split download");
  else if (gameBananaVariantOversized(variant, game))
    facts.push(`Over execs' ${modLimitLabelForGame(game)} mod limit`);
  else if (!variant.supported) facts.push("Not supported for Mods");
  return facts.join(" · ");
}

export const GAMEBANANA_SECTIONS: { id: GameBananaSection; label: string }[] = [
  { id: "mod", label: "Mods" },
  { id: "sound", label: "Sounds" },
];

/** A hit or kill sound upload goes to the Sounds pane rather than installing as a pack. */
export function gameBananaSoundSlot(mod: GameBananaMod): "hit" | "kill" | null {
  if (mod.route === "hitSound") return "hit";
  if (mod.route === "killSound") return "kill";
  return null;
}

/** Mods over this size install only by hand; matches native `MAX_MOD_BYTES` / `DEADLOCK_MAX_MOD_BYTES`. */
export const MOD_MAX_BYTES = 1024 * 1024 * 1024;
export const DEADLOCK_MOD_MAX_BYTES = 4 * 1024 * 1024 * 1024;

export function modMaxBytesForGame(game: GameId = "tf2"): number {
  return game === "deadlock" ? DEADLOCK_MOD_MAX_BYTES : MOD_MAX_BYTES;
}

export function modLimitLabelForGame(game: GameId = "tf2"): string {
  return game === "deadlock" ? "4 GB" : "1 GB";
}

export function gameBananaVariantOversized(
  variant: GameBananaDownloadVariant,
  game: GameId = "tf2",
): boolean {
  return variant.sizeBytes !== null && variant.sizeBytes > modMaxBytesForGame(game);
}

/** Sounds are heard on their card; anything else is looked at by its author's pictures. */
export function gameBananaOpensPictures(mod: GameBananaMod, game: GameId): boolean {
  return game !== "deadlock" && mod.section !== "sound" && !mod.audioPreviewUrl;
}

/** The manual route for a mod too large for execs to install. */
export const OVERSIZED_MOD_ROUTE =
  "To use a larger file, close TF2, extract the mod into tf/custom yourself, then choose Update profile when execs asks.";

export const DEADLOCK_OVERSIZED_MOD_ROUTE =
  "To use a larger file, close Deadlock and place the extracted .vpk in game/citadel/addons yourself.";

export function oversizedModRoute(game: GameId = "tf2"): string {
  return game === "deadlock" ? DEADLOCK_OVERSIZED_MOD_ROUTE : OVERSIZED_MOD_ROUTE;
}

/**
 * The only installable file is chosen up front. Next to split parts, the one
 * whole file is often an optional addon, so nothing is chosen for the player.
 */
export function gameBananaDefaultVariant(variants: GameBananaDownloadVariant[]): number | null {
  if (variants.some((variant) => variant.splitPart)) return null;
  const supported = variants.filter((variant) => variant.supported);
  return supported.length === 1 ? supported[0].id : null;
}
