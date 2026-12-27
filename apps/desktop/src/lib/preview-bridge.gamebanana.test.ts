import { afterEach, describe, expect, it, vi } from "vitest";
import { createPreviewApi } from "./preview-bridge";

describe("HUD backups in the preview", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the HUD you leave unless it is an unchanged download", async () => {
    vi.useFakeTimers();
    const api = createPreviewApi("home");
    const install = async (id: string) => {
      const installed = api.installHud(id);
      await vi.runAllTimersAsync();
      return installed;
    };
    const names = async () => (await api.getHudBackups()).backups.map((backup) => backup.name);
    await install("7hud");
    expect(await names()).toEqual(["m0rehud", "rayshud"]);
    await api.returnToStockHud();
    expect(await names()).toEqual(["m0rehud", "rayshud"]);
    const { id } = await install("7hud");
    await api.applyHudOptions({ size: "2" }, id, "7hud");
    await api.returnToStockHud();
    expect(await names()).toContain("7hud");
  });
});

describe("GameBanana preview bridge", () => {
  it("uses production-sized pages and truthful all-category metadata", async () => {
    const api = createPreviewApi("settings-mods");
    const first = await api.searchGameBananaMods("", "new", null, 1, false);
    const second = await api.searchGameBananaMods("", "new", null, 2, false);
    expect(first.records).toHaveLength(20);
    expect(first.total).toEqual({ kind: "estimated", value: 25 });
    expect(first.complete).toBe(false);
    expect(first.filters.installability).toBe("page");
    expect(second.records).toHaveLength(5);
    expect(second.complete).toBe(true);
  });

  it("applies name, category and content filters globally before pagination", async () => {
    const api = createPreviewApi("settings-mods");
    const found = await api.searchGameBananaMods("rocket", "downloads", 1090, 1, false, true);
    expect(found.records.map((record) => record.name)).toEqual(["Clean Rocket Trails"]);
    expect(found.total).toEqual({ kind: "exact", value: 1 });
    expect(found.filters).toEqual({
      query: "global",
      category: "global",
      contentRating: "global",
      installability: "global",
    });
    expect(found.cache.freshForMs).toBe(600_000);
  });

  it("keeps absent source values absent while simulating server ordering", async () => {
    const api = createPreviewApi("settings-mods");
    const first = await api.searchGameBananaMods("", "downloads", null, 1, true);
    const second = await api.searchGameBananaMods("", "downloads", null, 2, true);
    const records = [...first.records, ...second.records];
    expect(records.some((record) => record.downloads === null)).toBe(true);
    const known = records.flatMap((record) =>
      record.downloads === null ? [] : [record.downloads],
    );
    expect(known).toEqual([...known].sort((a, b) => b - a));
  });

  it("serves Deadlock HUD subcategories and matches both root HUD and subcategory ids", async () => {
    const api = createPreviewApi("deadlock-hud-mods");
    const subcats = await api.gameBananaModCategories(false, "mod", "deadlock", 31713);
    expect(subcats.map((c) => c.name)).toEqual([
      "Character HUD",
      "Cursors",
      "Gameplay",
      "Items HUD",
    ]);

    const allHud = await api.searchGameBananaMods(
      "",
      "new",
      31713,
      1,
      false,
      false,
      "mod",
      "deadlock",
    );
    expect(allHud.records.length).toBeGreaterThanOrEqual(4);
    expect(allHud.records.every((r) => r.categoryId === 31713)).toBe(true);

    const charHud = await api.searchGameBananaMods(
      "",
      "new",
      44745,
      1,
      false,
      false,
      "mod",
      "deadlock",
    );
    expect(charHud.records.map((r) => r.name)).toEqual(["Minimal Hero Portraits"]);
  });
});
