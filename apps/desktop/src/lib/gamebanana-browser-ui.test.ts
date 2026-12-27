import { describe, expect, it } from "vitest";
import type { GameBananaDownloadVariant, GameBananaMod, GameBananaPage } from "./bridge";
import {
  GAMEBANANA_PAGE_CACHE_MAX_ENTRIES,
  GAMEBANANA_PAGE_CACHE_STALE_GRACE_MS,
  gameBananaDefaultVariant,
  gameBananaMetaLine,
  gameBananaPager,
  gameBananaPageScopeNote,
  gameBananaQueryError,
  gameBananaRequestKey,
  gameBananaSortFact,
  gameBananaTotalLabel,
  gameBananaVariantFacts,
  normalizeGameBananaQuery,
  oversizedModRoute,
  readGameBananaPageCache,
  relativeDate,
  writeGameBananaPageCache,
} from "./gamebanana-browser-ui";

const mod = (over: Partial<GameBananaMod> = {}): GameBananaMod => ({
  id: 1,
  section: "mod",
  name: "A mod",
  author: "Author",
  category: "Skins",
  categoryId: 7951,
  subCategory: null,
  route: "mod",
  likes: null,
  views: null,
  downloads: null,
  addedAt: null,
  updatedAt: null,
  modifiedAt: null,
  thumb: null,
  url: "https://gamebanana.com/mods/1",
  mature: false,
  ...over,
});

const page = (over: Partial<GameBananaPage> = {}): GameBananaPage => ({
  records: [mod()],
  total: { kind: "exact", value: 1 },
  perPage: 20,
  complete: true,
  ordering: "server",
  filters: {
    query: "global",
    category: "global",
    contentRating: "global",
    installability: "global",
  },
  cache: { source: "network", freshForMs: 10 * 60_000 },
  ...over,
});

describe("GameBanana browser UI model", () => {
  it("keys every effective request field and normalizes harmless query whitespace", () => {
    const base = {
      section: "mod" as const,
      query: "  rocket   trail ",
      sort: "new" as const,
      category: null,
      page: 1,
      includeMature: false,
    };
    expect(normalizeGameBananaQuery(base.query)).toBe("rocket trail");
    expect(gameBananaRequestKey(base)).toBe(
      gameBananaRequestKey({ ...base, query: "Rocket Trail" }),
    );
    for (const changed of [
      { ...base, sort: "likes" as const },
      { ...base, category: 7951 },
      { ...base, page: 2 },
      { ...base, includeMature: true },
      { ...base, section: "sound" as const },
    ]) {
      expect(gameBananaRequestKey(changed)).not.toBe(gameBananaRequestKey(base));
    }
  });

  it("rejects ambiguous or oversized name filters before a request", () => {
    expect(gameBananaQueryError("rocket, trail")).toBe("Search terms cannot contain commas.");
    expect(gameBananaQueryError("💥".repeat(128))).toBeNull();
    expect(gameBananaQueryError("💥".repeat(129))).toContain("128");
  });

  it("uses exact totals only for page counts and trusts upstream completion", () => {
    expect(gameBananaPager(3, { kind: "exact", value: 240 }, 20, false)).toEqual({
      label: "Page 3 of 12",
      pageCount: 12,
      hasPrevious: true,
      hasNext: true,
    });
    expect(gameBananaPager(12, { kind: "exact", value: 240 }, 20, false).hasNext).toBe(true);
    expect(gameBananaPager(3, { kind: "capped", value: 1_000 }, 20, false)).toEqual({
      label: "Page 3",
      pageCount: null,
      hasPrevious: true,
      hasNext: true,
    });
    expect(gameBananaPager(3, { kind: "unknown" }, 20, true).hasNext).toBe(false);
  });

  it("labels exact, estimated, capped and unknown totals without false precision", () => {
    expect(gameBananaTotalLabel({ kind: "exact", value: 1 })).toBe("1 result");
    expect(gameBananaTotalLabel({ kind: "exact", value: 232 })).toBe("232 results");
    expect(gameBananaTotalLabel({ kind: "estimated", value: 400 })).toBe("About 400 results");
    expect(gameBananaTotalLabel({ kind: "capped", value: 1_000 })).toBe("1,000+ results");
    expect(gameBananaTotalLabel({ kind: "unknown" })).toBeNull();
  });

  it("discloses page-local safety filtering", () => {
    expect(gameBananaPageScopeNote(page())).toBeNull();
    expect(
      gameBananaPageScopeNote(page({ filters: { ...page().filters, installability: "page" } })),
    ).toContain("each GameBanana page");
  });

  it("uses the date belonging to the selected mode and never invents missing facts", () => {
    const now = Date.UTC(2026, 8, 20);
    const days = (count: number) => now / 1_000 - count * 86_400;
    const fresh = mod({
      likes: 12,
      downloads: null,
      addedAt: days(2),
      updatedAt: days(8),
      modifiedAt: days(1),
    });
    expect(gameBananaSortFact(fresh, "new", now)).toBe("2 days ago");
    expect(gameBananaSortFact(fresh, "updated", now)).toBe("a week ago");
    expect(gameBananaSortFact(mod(), "new", now)).toBeNull();

    const authorUpdated = { ...fresh, addedAt: days(20), updatedAt: days(1) };
    expect(gameBananaSortFact(authorUpdated, "new", now)).toBe("2 weeks ago");
    expect(gameBananaSortFact(mod({ downloads: 0 }), "downloads", now)).toBe("0 downloads");
    expect(gameBananaSortFact(mod({ views: 1_500 }), "views", now)).toBe("1.5k views");
    expect(gameBananaSortFact(mod({ likes: 1 }), "likes", now)).toBe("1 like");
    expect(relativeDate(days(-2), now)).toBe("today");
  });

  it.each(["downloads", "likes", "views"] as const)("has no fact for unknown %s", (sort) => {
    expect(gameBananaSortFact(mod(), sort)).toBeNull();
    const without: Partial<GameBananaMod> = mod();
    delete without[sort];
    expect(gameBananaSortFact(without as GameBananaMod, sort)).toBeNull();
  });

  it("keeps the likes and downloads beside the order's fact on Deadlock's cards", () => {
    const now = 2_000_000_000_000;
    const fresh = mod({ addedAt: now / 1000 - 2 * 86_400, likes: 12, downloads: 1_500 });
    expect(gameBananaMetaLine(fresh, "new", now)).toBe("Added 2 days ago · ▲ 12 · 1.5k downloads");
    expect(gameBananaMetaLine(fresh, "likes", now)).toBe("12 likes · 1.5k downloads");
    expect(gameBananaMetaLine(mod(), "new", now)).toBe("Details unavailable");
  });

  it("expires, briefly retains, and finally drops a cached page", () => {
    const cache = new Map();
    writeGameBananaPageCache(
      cache,
      "a",
      page({ cache: { source: "network", freshForMs: 1_000 } }),
      10_000,
    );
    expect(readGameBananaPageCache(cache, "a", 10_999)?.freshness).toBe("fresh");
    expect(readGameBananaPageCache(cache, "a", 11_000)?.freshness).toBe("stale");
    expect(
      readGameBananaPageCache(cache, "a", 11_000 + GAMEBANANA_PAGE_CACHE_STALE_GRACE_MS),
    ).toBeNull();
  });

  it("evicts least-recent pages at the entry bound", () => {
    const cache = new Map();
    for (let index = 0; index < GAMEBANANA_PAGE_CACHE_MAX_ENTRIES; index += 1) {
      writeGameBananaPageCache(cache, String(index), page(), index);
    }
    // Touch zero, so one becomes the least-recent page.
    expect(readGameBananaPageCache(cache, "0", 10_000)).not.toBeNull();
    writeGameBananaPageCache(cache, "new", page(), 10_001);
    expect(cache).toHaveLength(GAMEBANANA_PAGE_CACHE_MAX_ENTRIES);
    expect(cache.has("0")).toBe(true);
    expect(cache.has("1")).toBe(false);
  });
});

describe("GameBanana file chooser facts", () => {
  const utc = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
  const file = (overrides: Partial<GameBananaDownloadVariant> = {}): GameBananaDownloadVariant => ({
    id: 1,
    fileName: "mod.zip",
    description: "",
    sizeBytes: 5_129_625,
    addedAt: 1_762_905_600,
    supported: true,
    splitPart: false,
    ...overrides,
  });

  it("shows size and the exact upload date so versions can be told apart", () => {
    expect(gameBananaVariantFacts(file(), utc)).toBe("4.9 MB · Added Nov 12, 2025");
    expect(gameBananaVariantFacts(file({ sizeBytes: null, addedAt: null }), utc)).toBe(
      "Size unknown",
    );
  });

  it("names why a file cannot be chosen", () => {
    expect(gameBananaVariantFacts(file({ supported: false, splitPart: true }), utc)).toContain(
      "Part of a split download",
    );
    expect(gameBananaVariantFacts(file({ supported: false }), utc)).toContain(
      "Not supported for Mods",
    );
    const large = file({ supported: false, sizeBytes: 1.4 * 1024 ** 3, addedAt: null });
    expect(gameBananaVariantFacts(large, utc)).toBe("1.4 GB · Over execs' 1 GB mod limit");
    expect(
      gameBananaVariantFacts(
        file({ sizeBytes: 710.8 * 1024 * 1024, addedAt: null }),
        utc,
        "deadlock",
      ),
    ).toBe("710.8 MB");
    const deadlockLarge = file({ supported: false, sizeBytes: 4.5 * 1024 ** 3, addedAt: null });
    expect(gameBananaVariantFacts(deadlockLarge, utc, "deadlock")).toBe(
      "4.5 GB · Over execs' 4 GB mod limit",
    );
  });

  it("preselects only a lone installable file with no split parts beside it", () => {
    expect(gameBananaDefaultVariant([file()])).toBe(1);
    expect(gameBananaDefaultVariant([file(), file({ id: 2, supported: false })])).toBe(1);
    expect(gameBananaDefaultVariant([file(), file({ id: 2 })])).toBeNull();
    expect(
      gameBananaDefaultVariant([file(), file({ id: 2, supported: false, splitPart: true })]),
    ).toBeNull();
    expect(gameBananaDefaultVariant([])).toBeNull();
  });

  it("uses game-specific manual install instructions for oversized mods", () => {
    const tf2 = oversizedModRoute("tf2");
    expect(tf2).toContain("TF2");
    expect(tf2).toContain("tf/custom");
    const deadlock = oversizedModRoute("deadlock");
    expect(deadlock).toContain("Deadlock");
    expect(deadlock).toContain("game/citadel/addons");
    expect(deadlock).not.toContain("TF2");
    expect(deadlock).not.toContain("tf/custom");
  });
});
