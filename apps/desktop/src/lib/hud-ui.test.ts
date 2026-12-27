import { describe, expect, it } from "vitest";
import type { HudStat } from "./bridge";
import {
  canInstallHud,
  compactCount,
  filterHudCatalog,
  formatHudRgba,
  type HudSort,
  hudAuthorCopy,
  hudCatalogMatch,
  hudCopyName,
  hudDisplayName,
  hudIdFromName,
  hudOptionsDirty,
  hudOverlayCrosshairState,
  hudPictures,
  hudRankCopy,
  hudShownName,
  hudStatCopy,
  isHudCheckboxOn,
  normalizeHudSearch,
  PREVIEW_HUD_CATALOG,
  PREVIEW_HUD_SCHEMA,
  parseHudRgba,
  previewInstalledState,
  seedHudOptions,
  sortHudCatalog,
  stepHudScreenshot,
} from "./hud-ui";

describe("hud catalog helpers", () => {
  it("seeds the repaired KBN blink color from a legacy shared key only until explicitly saved", () => {
    const schema = {
      author: "fixture",
      sections: [
        {
          name: "Colors",
          controls: [
            {
              name: "kbn_low_ammo_blink_2",
              label: "Blink 2",
              controlType: "color",
              choices: [],
              value: "255 100 100 255",
            },
          ],
        },
      ],
    };
    const record = {
      id: "kbnhud",
      hash: null,
      source: "hudDb" as const,
      options: { kbn_low_ammo_blink_1: "1 2 3 255" },
    };
    expect(seedHudOptions(schema, record).kbn_low_ammo_blink_2).toBe("1 2 3 255");
    expect(
      seedHudOptions(schema, {
        ...record,
        options: { ...record.options, kbn_low_ammo_blink_2: "4 5 6 255" },
      }).kbn_low_ammo_blink_2,
    ).toBe("4 5 6 255");
    expect(seedHudOptions(schema, { ...record, options: {} })).toEqual({});
  });
  it("seeds rayshud's team select toggle from the toggle it used to share a name with", () => {
    const toggle = (name: string, label: string) => ({
      name,
      label,
      controlType: "checkbox",
      choices: [],
      value: "false",
    });
    const schema = {
      author: "fixture",
      sections: [
        {
          name: "Options",
          controls: [
            toggle("rh_toggle_center_class", "Centered Class Select"),
            toggle("rh_toggle_center_team", "Centered Team Select"),
          ],
        },
      ],
    };
    const record = {
      id: "rayshud",
      hash: null,
      source: "hudDb" as const,
      options: { rh_toggle_center_class: "true" },
    };
    expect(seedHudOptions(schema, record)).toEqual({
      rh_toggle_center_class: "true",
      rh_toggle_center_team: "true",
    });
    expect(
      seedHudOptions(schema, {
        ...record,
        options: { ...record.options, rh_toggle_center_team: "false" },
      }).rh_toggle_center_team,
    ).toBe("false");
    expect(seedHudOptions(schema, { ...record, options: {} })).toEqual({});
    // Another HUD's control of the same name has nothing to do with it.
    expect(seedHudOptions(schema, { ...record, id: "budhud" })).toEqual(record.options);
  });
  it("filters by name and author", () => {
    expect(filterHudCatalog(PREVIEW_HUD_CATALOG, "toon")).toEqual([PREVIEW_HUD_CATALOG[1]]);
    expect(filterHudCatalog(PREVIEW_HUD_CATALOG, "Toon HUD")).toEqual([PREVIEW_HUD_CATALOG[1]]);
    expect(filterHudCatalog(PREVIEW_HUD_CATALOG, "rays")).toEqual([PREVIEW_HUD_CATALOG[0]]);
    expect(filterHudCatalog(PREVIEW_HUD_CATALOG, "")).toHaveLength(2);
  });

  it("marks an update when the installed hash is behind hud-db", () => {
    expect(previewInstalledState().updateAvailable).toBe(true);
  });

  it("disables install for non-GitHub catalog rows", () => {
    expect(canInstallHud(PREVIEW_HUD_CATALOG[0])).toBe(true);
    expect(canInstallHud(PREVIEW_HUD_CATALOG[1])).toBe(false);
  });

  it("seeds only the options the player chose and marks dirty edits", () => {
    const seeded = seedHudOptions(PREVIEW_HUD_SCHEMA, previewInstalledState().installed);
    expect(seeded).toEqual({ HealthBuff: "0 153 255 255", minmode: "false" });
    expect(hudOptionsDirty(seeded, seeded)).toBe(false);
    expect(hudOptionsDirty({ ...seeded, minmode: "true" }, seeded)).toBe(true);
  });

  it("round-trips HUD color strings", () => {
    expect(parseHudRgba("0 153 255 255")).toEqual({ r: 0, g: 153, b: 255, a: 255 });
    expect(formatHudRgba(0, 153, 255, 128)).toBe("0 153 255 128");
  });

  it("distinguishes a HUD overlay's saved enable state from an uncertain source", () => {
    const schema = {
      author: "fixture",
      sections: [
        {
          name: "Crosshair",
          controls: [
            {
              name: "rh_toggle_xhair_enable",
              label: "Toggle",
              controlType: "checkbox",
              value: "false",
              choices: [],
            },
            {
              name: "rh_val_xhair_style",
              label: "Style",
              controlType: "crosshair",
              value: "<",
              choices: [],
            },
          ],
        },
      ],
    };
    expect(hudOverlayCrosshairState("rayshud", schema, {})).toBe("disabled");
    expect(hudOverlayCrosshairState("rayshud", schema, { rh_toggle_xhair_enable: "true" })).toBe(
      "enabled",
    );
    expect(hudOverlayCrosshairState("hypnotizehud", schema, {})).toBe("possible");
    const unsupported = {
      ...schema,
      sections: [
        {
          ...schema.sections[0],
          controls: [
            { ...schema.sections[0].controls[0], unavailableReason: "unsupported" },
            schema.sections[0].controls[1],
          ],
        },
      ],
    };
    expect(
      hudOverlayCrosshairState("rayshud", unsupported, { rh_toggle_xhair_enable: "true" }),
    ).toBe("possible");
    expect(hudOverlayCrosshairState("rayshud", null, {})).toBe("none");
  });
});

describe("hud pictures", () => {
  it("steps through with wrap-around", () => {
    expect(stepHudScreenshot(0, 1, 3)).toBe(1);
    expect(stepHudScreenshot(2, 1, 3)).toBe(0);
    expect(stepHudScreenshot(0, -1, 3)).toBe(2);
    expect(stepHudScreenshot(0, 1, 0)).toBe(0);
  });

  it("puts hud-db's own first and leaves out what the album repeats", () => {
    const image = (url: string) => ({ url, thumb: null, width: 1, height: 1 });
    expect(
      hudPictures({ screenshots: ["a", "b"], banner: "banner" }, [image("b"), image("c")]),
    ).toEqual([{ url: "a" }, { url: "b" }, { url: "c" }]);
    expect(hudPictures({ screenshots: [], banner: "banner" }, null)).toEqual([{ url: "banner" }]);
  });
});

describe("the name a HUD or a kept copy is shown under", () => {
  const catalog = [
    { id: "7HUD", name: "7HUD" },
    { id: "512561891", name: "512561891" },
  ];
  it("come from the catalog whatever the case of the folder, or are the folder's", () => {
    expect(hudShownName(catalog, "7hud")).toBe("7HUD");
    expect(hudShownName(catalog, "512561891")).toBe("Untitled HUD");
    expect(hudShownName(catalog, "my-hud")).toBe("my-hud");
  });
  it("say whether a copy was edited", () => {
    expect(hudCopyName({ id: "live/c/7hud", name: "7hud" }, catalog)).toBe("Your edited 7HUD");
    expect(hudCopyName({ id: "library/p/7hud", name: "7hud" }, catalog)).toBe("Copy of 7HUD");
  });
});

describe("hud option and search edges", () => {
  it("reads every truthy spelling hud-db schemas use", () => {
    for (const on of ["1", "true", "yes", "on", " TRUE ", "Yes"]) {
      expect(isHudCheckboxOn(on), on).toBe(true);
    }
    for (const off of ["0", "false", "no", "off", "", "   ", "2", "enabled"]) {
      expect(isHudCheckboxOn(off), off).toBe(false);
    }
  });

  it("folds case and punctuation so styled HUD names still match", () => {
    expect(normalizeHudSearch("m0re HUD")).toBe("m0rehud");
    expect(normalizeHudSearch("  Rays' HUD!  ")).toBe("rayshud");
    expect(normalizeHudSearch("budhud-remastered")).toBe("budhudremastered");
    expect(normalizeHudSearch("-_-")).toBe("");
  });
});

describe("hud sorting", () => {
  const entries = PREVIEW_HUD_CATALOG.concat([
    { ...PREVIEW_HUD_CATALOG[0], id: "budhud", name: "budhud", author: "whayay" },
  ]);
  const stats = {
    rayshud: { updated: "2026-01-11", downloads: 398380, views: 1168295 },
    budhud: { updated: "2026-08-28", downloads: 900000, views: 500 },
  };

  it("ranks only HUDs with the selected metric; A to Z includes unknowns", () => {
    const names = (sort: HudSort) => sortHudCatalog(entries, stats, sort).map((e) => e.id);
    expect(names("name")).toEqual(["budhud", "rayshud", "toonhud"]);
    expect(names("updated")).toEqual(["budhud", "rayshud"]);
    expect(names("downloads")).toEqual(["budhud", "rayshud"]);
    expect(names("views")).toEqual(["rayshud", "budhud"]);
  });

  it("keeps each selected ranking without an alphabetical unknown tail", () => {
    const known = Array.from({ length: 20 }, (_, index) => ({
      ...PREVIEW_HUD_CATALOG[0],
      id: `hud-${index}`,
      name: `HUD ${index}`,
    }));
    const unknown = Array.from({ length: 4 }, (_, index) => ({
      ...PREVIEW_HUD_CATALOG[0],
      id: `unknown-${index}`,
      name: `A ${index}`,
    }));
    const catalog = [...known, ...unknown];
    const metrics = Object.fromEntries(
      known.map((entry, index) => [
        entry.id,
        {
          downloads: index * 11,
          views: (index * 7) % 20,
          updated: `2026-09-${String(index + 1).padStart(2, "0")}`,
        },
      ]),
    );
    const descendingIds = Array.from({ length: 20 }, (_, index) => `hud-${19 - index}`);
    const expected: Record<HudSort, string[]> = {
      name: [...unknown, ...known].map((entry) => entry.id),
      downloads: descendingIds,
      updated: descendingIds,
      views: [17, 14, 11, 8, 5, 2, 19, 16, 13, 10, 7, 4, 1, 18, 15, 12, 9, 6, 3, 0].map(
        (index) => `hud-${index}`,
      ),
    };
    for (const sort of ["name", "downloads", "views", "updated"] as const) {
      const ranked = sortHudCatalog(catalog, metrics, sort);
      expect(
        ranked.map((entry) => entry.id),
        sort,
      ).toEqual(expected[sort]);
    }
    expect(catalog).toEqual([...known, ...unknown]);
  });

  it("combines search with metric coverage and keeps all matches discoverable in A to Z", () => {
    const matched = filterHudCatalog(entries, "hud");
    const ranked = sortHudCatalog(matched, stats, "downloads");
    expect(matched).toHaveLength(3);
    expect(ranked).toHaveLength(2);
    expect(matched.length - ranked.length).toBe(1);
    const unknownMatch = filterHudCatalog(entries, "toon");
    expect(sortHudCatalog(unknownMatch, stats, "downloads")).toEqual([]);
    expect(sortHudCatalog(unknownMatch, stats, "name").map((entry) => entry.id)).toEqual([
      "toonhud",
    ]);
    expect(sortHudCatalog(filterHudCatalog(entries, "missing"), stats, "views")).toEqual([]);
  });

  it("keeps real zero counts and rejects missing or invalid values per metric", () => {
    const values: HudStat[] = [
      { downloads: 0, views: 0, updated: "2024-02-29" },
      {},
      { downloads: -1, views: Number.NaN, updated: "2026-02-29" },
      { downloads: Number.POSITIVE_INFINITY, views: 1.5, updated: "2026-13-01" },
      { downloads: Number.MAX_SAFE_INTEGER + 1, views: -4, updated: "yesterday" },
      { views: 10, updated: "2026-9-01" },
      { downloads: null, views: null, updated: null },
    ];
    const catalog = values.map((_, index) => ({ ...PREVIEW_HUD_CATALOG[0], id: `hud-${index}` }));
    const metrics = Object.fromEntries(catalog.map((entry, index) => [entry.id, values[index]]));
    expect(sortHudCatalog(catalog, metrics, "downloads").map((entry) => entry.id)).toEqual([
      "hud-0",
    ]);
    expect(sortHudCatalog(catalog, metrics, "views").map((entry) => entry.id)).toEqual([
      "hud-5",
      "hud-0",
    ]);
    expect(sortHudCatalog(catalog, metrics, "updated").map((entry) => entry.id)).toEqual(["hud-0"]);
    expect(hudStatCopy(values[0])).toBe("0 downloads · 0 views · updated Feb 2024");
    expect(hudStatCopy(values[2])).toBeNull();
    expect(hudStatCopy(values[3])).toBeNull();
  });

  it("uses names only to break genuine metric ties", () => {
    const tied = { budhud: { downloads: 10 }, rayshud: { downloads: 10 } };
    expect(sortHudCatalog(entries, tied, "downloads").map((entry) => entry.id)).toEqual([
      "budhud",
      "rayshud",
    ]);
  });

  it("names the number a HUD is ranked by, and nothing where there is none", () => {
    expect(hudRankCopy(stats.rayshud, "downloads")).toBe("398k downloads");
    expect(hudRankCopy(stats.rayshud, "views")).toBe("1.2M views");
    expect(hudRankCopy(stats.rayshud, "updated")).toBe("Jan 2026");
    expect(hudRankCopy(stats.rayshud, "name")).toBeNull();
    expect(hudRankCopy({ downloads: null }, "downloads")).toBeNull();
    expect(hudRankCopy(undefined, "views")).toBeNull();
  });

  it("describes what is known in one line", () => {
    expect(hudStatCopy(stats.rayshud)).toBe("398k downloads · 1.2M views · updated Jan 2026");
    expect(hudStatCopy({ updated: "2024-03-02" })).toBe("updated Mar 2024");
    expect(hudStatCopy(undefined)).toBeNull();
    expect(hudStatCopy({})).toBeNull();
    expect(compactCount(999)).toBe("999");
    expect(compactCount(12_345)).toBe("12k");
    expect(compactCount(12_345_678)).toBe("12M");
  });

  it("does not present an uncredited HUD creator as a person named Unknown", () => {
    expect(hudAuthorCopy({ author: "Unknown" })).toBe("Creator uncredited");
    expect(hudAuthorCopy({ author: "raysfire" })).toBe("by raysfire");
    expect(hudDisplayName({ name: "512561891" })).toBe("Untitled HUD");
    expect(hudDisplayName({ name: "7HUD" })).toBe("7HUD");
  });
});

describe("hudCatalogMatch", () => {
  const catalog = [{ id: "rayshud" }, { id: "Middle-Mann" }, { id: "m0re-hud" }, { id: "m0rehud" }];
  const match = (id: string, source: "local" | "hudDb" = "local", inferred = false) =>
    hudCatalogMatch(catalog as never, {
      installed: { id, hash: null, source, options: {} },
      inferred,
      schemaSupported: false,
      catalogHash: null,
      updateAvailable: false,
    })?.id ?? null;

  it("offers the catalog HUD an imported folder is a copy of", () => {
    expect(match("rayshud")).toBe("rayshud");
    expect(match("RaysHUD-master")).toBe("rayshud");
    expect(match("middlemann-main")).toBe("Middle-Mann");
    expect(match("rayshud", "hudDb", true)).toBe("rayshud");
  });

  it("offers nothing for a catalog install, an unknown HUD or an unclear name", () => {
    expect(match("rayshud", "hudDb")).toBeNull();
    expect(match("pure-hud")).toBeNull();
    expect(match("m0re_hud")).toBeNull();
    expect(match("m0re-hud")).toBe("m0re-hud");
  });
});

describe("hudIdFromName", () => {
  it("matches the folder id a HUD is installed under", () => {
    expect(hudIdFromName("Pure HUD")).toBe("pure-hud");
    expect(hudIdFromName("  m0re_HUD v2.1!.zip ")).toBe("m0re_hud-v2-1");
    expect(hudIdFromName("budhud.7z")).toBe("budhud");
    expect(hudIdFromName("—")).toBe("custom-hud");
  });
});
