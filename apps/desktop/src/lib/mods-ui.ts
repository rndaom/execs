import type {
  CatalogAddon,
  CatalogParticleMod,
  GameBananaCategory,
  GameBananaMod,
  GameBananaSection,
  ModRecord,
  ModSource,
  ModsCatalog,
  ParticleSource,
  PreloaderReport,
  PreloaderStatusPayload,
} from "./bridge";

/**
 * Handled native review and obsolete profile results do not offer a card retry.
 * A failure carries its reason so the card can keep saying why after the
 * header notice fades. `kept`: the download is complete, so installing again
 * does not repeat it.
 */
export type ModInstallFailure = { failed: string; kept?: boolean };
export type ModInstallResult = boolean | "review-required" | "superseded" | ModInstallFailure;

export const PRELOADER_REPO_URL = "https://github.com/cueki/casual-pre-loader";

/** Fast polling while Steam normally verifies, then a low-cost indefinite
 * poll so a slow repair can never strand the process-wide maintenance gate. */
export const REPAIR_POLL_MS = 5_000;
export const REPAIR_SLOW_POLL_MS = 30_000;
export const REPAIR_TIMEOUT_MS = 20 * 60_000;
export type RepairState = "idle" | "waiting" | "timeout" | "confirming" | "done";

export function repairPollDelay(state: RepairState): number | null {
  if (state === "waiting") {
    return REPAIR_POLL_MS;
  }
  if (state === "timeout") {
    return REPAIR_SLOW_POLL_MS;
  }
  return null;
}

/** Reconcile an ambiguous IPC result with the backend's authoritative marker.
 * A just-started request is exempt until it has had a chance to persist. */
export function repairStateAfterBackendRead(
  state: RepairState,
  backendRepairInProgress: boolean,
  startPending: boolean,
): RepairState {
  if (!startPending && !backendRepairInProgress && state !== "idle" && state !== "done") {
    return "idle";
  }
  return state;
}

/** A persisted verification is never re-opened by a second command: its URI
 * hand-off and completion must remain one serialized lifecycle. */
export function repairActionDisabled(
  running: boolean,
  busy: boolean,
  backendRepairInProgress: boolean,
  state: RepairState,
): boolean {
  return (
    running || busy || backendRepairInProgress || state === "waiting" || state === "confirming"
  );
}

/**
 * Whether a repair is ready for the user to confirm. A clean particle scan is
 * necessary but not sufficient to release maintenance: Steam must also report
 * completion and the backend must observe a stable quiescence interval.
 */
export function repairReadyForConfirmation(status: PreloaderStatusPayload | null): boolean {
  return status !== null && status.status.untrackedModified.length === 0;
}

/** One mod that supplies a particle file, in the order Apply queues it. */
export type ParticleProvider = {
  key: string;
  label: string;
  group: "library" | "profile";
};

/** A particle file two or more selected mods supply; the last provider wins it. */
export type ParticleConflict = {
  file: string;
  providers: ParticleProvider[];
  winner: ParticleProvider;
};

/**
 * The stock slot a mod's PCF patches, matching the native planner: names are
 * lowercased, and blood_trail patches npc_fx because its own slot is too small.
 */
export function particleTarget(file: string): string {
  const name = (file.replace(/\\/g, "/").split("/").pop() ?? file).toLowerCase();
  return name === "blood_trail.pcf" ? "npc_fx.pcf" : name;
}

/**
 * Files that more than one selected mod supplies, in file order. Apply queues
 * library particles in selection order and then the profile's own mods in
 * selection order; each file is replaced whole by the last one, never merged.
 */
export function particleConflicts(
  selection: Pick<ModSelection, "particleMods" | "profileParticleMods">,
  libraryMods: readonly Pick<CatalogParticleMod, "name" | "pcfFiles">[],
  profileSources: readonly ParticleSource[],
): ParticleConflict[] {
  const queued: { provider: ParticleProvider; files: readonly string[] }[] = [
    ...selection.particleMods.map((name) => ({
      provider: {
        key: `library:${name}`,
        label: name.replace(/_/g, " "),
        group: "library" as const,
      },
      files: libraryMods.find((mod) => mod.name === name)?.pcfFiles ?? [],
    })),
    ...selection.profileParticleMods.map((id) => {
      const source = profileSources.find((candidate) => candidate.modId === id);
      return {
        provider: { key: `profile:${id}`, label: source?.name ?? id, group: "profile" as const },
        files: source?.pcfFiles ?? [],
      };
    }),
  ];
  const byFile = new Map<string, ParticleProvider[]>();
  for (const { provider, files } of queued) {
    for (const file of files) {
      if (!file.toLowerCase().endsWith(".pcf")) continue;
      const target = particleTarget(file);
      const providers = (byFile.get(target) ?? []).filter((entry) => entry.key !== provider.key);
      byFile.set(target, [...providers, provider]);
    }
  }
  return [...byFile.entries()]
    .filter(([, providers]) => providers.length > 1)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([file, providers]) => ({ file, providers, winner: providers[providers.length - 1] }));
}

/**
 * Whether reordering the draft can make this provider win. Profile mods are
 * always queued after library particles, so a library provider cannot beat one.
 */
export function canPreferParticleProvider(
  conflict: ParticleConflict,
  provider: ParticleProvider,
): boolean {
  if (provider.key === conflict.winner.key) return false;
  return provider.group === "profile" || conflict.providers.every((p) => p.group === "library");
}

/** Move one provider to the end of its list so it wins the files it shares. */
export function preferParticleProvider<T extends ModSelection>(selection: T, key: string): T {
  const [group, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
  const moveLast = (list: string[]) =>
    list.includes(id) ? [...list.filter((entry) => entry !== id), id] : list;
  return group === "library"
    ? { ...selection, particleMods: moveLast(selection.particleMods) }
    : { ...selection, profileParticleMods: moveLast(selection.profileParticleMods) };
}

/** Why Apply left a file as it was, and what the player can do about it. */
export function particleSkipAdvice(reason: string): string {
  // The last choices are saved with their reasons, so older wording can still turn up.
  if (/too big for TF2|over the stock budget|larger than any stock particle file/.test(reason)) {
    return "Too big for TF2. A lighter version of the mod may fit.";
  }
  if (reason.startsWith("overridden by ")) {
    return `${reason.slice("overridden by ".length)} supplies this file instead.`;
  }
  if (reason.includes("spy disguise")) {
    return "TF2's own file stays so disguises keep working.";
  }
  if (/could not (parse|shrink|re-encode)/.test(reason)) {
    return "TF2's own file stays. The mod's file may be damaged or made for an older TF2.";
  }
  if (/^was already (changed|modified) before/.test(reason)) {
    return "It was changed before execs first touched it, and restoring only goes back to that. For TF2's own file, verify the game files in Steam.";
  }
  const text = `${reason[0]?.toUpperCase() ?? ""}${reason.slice(1).replace(/\.$/, "")}.`;
  return text.includes("TF2's own") ? text : `${text} TF2's own file stays.`;
}

export function toggleName(list: string[], name: string): string[] {
  return list.includes(name) ? list.filter((entry) => entry !== name) : [...list, name];
}

export function formatModBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${bytes} B`;
}

/**
 * Everything one Apply writes: the default library's addons and particle mods,
 * plus the particle sources that came from the profile's own mods.
 */
export type ModSelection = {
  addons: string[];
  particleMods: string[];
  profileParticleMods: string[];
};

/** What is on disk right now — the seed every draft starts from. */
export function installedModSelection(status: PreloaderStatusPayload | null): ModSelection {
  return {
    addons: status?.status.addons ?? [],
    particleMods: status?.status.particleMods ?? [],
    profileParticleMods: status?.status.profileParticleMods ?? [],
  };
}

/**
 * Drop picks whose source is gone — the pack was removed while it was ticked.
 * Nothing on screen could untick them any more, so Apply would stay lit over an
 * id the backend cannot satisfy. Installed patches are global in 0.1.3, so
 * their recorded IDs are not evidence that this profile still owns a source.
 */
export function visibleModSelection(
  selection: ModSelection,
  sources: ParticleSource[],
): ModSelection {
  const known = new Set(sources.map((source) => source.modId));
  const kept = selection.profileParticleMods.filter((id) => known.has(id));
  return kept.length === selection.profileParticleMods.length
    ? selection
    : { ...selection, profileParticleMods: kept };
}

/** Later sources win overlaps, so changing priority is a real unapplied draft. */
export function serializeModSelection(selection: ModSelection): string {
  return JSON.stringify([selection.addons, selection.particleMods, selection.profileParticleMods]);
}

/** Selection differs from what's installed → the Apply button lights up. */
export function selectionDirty(
  status: PreloaderStatusPayload | null,
  selection: ModSelection,
): boolean {
  return serializeModSelection(installedModSelection(status)) !== serializeModSelection(selection);
}

export const DIRECT_FLAT_TEXTURES_ID = "Flat Textures v1";
export const DIRECT_DEVELOPER_TEXTURES_ID = "Developer Textures Overhaul v2";
export const DIRECT_BURNING_OVERLAY_ID = "No Burning Overlay";
export const DIRECT_SENTRY_OVERLAY_ID = "No Sentry Shield Overlay";

/** What each add-on changes in the game, in a few words. */
export const ADDON_BENEFITS: Readonly<Record<string, string>> = {
  [DIRECT_FLAT_TEXTURES_ID]: "Plain walls and floors, so players stand out.",
  [DIRECT_DEVELOPER_TEXTURES_ID]: "Walls and floors become a grey grid.",
  [DIRECT_BURNING_OVERLAY_ID]: "No flames over your screen while you burn.",
  [DIRECT_SENTRY_OVERLAY_ID]: "See through the shield of a wrangled sentry.",
};

/** Credited where the add-ons are chosen; the full notices have the details. */
export const ADDON_AUTHORS: Readonly<Record<string, string>> = {
  [DIRECT_FLAT_TEXTURES_ID]: "flewvar, with textures by JarateKing",
  [DIRECT_DEVELOPER_TEXTURES_ID]: "FPS_Engineer, from ayrtonSilna's reupload",
  [DIRECT_BURNING_OVERLAY_ID]: "ghytd, from Square Series",
  [DIRECT_SENTRY_OVERLAY_ID]: "ghytd, from Square Series",
};

function needsCuekiLibrary(selection: ModSelection): boolean {
  return (
    selection.particleMods.length > 0 ||
    selection.addons.some(
      (addon) =>
        addon !== DIRECT_FLAT_TEXTURES_ID &&
        addon !== DIRECT_DEVELOPER_TEXTURES_ID &&
        addon !== DIRECT_BURNING_OVERLAY_ID &&
        addon !== DIRECT_SENTRY_OVERLAY_ID,
    )
  );
}

/**
 * Whether Apply should be live.
 *
 * A TF2 update wipes the patched bytes without touching the recorded selection,
 * so `selectionDirty` is false exactly when the stale notice is telling the user
 * to apply again. Stale therefore enables Apply on its own.
 */
export function modsApplyEnabled(
  status: PreloaderStatusPayload | null,
  selection: ModSelection,
): boolean {
  if (!status || status.recoveryRequired === true) {
    return false;
  }
  if (!status.modsCached && needsCuekiLibrary(selection)) {
    return false;
  }
  return selectionDirty(status, selection) || status.status.stale === true;
}

/** The one-line reason under the Apply button. */
/**
 * The Casual setup apply bar's one line: what is waiting to reach TF2, or
 * what has to happen before it can.
 */
export function modsStatusLine(
  status: PreloaderStatusPayload | null,
  selection: ModSelection,
  preloadOff = false,
): string {
  if (status?.recoveryRequired) {
    return "Finish the interrupted change before applying.";
  }
  if (status && !status.modsCached && needsCuekiLibrary(selection)) {
    return "The download of an older add-on is gone. Turn that add-on off to apply.";
  }
  if (selectionDirty(status, selection)) {
    return `Your Casual setup changes aren't in TF2 yet.${preloadOff ? " Applying turns Preload on." : ""}`;
  }
  if (status?.status.stale) {
    return "TF2 updated, so your Casual setup needs applying again.";
  }
  return "Up to date";
}

/** Short human summary for the report banner after an apply. */
export function summarizeReport(report: PreloaderReport): string {
  const parts: string[] = [];
  if (report.particleModsInstalled.length > 0) {
    parts.push(
      `${report.patchedFiles.length} particle ${report.patchedFiles.length === 1 ? "file" : "files"} changed`,
    );
  }
  if (report.addonsInstalled.length > 0) {
    parts.push(
      `${report.addonsInstalled.length} ${report.addonsInstalled.length === 1 ? "add-on" : "add-ons"} added`,
    );
  }
  if (parts.length === 0) {
    parts.push("TF2's own files are back");
  }
  if (report.skipped.length > 0) {
    parts.push(
      `${report.skipped.length} ${report.skipped.length === 1 ? "file" : "files"} skipped`,
    );
  }
  if (report.baselineReset) {
    parts.push("TF2 had been updated");
  }
  return parts.join(", ");
}

// ---------------------------------------------------------------------------
// Your mods
// ---------------------------------------------------------------------------

export function modSourceLabel(source: ModSource): string {
  if (source.kind === "gamebanana") return "GameBanana";
  return source.kind === "external" ? "External" : "Local";
}

/** How to get a pack back after removing it. A pack execs did not install has no other source. */
export function modRemovalNote(source: ModSource | undefined): string {
  switch (source?.kind) {
    case "gamebanana":
      return "You can download it again from GameBanana.";
    case "external":
      return "This may be your only copy.";
    default:
      return "Keep the original file if you want to import it again.";
  }
}

/** The page a pack came from, when it has one. */
export function modSourceUrl(source: ModSource): string | null {
  // Imported profile metadata is untrusted. Never pass its stored URL to the
  // opener while labelling it as GameBanana; derive the canonical page from
  // the numeric id Rust already deserialized instead.
  if (source.kind !== "gamebanana") return null;
  const section = gameBananaSectionOf(source.url) === "sound" ? "sounds" : "mods";
  return `https://gamebanana.com/${section}/${source.id}`;
}

/** Where a pack came from, then how big it is. */
export function modMetaLine(mod: ModRecord): string {
  return `${modSourceLabel(mod.source)} · ${formatModBytes(mod.bytes)}`;
}

/**
 * Whether `pack`, a name under `tf/custom` as a conflict notice gives it, is
 * this record's pack. Case and a `.vpk` ending are ignored, and a disabled
 * pack still answers to the name it mounts under.
 */
export function modOwnsPack(mod: ModRecord, pack: string): boolean {
  const key = (name: string) => name.toLowerCase().replace(/\.vpk$/, "");
  return [mod.pack, mod.inactivePack].some((name) => name && key(name) === key(pack));
}

/** A stable, selector-safe suffix for a record's test id. */
export function modDomId(id: string): string {
  return id.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
}

/** The GameBanana listing a pack was installed from, if any. */
export function gameBananaIdOf(mod: ModRecord): number | null {
  return mod.source.kind === "gamebanana" ? mod.source.id : null;
}

/** The section a saved GameBanana record came from, read from its page URL. */
export function gameBananaSectionOf(url: string): GameBananaSection {
  try {
    return new URL(url).pathname.startsWith("/sounds/") ? "sound" : "mod";
  } catch {
    return "mod";
  }
}

/**
 * Whether one GameBanana listing is already installed in this profile. Sounds
 * and mods number their listings separately, so the section must match too.
 */
export function isGameBananaInstalled(
  mods: ModRecord[],
  id: number,
  section: GameBananaSection = "mod",
): boolean {
  return mods.some(
    (mod) =>
      mod.source.kind === "gamebanana" &&
      mod.source.id === id &&
      gameBananaSectionOf(mod.source.url) === section,
  );
}

// ---------------------------------------------------------------------------
// GameBanana browser
// ---------------------------------------------------------------------------

/** Where the mature-content choice is remembered in localStorage. */
export const MATURE_STORAGE_KEY = "execs.gamebanana.mature";

/**
 * Whether to ask for flagged listings. Off unless the user turned it on: a
 * blocked or unavailable localStorage forgets the choice rather than opening
 * the filter by accident.
 */
export function readMaturePreference(): boolean {
  try {
    return window.localStorage.getItem(MATURE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeMaturePreference(include: boolean): void {
  try {
    window.localStorage.setItem(MATURE_STORAGE_KEY, include ? "1" : "0");
  } catch {
    // Remembering it is a convenience, not a requirement.
  }
}

/** Above this many categories the tail folds behind "More" — no dropdowns. */
export const CATEGORY_FOLD_LIMIT = 4;

/**
 * Categories that fit the pill, and the ones that only appear after "More".
 * Five still fit; six or more fold everything past the fourth.
 */
export function foldCategories(categories: GameBananaCategory[]): {
  shown: GameBananaCategory[];
  hidden: GameBananaCategory[];
} {
  if (categories.length <= CATEGORY_FOLD_LIMIT + 1) {
    return { shown: categories, hidden: [] };
  }
  return {
    shown: categories.slice(0, CATEGORY_FOLD_LIMIT),
    hidden: categories.slice(CATEGORY_FOLD_LIMIT),
  };
}

export const PREVIEW_PROFILE_MODS: ModRecord[] = [
  {
    id: "local-jungle-viewmodels",
    name: "Jungle Inferno viewmodels",
    source: { kind: "local" },
    pack: "jungle-viewmodels.vpk",
    files: 42,
    bytes: 12_600_000,
    installedAt: "2026-08-30T18:04:00Z",
  },
  {
    id: "gb-618734",
    name: "Clean Rocket Trails",
    source: { kind: "gamebanana", id: 618_734, url: "https://gamebanana.com/mods/618734" },
    pack: "clean-rocket-trails.vpk",
    files: 9,
    bytes: 61_800_000,
    installedAt: "2026-09-01T09:20:00Z",
  },
];

/** GameBanana's TF2 Maps root. Maps install into a pack's `maps` folder. */
export const GAMEBANANA_MAPS_CATEGORY = 5371;

/** How to play a map once it is in the profile; shown on map cards. */
export const GAMEBANANA_MAP_NOTE = "Play it with map and the map's name in the console.";

export const PREVIEW_GAMEBANANA_CATEGORIES: GameBananaCategory[] = [
  { id: 5371, name: "Maps" },
  { id: 7951, name: "Skins" },
  { id: 1090, name: "Effects" },
  { id: 2774, name: "Game files" },
  { id: 587, name: "Textures" },
  { id: 1644, name: "GUIs" },
];

/** A 1×1 neutral pixel — one card in the fixtures has a picture. */
const PREVIEW_THUMB =
  "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='220' height='124'><rect width='220' height='124' fill='%231F1F1F'/><circle cx='110' cy='62' r='26' fill='%23CF6A32'/></svg>";

const HOUR = 3_600;

export const PREVIEW_GAMEBANANA_RECORDS: GameBananaMod[] = [
  {
    id: 618_734,
    section: "mod",
    name: "Clean Rocket Trails",
    author: "sparkplug",
    category: "Effects",
    categoryId: 1090,
    subCategory: null,
    route: "mod",
    likes: 1_284,
    views: 92_400,
    downloads: 41_300,
    updatedAt: Math.floor(Date.UTC(2026, 7, 28) / 1000),
    addedAt: Math.floor(Date.UTC(2025, 2, 3) / 1000),
    modifiedAt: Math.floor(Date.UTC(2026, 8, 2) / 1000),
    thumb: PREVIEW_THUMB,
    url: "https://gamebanana.com/mods/618734",
    mature: false,
  },
  {
    id: 602_110,
    section: "mod",
    name: "Flat Scattergun",
    author: "beancan",
    category: "Skins",
    categoryId: 7951,
    subCategory: null,
    route: "mod",
    likes: 861,
    views: 60_120,
    downloads: 22_940,
    updatedAt: Math.floor(Date.UTC(2026, 8, 1) / 1000) - 6 * HOUR,
    addedAt: Math.floor(Date.UTC(2026, 5, 19) / 1000),
    modifiedAt: Math.floor(Date.UTC(2026, 8, 1) / 1000),
    thumb: null,
    url: "https://gamebanana.com/mods/602110",
    mature: true,
  },
  {
    id: 590_884,
    section: "mod",
    name: "Muted Hit Markers",
    author: "quietkid",
    category: "Sounds",
    categoryId: 2774,
    subCategory: null,
    route: "mod",
    likes: 402,
    views: 18_770,
    downloads: null,
    updatedAt: Math.floor(Date.UTC(2026, 6, 12) / 1000),
    addedAt: Math.floor(Date.UTC(2024, 10, 2) / 1000),
    modifiedAt: Math.floor(Date.UTC(2026, 8, 2) / 1000),
    thumb: null,
    url: "https://gamebanana.com/mods/590884",
    mature: false,
  },
  {
    id: 577_301,
    section: "mod",
    name: "No Explosion Smoke",
    author: "sparkplug",
    category: "Effects",
    categoryId: 1090,
    subCategory: null,
    route: "mod",
    likes: 2_940,
    views: 210_500,
    downloads: 118_600,
    updatedAt: Math.floor(Date.UTC(2026, 3, 5) / 1000),
    addedAt: Math.floor(Date.UTC(2023, 1, 14) / 1000),
    modifiedAt: Math.floor(Date.UTC(2026, 3, 5) / 1000),
    thumb: null,
    url: "https://gamebanana.com/mods/577301",
    mature: false,
  },
  {
    id: 561_442,
    section: "mod",
    name: "Vintage Sniper Rifle",
    author: "oldworks",
    category: "Skins",
    categoryId: 7951,
    subCategory: null,
    route: "mod",
    likes: 178,
    views: 9_310,
    downloads: 4_220,
    updatedAt: Math.floor(Date.UTC(2025, 11, 22) / 1000),
    addedAt: Math.floor(Date.UTC(2025, 9, 30) / 1000),
    modifiedAt: Math.floor(Date.UTC(2026, 0, 3) / 1000),
    thumb: null,
    url: "https://gamebanana.com/mods/561442",
    mature: true,
  },
  {
    id: 540_019,
    section: "mod",
    name: "Softer Footsteps",
    author: "quietkid",
    category: "Sounds",
    categoryId: 2774,
    subCategory: null,
    route: "mod",
    likes: 96,
    views: 5_400,
    downloads: 1_870,
    updatedAt: Math.floor(Date.UTC(2024, 4, 9) / 1000),
    addedAt: Math.floor(Date.UTC(2024, 4, 9) / 1000),
    modifiedAt: Math.floor(Date.UTC(2024, 4, 10) / 1000),
    thumb: null,
    url: "https://gamebanana.com/mods/540019",
    mature: false,
  },
  {
    id: 700_100,
    section: "mod",
    name: "Copper HUD",
    author: "hudmaker",
    category: "GUIs",
    categoryId: 1644,
    subCategory: "HUDs",
    route: "hud",
    likes: 155,
    views: 9_800,
    downloads: 1_500,
    addedAt: Math.floor(Date.UTC(2026, 7, 14) / 1000),
    updatedAt: null,
    modifiedAt: null,
    thumb: null,
    url: "https://gamebanana.com/mods/700100",
    mature: false,
  },
  {
    id: 700_101,
    section: "mod",
    name: "Class menu backgrounds",
    author: "menuartist",
    category: "GUIs",
    categoryId: 1644,
    subCategory: "Menus",
    route: "mod",
    likes: 70,
    views: 3_000,
    downloads: 540,
    addedAt: Math.floor(Date.UTC(2026, 7, 10) / 1000),
    updatedAt: null,
    modifiedAt: null,
    thumb: null,
    url: "https://gamebanana.com/mods/700101",
    mature: false,
  },
  {
    id: 700_102,
    section: "mod",
    name: "koth_harvest_night",
    author: "mapper",
    category: "Maps",
    categoryId: GAMEBANANA_MAPS_CATEGORY,
    subCategory: "King of the Hill",
    route: "mod",
    likes: 210,
    views: 12_400,
    downloads: 3_100,
    addedAt: Math.floor(Date.UTC(2026, 7, 4) / 1000),
    updatedAt: null,
    modifiedAt: null,
    thumb: null,
    url: "https://gamebanana.com/mods/700102",
    mature: false,
  },
  ...Array.from({ length: 18 }, (_, index): GameBananaMod => {
    const categories = [
      { name: "Skins", id: 7951 },
      { name: "Effects", id: 1090 },
      { name: "Game files", id: 2774 },
      { name: "Textures", id: 587 },
    ];
    const category = categories[index % categories.length];
    const addedAt = Math.floor(Date.UTC(2026, 8, 19 - index) / 1000);
    return {
      id: 700_000 + index,
      section: "mod",
      name: `Preview mod ${String(index + 1).padStart(2, "0")}`,
      author: `creator${(index % 5) + 1}`,
      category: category.name,
      categoryId: category.id,
      subCategory: null,
      route: "mod",
      likes: index % 6 === 0 ? null : 240 - index * 7,
      views: index % 5 === 0 ? null : 8_000 - index * 113,
      downloads: index % 4 === 0 ? null : 4_000 - index * 97,
      addedAt,
      updatedAt: index % 3 === 0 ? null : addedAt + HOUR,
      modifiedAt: index % 4 === 0 ? null : addedAt + 2 * HOUR,
      thumb: null,
      url: `https://gamebanana.com/mods/${700_000 + index}`,
      mature: false,
    };
  }),
];

/** GameBanana's TF2 sound categories for hit and kill sounds. */
export const GAMEBANANA_HITSOUND_CATEGORY = 381;
export const GAMEBANANA_KILLSOUND_CATEGORY = 2630;

export const PREVIEW_GAMEBANANA_SOUND_CATEGORIES: GameBananaCategory[] = [
  { id: GAMEBANANA_HITSOUND_CATEGORY, name: "Hitsound" },
  { id: GAMEBANANA_KILLSOUND_CATEGORY, name: "Killsound" },
  { id: 425, name: "Character Voice" },
  { id: 3532, name: "Announcer" },
  { id: 2035, name: "Main Menu Music" },
  { id: 1947, name: "Sound Packs" },
];

export const PREVIEW_GAMEBANANA_SOUND_RECORDS: GameBananaMod[] = [
  {
    id: 21_865,
    section: "sound",
    name: "Quake III Arena hit indicator",
    author: "kexe",
    category: "Hitsound",
    categoryId: GAMEBANANA_HITSOUND_CATEGORY,
    subCategory: null,
    route: "hitSound",
    likes: 77,
    views: 289_253,
    downloads: null,
    addedAt: Math.floor(Date.UTC(2014, 1, 4) / 1000),
    updatedAt: Math.floor(Date.UTC(2014, 1, 4) / 1000),
    modifiedAt: null,
    thumb: null,
    audioPreviewUrl: "https://files.gamebanana.com/preview/sounds/quake3_hit_sample.mp3",
    url: "https://gamebanana.com/sounds/21865",
    mature: false,
  },
  {
    id: 37_285,
    section: "sound",
    name: "Classic oof",
    author: "soundsmith",
    category: "Killsound",
    categoryId: GAMEBANANA_KILLSOUND_CATEGORY,
    subCategory: null,
    route: "killSound",
    likes: 41,
    views: 120_400,
    downloads: null,
    addedAt: Math.floor(Date.UTC(2017, 3, 2) / 1000),
    updatedAt: null,
    modifiedAt: null,
    thumb: null,
    audioPreviewUrl: "https://files.gamebanana.com/preview/sounds/classic_oof_sample.mp3",
    url: "https://gamebanana.com/sounds/37285",
    mature: false,
  },
  {
    id: 27_865,
    section: "sound",
    name: "Retro announcer pack",
    author: "voicebox",
    category: "Sound Packs",
    categoryId: 1947,
    subCategory: null,
    route: "mod",
    likes: 230,
    views: 410_000,
    downloads: null,
    addedAt: Math.floor(Date.UTC(2016, 6, 11) / 1000),
    updatedAt: Math.floor(Date.UTC(2023, 0, 9) / 1000),
    modifiedAt: null,
    thumb: null,
    audioPreviewUrl: "https://files.gamebanana.com/preview/sounds/retro_announcer_sample.ogg",
    url: "https://gamebanana.com/sounds/27865",
    mature: false,
  },
];

export const PREVIEW_PARTICLE_SOURCES: ParticleSource[] = [
  {
    modId: "gb-618734",
    name: "Clean Rocket Trails",
    pcfFiles: ["rockettrail.pcf", "rockettrail_dx80.pcf"],
  },
];

export const PREVIEW_MODS_STATUS: PreloaderStatusPayload = {
  contentAudit: {
    packs: PREVIEW_PROFILE_MODS.map((mod) => ({
      pack: mod.pack,
      files: mod.files,
      restrictedSounds: false,
      soundScripts: [],
      exemptHitSounds: false,
      modelsMaterials: true,
      particles: mod.id === "gb-618734",
      other: false,
    })),
    overlaps: [],
    splitModels: [],
    incomplete: [],
    omittedDetails: 0,
  },
  status: {
    gameinfoFound: true,
    gameinfoBypassed: true,
    patchedFiles: [
      "particles/explosion.pcf",
      "particles/explosion_dx80.pcf",
      "particles/muzzle_flash.pcf",
    ],
    addons: ["No Burning Overlay"],
    particleMods: ["Square_Series"],
    skipped: [
      {
        file: "soldierbuff.pcf",
        modName: "Square_Series",
        reason: "particles/water.pcf is too big for TF2 (223 bytes over)",
      },
    ],
    stale: false,
    customVpkPresent: true,
    // One stale patch from an earlier install, so the preview shows the repair flow.
    untrackedModified: ["particles/muzzle_flash.pcf"],
    profileParticleMods: [],
  },
  modsCached: true,
  modsSizeBytes: 81_529_475,
  repairInProgress: false,
  preloadLaunchInSteam: true,
  profilePreload: true,
  profileParticleSources: PREVIEW_PARTICLE_SOURCES,
};

const PREVIEW_ADDONS: CatalogAddon[] = [
  {
    id: DIRECT_DEVELOPER_TEXTURES_ID,
    name: DIRECT_DEVELOPER_TEXTURES_ID,
    kind: "Texture",
    description:
      "FPS_Engineer rework; earlier pack reuploaded by ayrtonSilna, original maker unidentified.",
    fileCount: 996,
    bytes: 55_750_859,
    hasSound: false,
  },
  {
    id: DIRECT_FLAT_TEXTURES_ID,
    name: DIRECT_FLAT_TEXTURES_ID,
    kind: "Texture",
    description: "Original GameBanana file by flewvar; textures credited to JarateKing.",
    fileCount: 3_143,
    bytes: 337_882,
    hasSound: false,
  },
  {
    id: DIRECT_BURNING_OVERLAY_ID,
    name: DIRECT_BURNING_OVERLAY_ID,
    kind: "Texture",
    description: "Original Square Series GameBanana file submitted by ghytd.",
    fileCount: 2,
    bytes: 175_232,
    hasSound: false,
  },
  {
    id: DIRECT_SENTRY_OVERLAY_ID,
    name: DIRECT_SENTRY_OVERLAY_ID,
    kind: "Texture",
    description: "Original Square Series GameBanana file submitted by ghytd.",
    fileCount: 4,
    bytes: 175_509,
    hasSound: false,
  },
];

export const PREVIEW_MODS_CATALOG: ModsCatalog = {
  addons: PREVIEW_ADDONS,
  particleMods: [],
};
