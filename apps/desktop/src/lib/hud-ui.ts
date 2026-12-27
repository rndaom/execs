import type {
  HudAlbumImage,
  HudBackup,
  HudCatalogEntry,
  HudRecord,
  HudSchemaView,
  HudStat,
  HudUiState,
} from "./bridge";

export type HudSort = "name" | "updated" | "downloads" | "views";

export const HUD_SORTS: { id: HudSort; label: string }[] = [
  { id: "downloads", label: "Downloads" },
  { id: "views", label: "Views" },
  { id: "updated", label: "Updated" },
  { id: "name", label: "A to Z" },
];

/** hud-db's `Unknown` means the active author is not credited. */
export function hudAuthorCopy(entry: Pick<HudCatalogEntry, "author">): string {
  const author = entry.author.trim();
  return !author || author.toLowerCase() === "unknown" ? "Creator uncredited" : `by ${author}`;
}

/** A numeric archive ID is searchable but is not a meaningful HUD title. */
export function hudDisplayName(entry: Pick<HudCatalogEntry, "name">): string {
  return /^\d+$/.test(entry.name.trim()) ? "Untitled HUD" : entry.name;
}

/** The catalog's name for a HUD folder, or the folder's own name when it isn't in the catalog. */
export function hudShownName(
  catalog: Pick<HudCatalogEntry, "id" | "name">[],
  folder: string,
): string {
  const wanted = folder.toLowerCase();
  const entry = catalog.find(({ id }) => id.toLowerCase() === wanted);
  return entry ? hudDisplayName(entry) : folder;
}

function validHudCount(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function hudUpdatedTime(value: string | null | undefined): number | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : null;
}

/** A missing source value has no rank; zero is still a published count. */
function hudRankValue(stat: HudStat | undefined, sort: Exclude<HudSort, "name">): number | null {
  if (sort === "updated") return hudUpdatedTime(stat?.updated);
  const count = stat?.[sort];
  return validHudCount(count) ? count : null;
}

/** Metric sorts include only HUDs the source can rank; A to Z includes every HUD. */
export function sortHudCatalog(
  entries: HudCatalogEntry[],
  stats: Record<string, HudStat>,
  sort: HudSort,
): HudCatalogEntry[] {
  const byName = (a: HudCatalogEntry, b: HudCatalogEntry) =>
    hudDisplayName(a).localeCompare(hudDisplayName(b), undefined, {
      sensitivity: "base",
      numeric: true,
    }) || a.id.localeCompare(b.id);
  const stat = (entry: HudCatalogEntry) => stats[entry.id.toLowerCase()] ?? stats[entry.id];
  if (sort === "name") return [...entries].sort(byName);
  const ranked = entries.flatMap((entry) => {
    const value = hudRankValue(stat(entry), sort);
    return value === null ? [] : [{ entry, value }];
  });
  ranked.sort((a, b) => b.value - a.value || byName(a.entry, b.entry));
  return ranked.map(({ entry }) => entry);
}

/** "398k downloads · updated Jan 2026", or null when nothing is known. */
export function hudStatCopy(stat: HudStat | undefined): string | null {
  if (!stat) {
    return null;
  }
  const parts: string[] = [];
  if (validHudCount(stat.downloads)) {
    parts.push(`${compactCount(stat.downloads)} downloads`);
  }
  if (validHudCount(stat.views)) {
    parts.push(`${compactCount(stat.views)} views`);
  }
  if (stat.updated && hudUpdatedTime(stat.updated) !== null) {
    parts.push(`updated ${monthYear(stat.updated)}`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** What a HUD is ranked by, for its place in a sorted list. */
export function hudRankCopy(stat: HudStat | undefined, sort: HudSort): string | null {
  if (!stat || sort === "name") return null;
  if (sort === "updated")
    return stat.updated && hudUpdatedTime(stat.updated) !== null ? monthYear(stat.updated) : null;
  const count = stat[sort];
  return validHudCount(count) ? `${compactCount(count)} ${sort}` : null;
}

export function compactCount(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}k`;
  }
  return String(value);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function monthYear(iso: string): string {
  const [year, month] = iso.split("-");
  const index = Number(month) - 1;
  return MONTHS[index] ? `${MONTHS[index]} ${year}` : iso;
}

export const PREVIEW_HUD_CATALOG: HudCatalogEntry[] = [
  {
    id: "rayshud",
    name: "rayshud",
    author: "raysfire",
    repo: "https://github.com/raysfire/rayshud",
    hash: "abc123",
    github: true,
    install: "github",
    flags: ["menus", "customization"],
    banner:
      "https://raw.githubusercontent.com/mastercomfig/hud-db/main/hud-resources/rayshud/hud.webp",
    screenshots: [
      "https://raw.githubusercontent.com/mastercomfig/hud-db/main/hud-resources/rayshud/hud.webp",
      "https://raw.githubusercontent.com/mastercomfig/hud-db/main/hud-resources/rayshud/scoreboard.webp",
    ],
    album: null,
    comfigUrl: "https://comfig.app/huds/page/rayshud/",
  },
  {
    id: "toonhud",
    name: "ToonHUD",
    author: "toonhud",
    repo: "https://toonhud.com/",
    hash: "11.4",
    github: false,
    install: "none",
    flags: ["customization"],
    banner: null,
    screenshots: [],
    album: null,
    comfigUrl: "https://comfig.app/huds/page/toonhud/",
  },
];

const PREVIEW_CHARACTERS =
  "!#$%'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijkmnopqrstuvwxyz{|}~";

export const PREVIEW_HUD_SCHEMA: HudSchemaView = {
  author: "raysfire",
  sections: [
    {
      name: "Crosshair",
      controls: [
        {
          name: "crosshair_style",
          label: "Style",
          controlType: "crosshair",
          value: "<",
          choices: [...PREVIEW_CHARACTERS].map((value) => ({ label: `Glyph ${value}`, value })),
          shownIn: { file: "resource/ui/hudplayerclass.res", name: "CustomCrosshair" },
        },
      ],
    },
    {
      name: "Colors",
      controls: [
        {
          name: "HealthBuff",
          label: "Buff",
          controlType: "color",
          value: "0 153 255 255",
          choices: [],
        },
      ],
    },
    {
      name: "Extras",
      controls: [
        {
          name: "minmode",
          label: "Minmode",
          controlType: "checkbox",
          value: "false",
          choices: [],
        },
        {
          name: "Scoreboard",
          label: "Scoreboard",
          controlType: "combo",
          value: "default",
          choices: [
            { label: "Default", value: "default" },
            { label: "Minimal", value: "minimal" },
          ],
        },
        {
          name: "Ubercharge",
          label: "Ubercharge flash",
          controlType: "number",
          value: "10",
          choices: [],
          minimum: "0",
          maximum: "30",
        },
        {
          name: "StreamerMode",
          label: "Streamer mode",
          controlType: "checkbox",
          value: "false",
          choices: [],
          unavailableReason:
            "This option does not fit the installed HUD: resource/ui/streamer.res: not in this HUD.",
        },
      ],
    },
  ],
};

/** A schema written for another version of the HUD: only the first `fit`
 *  options match the installed files. */
export function previewUnfitHudSchema(fit: number): HudSchemaView {
  const sections: [string, string, string[]][] = [
    [
      "Colors",
      "customizations/colors.res",
      [
        "Ammo",
        "Ammo low",
        "Health",
        "Health buff",
        "Health low",
        "Ubercharge",
        "Ubercharge full",
        "Damage numbers",
        "Killstreak",
        "Team Red",
        "Team Blue",
        "Target ID",
      ],
    ],
    [
      "Crosshair",
      "customizations/crosshair.res",
      ["Enable crosshair", "Style", "Size", "Color", "Hit flash", "Outline", "Outline size"],
    ],
    [
      "Health and ammo",
      "customizations/player.res",
      [
        "Health cross",
        "Health position",
        "Ammo position",
        "Low ammo warning",
        "Metal position",
        "Item meters",
      ],
    ],
    [
      "Menus",
      "customizations/menus.res",
      [
        "Main menu style",
        "Class select",
        "Team select",
        "Loadout style",
        "Backpack rows",
        "Console button",
      ],
    ],
    [
      "Extras",
      "customizations/extras.res",
      [
        "Speedometer",
        "Uber counter",
        "Killfeed rows",
        "Chat position",
        "Scoreboard",
        "Player model",
      ],
    ],
  ];
  let seen = 0;
  return {
    author: "raysfire",
    sections: sections.map(([name, file, labels]) => ({
      name,
      controls: labels.map((label) => {
        const index = seen++;
        const color = name === "Colors";
        return {
          name: `preview_${index}`,
          label,
          controlType: color ? "color" : "checkbox",
          value: color ? "0 153 255 255" : "false",
          choices: [],
          ...(index < fit
            ? {}
            : {
                unavailableReason: `This option does not fit the installed HUD: ${file}: not in this HUD.`,
              }),
        };
      }),
    })),
  };
}

export function emptyHudState(): HudUiState {
  return {
    installed: null,
    inferred: false,
    schemaSupported: false,
    catalogHash: null,
    updateAvailable: false,
  };
}

export function previewInstalledState(): HudUiState {
  return {
    installed: {
      id: "rayshud",
      hash: "oldhash",
      source: "hudDb",
      options: { HealthBuff: "0 153 255 255", minmode: "false" },
    },
    inferred: false,
    schemaSupported: true,
    catalogHash: "abc123",
    updateAvailable: true,
  };
}

export function filterHudCatalog(entries: HudCatalogEntry[], query: string): HudCatalogEntry[] {
  const needle = normalizeHudSearch(query);
  if (!needle) {
    return entries;
  }
  return entries.filter((entry) => {
    return [entry.name, hudDisplayName(entry), entry.author, entry.id].some((value) =>
      normalizeHudSearch(value).includes(needle),
    );
  });
}

/** Fold case and drop punctuation so "m0rehud" matches "m0re HUD". */
export function normalizeHudSearch(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Copies of a HUD folder exist only where its files differed from the profile's. */
export function hudCopyName(
  copy: Pick<HudBackup, "id" | "name">,
  catalog: Pick<HudCatalogEntry, "id" | "name">[],
): string {
  const name = hudShownName(catalog, copy.name);
  return copy.id.startsWith("library/") ? `Copy of ${name}` : `Your edited ${name}`;
}

/** The author's pictures: hud-db's own first, then the album's, each once. */
export function hudPictures(
  entry: Pick<HudCatalogEntry, "screenshots" | "banner">,
  album: readonly HudAlbumImage[] | null,
): { url: string }[] {
  const own = entry.screenshots.length > 0 ? entry.screenshots : entry.banner ? [entry.banner] : [];
  return [...new Set([...own, ...(album ?? []).map((image) => image.url)])].map((url) => ({ url }));
}

/** Step through a HUD's screenshots with wrap-around. */
export function stepHudScreenshot(index: number, delta: number, count: number): number {
  if (count <= 0) {
    return 0;
  }
  return (((index + delta) % count) + count) % count;
}

export function schemaSupportedIds(): string[] {
  return ["rayshud", "budhud", "flawhud", "m0rehud", "kbnhud", "hypnotize-hud"];
}

export function canInstallHud(entry: HudCatalogEntry): boolean {
  return entry.install !== "none";
}

/** The options the player has chosen; the HUD is as its author ships it in all others. */
export function seedHudOptions(
  schema: HudSchemaView | null,
  record: HudRecord | null,
): Record<string, string> {
  if (!schema || !record) return {};
  const chosen = { ...record.options };
  const sharedNames = SHARED_OPTION_NAMES[record.id.toLowerCase()] ?? {};
  for (const { name } of schema.sections.flatMap((section) => section.controls)) {
    const shared = chosen[sharedNames[name]];
    if (shared !== undefined) chosen[name] ??= shared;
  }
  return chosen;
}

/**
 * Controls that once shared another control's name in the HUD's schema, by HUD
 * id. Until one is saved on its own it follows the value saved under the
 * shared name (the core's `migrate_saved_options` applies the same rule).
 */
const SHARED_OPTION_NAMES: Record<string, Record<string, string>> = {
  kbnhud: { kbn_low_ammo_blink_2: "kbn_low_ammo_blink_1" },
  rayshud: { rh_toggle_center_team: "rh_toggle_center_class" },
};

export function hudOptionsDirty(
  draft: Record<string, string>,
  seeded: Record<string, string>,
): boolean {
  const keys = new Set([...Object.keys(draft), ...Object.keys(seeded)]);
  for (const key of keys) {
    if ((draft[key] ?? "") !== (seeded[key] ?? "")) {
      return true;
    }
  }
  return false;
}

export function isHudCheckboxOn(value: string): boolean {
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

/** HUD font overlays are a separate source from TF2's cl_crosshair_* settings.
 * This reports the schema's intended setting, not the final mounted game file.
 */
export function hudOverlayCrosshairState(
  hudId: string | null,
  schema: HudSchemaView | null,
  options: Record<string, string>,
): "enabled" | "disabled" | "possible" | "none" {
  if (!hudId || !schema) return "none";
  const controls = schema.sections.flatMap((section) => section.controls);
  if (!controls.some((control) => control.controlType === "crosshair")) return "none";
  const names: Record<string, string[]> = {
    rayshud: ["rh_toggle_xhair_enable"],
    budhud: ["bh_toggle_xhair_enable"],
    kbnhud: ["kbn_crosshair1", "kbn_crosshair2"],
    flawhud: ["fh_toggle_xhair_enable"],
    "eve-plus": ["eve_toggle_xhair_enable"],
  };
  const toggles = (names[hudId.toLowerCase()] ?? [])
    .map((name) => controls.find((control) => control.name === name))
    .filter((control) => control !== undefined);
  if (!toggles.length || toggles.some((control) => control.unavailableReason)) return "possible";
  return toggles.some((control) => isHudCheckboxOn(options[control.name] ?? control.value))
    ? "enabled"
    : "disabled";
}

/** An option that fits none of the HUD's files can't be changed, so it doesn't count. */
export function hudHasOptions(schema: HudSchemaView | null): boolean {
  return (
    schema?.sections.some((section) =>
      section.controls.some((control) => !control.unavailableReason),
    ) ?? false
  );
}

/** The one line unavailable options fold under. */
export function hudUnavailableSummary(count: number): string {
  return count === 1
    ? "1 option isn’t available for this version"
    : `${count} options aren’t available for this version`;
}

/** An unavailable option's reason without the lead-in the fold already gives. */
export function hudUnavailableNote(reason: string): string {
  return reason.replace(/^This option does not fit the installed HUD: /, "");
}

export function parseHudRgba(value: string): { r: number; g: number; b: number; a: number } {
  const parts = value
    .trim()
    .split(/\s+/)
    .map((part) => Number(part));
  const clamp = (n: number) => Math.min(255, Math.max(0, Number.isFinite(n) ? Math.round(n) : 0));
  return {
    r: clamp(parts[0] ?? 255),
    g: clamp(parts[1] ?? 255),
    b: clamp(parts[2] ?? 255),
    a: clamp(parts[3] ?? 255),
  };
}

export function formatHudRgba(r: number, g: number, b: number, a: number): string {
  return `${r} ${g} ${b} ${a}`;
}

/** Letters and digits only, without the branch suffix GitHub adds to a downloaded folder. */
function normalizeHudName(name: string): string {
  const lower = name.trim().toLowerCase();
  const suffix = ["-master", "-main"].find((end) => lower.endsWith(end));
  return (suffix ? lower.slice(0, -suffix.length) : lower).replace(/[^a-z0-9]/g, "");
}

/**
 * The catalog HUD an imported or found HUD can be matched to: the one with its
 * folder name, ignoring case, punctuation and a `-master`/`-main` suffix. Null
 * when the HUD already comes from the catalog, or when no single entry fits.
 */
export function hudCatalogMatch(
  catalog: HudCatalogEntry[],
  state: HudUiState,
): HudCatalogEntry | null {
  const installed = state.installed;
  if (!installed || (installed.source === "hudDb" && !state.inferred)) return null;
  const exact = catalog.find((entry) => entry.id.toLowerCase() === installed.id.toLowerCase());
  if (exact) return exact;
  const wanted = normalizeHudName(installed.id);
  if (wanted === "") return null;
  const close = catalog.filter((entry) => normalizeHudName(entry.id) === wanted);
  return close.length === 1 ? close[0] : null;
}

/**
 * The folder id a HUD gets when it is installed under `name` (an archive, a
 * folder or a GameBanana listing title). Mirrors the native `hud_id_from_name`
 * closely enough to recognise that HUD as the installed one.
 */
export function hudIdFromName(name: string): string {
  const stem = name.trim().replace(/(\.(zip|7z|rar|ZIP|7Z|RAR))+$/, "");
  const id = stem
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return id === "" ? "custom-hud" : id;
}
