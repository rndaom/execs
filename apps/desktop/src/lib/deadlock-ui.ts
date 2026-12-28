import { lint } from "@execs/cfglint";
import { sourceKeyFromCode } from "./binds-ui";
import type {
  DeadlockCfgFile,
  DeadlockGameInfoMode,
  DeadlockKeptEdits,
  DeadlockKeptMods,
  DeadlockLaunchSyncStatus,
  DeadlockLibrary,
  DeadlockModSource,
  DeadlockModView,
  ModRecord,
} from "./bridge";
import type { CompletionCatalog, CompletionEntry } from "./files-completion";
import type { LintBundleResult } from "./files-ui";
import type { SettingsTab } from "./settings-ui";

export type DeadlockTab =
  | "home"
  | "hud"
  | "crosshair"
  | "camera"
  | "graphics"
  | "binds"
  | "gameplay"
  | "sounds"
  | "mods"
  | "files"
  | "launch";
export type DeadlockModsTask = "browse" | "installed" | "import";

/** GameBanana's root HUD category for Deadlock (`https://gamebanana.com/mods/cats/31713`). */
export const DEADLOCK_HUD_CATEGORY_ID = 31713;

export const DEADLOCK_TAB_LABELS: Record<DeadlockTab, string> = {
  home: "Home",
  hud: "HUD",
  crosshair: "Crosshair",
  camera: "Camera",
  graphics: "Graphics",
  binds: "Binds",
  gameplay: "Gameplay",
  sounds: "Sounds",
  mods: "Mods",
  files: "Files",
  launch: "Launch options",
};

/** All settings; Home itself is always in the row below. */
export const DEADLOCK_TAB_GROUPS: readonly (readonly DeadlockTab[])[] = [
  ["hud", "crosshair", "camera", "graphics"],
  ["binds", "gameplay", "sounds"],
  ["mods", "files", "launch"],
];

/** The panel or page of a draft; the draft store names them by TF2's tabs. */
export function draftPage(tab: SettingsTab): { page: DeadlockTab; label: string } {
  const named = tab === "comfig" ? "graphics" : tab;
  const page = named in DEADLOCK_TAB_LABELS ? (named as DeadlockTab) : "home";
  return { page, label: DEADLOCK_TAB_LABELS[page] };
}

/** Settings that are made on Home, in a list beside your own view. */
export type DeadlockPanel = "hud" | "crosshair" | "camera" | "graphics";

export const DEADLOCK_PANELS = (["hud", "crosshair", "camera", "graphics"] as const).map((id) => ({
  id,
  label: DEADLOCK_TAB_LABELS[id],
  tab: id,
}));

/** The panel that opens for a tab, or null for Home itself and pages of their own. */
export function deadlockPanel(tab: DeadlockTab): DeadlockPanel | null {
  return DEADLOCK_PANELS.find(({ id }) => id === tab)?.id ?? null;
}

export function deadlockLaunchSyncWarning(sync: DeadlockLaunchSyncStatus | null): string | null {
  if (sync && sync.steamOptions !== null && !sync.inSync) {
    return "Steam has different launch options";
  }
  return null;
}

export type DeadlockLaunchPreset = {
  id: string;
  label: string;
  token: string;
  detail: string;
};

export const DEADLOCK_LAUNCH_PRESETS: readonly DeadlockLaunchPreset[] = [
  {
    id: "novid",
    label: "Skip intro video",
    token: "-novid",
    detail: "Skip the startup intro animation.",
  },
  {
    id: "console",
    label: "Enable console",
    token: "-console",
    detail: "Enable the Source 2 developer console on launch.",
  },
  {
    id: "high",
    label: "High CPU priority",
    token: "-high",
    detail: "Request elevated OS scheduling priority for Deadlock.",
  },
  {
    id: "vulkan",
    label: "Vulkan renderer",
    token: "-vulkan",
    detail: "Force the Vulkan rendering backend instead of DirectX 11.",
  },
  {
    id: "dx11",
    label: "DirectX 11 renderer",
    token: "-dx11",
    detail: "Force DirectX 11 rendering (Windows / Proton).",
  },
  {
    id: "nojoy",
    label: "Disable joystick",
    token: "-nojoy",
    detail: "Skip controller device initialization when playing mouse and keyboard.",
  },
  {
    id: "autoexec",
    label: "Run autoexec.cfg",
    token: "+exec autoexec.cfg",
    detail: "Execute autoexec.cfg automatically after game startup.",
  },
];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function splitWrapper(raw: string): { wrapper: string | null; args: string } {
  const match = raw.match(/^(.*?\S*%command%\S*)(?:\s+(.*))?$/i);
  if (!match) {
    return { wrapper: null, args: raw.trim() };
  }
  return { wrapper: match[1].trim(), args: (match[2] ?? "").trim() };
}

export function hasLaunchToken(raw: string, token: string): boolean {
  const { args } = splitWrapper(raw);
  const pattern = new RegExp(`(?:^|\\s|;)${escapeRegex(token)}(?=$|\\s|;)`, "i");
  return pattern.test(args);
}

export function toggleLaunchToken(raw: string, token: string): string {
  const { wrapper, args } = splitWrapper(raw);
  const pattern = new RegExp(`(?:^|\\s+)${escapeRegex(token)}(?=$|\\s+)`, "gi");
  let nextArgs: string;
  if (hasLaunchToken(raw, token)) {
    nextArgs = args.replace(pattern, " ").replace(/\s+/g, " ").trim();
  } else {
    nextArgs = args ? `${args} ${token}` : token;
  }
  if (!wrapper) return nextArgs;
  return nextArgs ? `${wrapper} ${nextArgs}` : wrapper;
}

const DEADLOCK_FORBIDDEN_FLAGS = new Set(["-autoconfig", "-default", "+quit"]);

/** Tokens `sanitize_deadlock_launch_options` drops on save. */
export function deadlockForbiddenTokens(raw: string): string[] {
  const { args } = splitWrapper(raw);
  if (!args) return [];
  const found = new Set<string>();
  const words = args.split(/[\s;]+/).filter(Boolean);
  for (const word of words) {
    const clean = word.replace(/^['"]+|['"]+$/g, "").toLowerCase();
    if (DEADLOCK_FORBIDDEN_FLAGS.has(clean) || clean.includes("%command%")) {
      found.add(clean);
    }
  }
  return [...found];
}

const DEADLOCK_KEY_CODES = [
  ...Array.from({ length: 26 }, (_, i) => `Key${String.fromCharCode(65 + i)}`),
  ...Array.from({ length: 10 }, (_, i) => `Digit${i}`),
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`),
  ...Array.from({ length: 5 }, (_, i) => `Mouse${i}`),
  "Space",
  "ShiftLeft",
  "ControlLeft",
  "AltLeft",
  "Tab",
  "Enter",
  "Escape",
];

const DEADLOCK_COMPLETION_ENTRIES: CompletionEntry[] = [
  { label: "alias", type: "function", detail: "Source 2 command" },
  { label: "bind", type: "function", detail: "Source 2 command" },
  { label: "unbind", type: "function", detail: "Source 2 command" },
  { label: "unbindall", type: "function", detail: "Source 2 command" },
  { label: "exec", type: "function", detail: "Source 2 command" },
  { label: "echo", type: "function", detail: "Source 2 command" },
  { label: "fps_max", type: "variable", detail: "Maximum frame rate (0 = uncapped)" },
  { label: "fps_max_ui", type: "variable", detail: "Menu frame rate cap" },
  { label: "sensitivity", type: "variable", detail: "Mouse sensitivity" },
  { label: "volume", type: "variable", detail: "Master game volume (0..1)" },
  { label: "citadel_crosshair_pip_gap", type: "variable", detail: "Crosshair pip gap" },
  {
    label: "citadel_hud_objective_health_enabled",
    type: "variable",
    detail: "Show objective health bars",
  },
  { label: "citadel_minimap_draw_fow", type: "variable", detail: "Draw minimap fog of war" },
  { label: "cq_netgraph", type: "variable", detail: "Show network quality graph" },
  { label: "r_fullscreen_gamma", type: "variable", detail: "Fullscreen gamma" },
  { label: "snd_mixahead", type: "variable", detail: "Audio mixahead buffer" },
];

export const DEADLOCK_COMPLETION_CATALOG: CompletionCatalog = {
  commands: DEADLOCK_COMPLETION_ENTRIES,
  keys: [
    ...new Set([
      ...DEADLOCK_KEY_CODES.flatMap((code) => sourceKeyFromCode(code) ?? []),
      "mwheelup",
      "mwheeldown",
    ]),
  ].map((label) => ({ label, type: "constant", detail: "Deadlock key" })),
  arguments: {},
};

export function lintDeadlockCfgFiles(files: readonly DeadlockCfgFile[]): LintBundleResult {
  const result = lint(
    files.map((file) => ({ path: file.path, text: file.text })),
    { game: "deadlock", trust: "self", bundleRelativeExec: true },
  );
  return {
    ok: result.ok,
    findings: result.findings.map((finding) => ({
      ruleId: finding.ruleId,
      tier: finding.tier,
      message: finding.message,
      file: finding.file,
      line: finding.line,
      col: finding.col,
      from: finding.from,
      to: finding.to,
      category: finding.category,
      via: finding.via,
      advisory: finding.advisory === true,
    })),
  };
}

export function normalizeNewDeadlockCfgName(raw: string): string {
  const cleaned = raw.trim().replaceAll("\\", "/").replace(/^\/+/, "");
  if (!cleaned) return "";
  return cleaned.toLowerCase().endsWith(".cfg") ? cleaned : `${cleaned}.cfg`;
}

export function validateDeadlockCfgPath(
  raw: string,
  existingPaths: readonly string[] = [],
): string | null {
  const trimmed = raw.trim().replaceAll("\\", "/").replace(/^\/+/, "");
  if (!trimmed) return "Enter a cfg file name.";
  if (trimmed.length > 160 || Array.from(trimmed).some((ch) => ch.charCodeAt(0) < 32)) {
    return "That cfg path contains unsupported characters.";
  }
  const normalized = normalizeNewDeadlockCfgName(trimmed);
  const parts = normalized.split("/");
  if (
    parts.length > 6 ||
    parts.some((seg) => !seg || seg === "." || seg === ".." || seg.includes(":"))
  ) {
    return "Use a relative cfg path without '..', ':' or hidden segments.";
  }
  if (parts.some((seg) => seg.startsWith("."))) {
    return "Cfg folder and file names cannot start with '.'.";
  }
  const rawLeaf = parts[parts.length - 1].toLowerCase();
  const trimmedLeaf = trimmed.split("/").pop()?.toLowerCase() ?? "";
  if (
    rawLeaf.startsWith("citadel_") ||
    rawLeaf.includes(".vcfg") ||
    trimmedLeaf.includes(".vcfg") ||
    trimmedLeaf === "video.txt"
  ) {
    return "Valve's citadel_*.cfg, *.vcfg, and video.txt files are protected and cannot be overwritten.";
  }
  if (existingPaths.some((p) => p.toLowerCase() === normalized.toLowerCase())) {
    return `${normalized} already exists in this profile.`;
  }
  return null;
}

export function deadlockModSourceLabel(source: DeadlockModSource): string {
  switch (source.kind) {
    case "external":
      return "Captured";
    case "local":
      return `Local (${source.fileName})`;
    case "gameBanana":
      return "GameBanana";
    case "hitsoundPack":
    case "hpBarPack":
    case "perfMod":
      return "Built by execs";
  }
}

export function formatDeadlockBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDeadlockModMeta(mod: DeadlockModView): string {
  const parts: string[] = [];
  if (mod.version) parts.push(`v${mod.version.replace(/^v/i, "")}`);
  if (mod.author) parts.push(`by ${mod.author}`);
  parts.push(`${mod.filesCount} ${mod.filesCount === 1 ? "file" : "files"}`);
  parts.push(formatDeadlockBytes(mod.bytes));
  return parts.join(" · ");
}

export function gameInfoModeLabel(mode: DeadlockGameInfoMode): string {
  return mode === "custom" ? "Custom (captured)" : "Stock (managed)";
}

/** Move `modId` by `delta` (`-1` = higher priority / earlier slot, `+1` = lower priority). */
export function moveModId(ids: readonly string[], modId: string, delta: -1 | 1): string[] {
  const index = ids.indexOf(modId);
  const target = index + delta;
  if (index === -1 || target < 0 || target >= ids.length) return [...ids];
  const next = [...ids];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/** Adapt installed Deadlock GameBanana mods into `ModRecord` shape for `GameBananaBrowser`. */
export function deadlockModAsBrowseRecord(mod: DeadlockModView): ModRecord {
  const source: ModRecord["source"] =
    mod.source.kind === "gameBanana"
      ? { kind: "gamebanana", id: mod.source.id, url: mod.source.pageUrl }
      : { kind: "external" };
  return {
    id: mod.id,
    name: mod.name,
    source,
    pack: mod.pakName ?? mod.originalName,
    files: mod.filesCount,
    bytes: mod.bytes,
    installedAt: new Date(mod.installedAt * 1000).toISOString(),
    inactivePack: mod.enabled ? undefined : mod.originalName,
  };
}

/** Collect installed GameBanana file IDs keyed by `${section}:${modId}`. */
export function deadlockInstalledFileIds(
  mods: readonly DeadlockModView[],
): Map<string, Set<number>> {
  const byMod = new Map<string, Set<number>>();
  for (const mod of mods) {
    if (mod.source.kind !== "gameBanana") continue;
    const key = `${mod.source.section}:${mod.source.id}`;
    let set = byMod.get(key);
    if (!set) {
      set = new Set<number>();
      byMod.set(key, set);
    }
    set.add(mod.source.fileId);
  }
  return byMod;
}

/** The notice for what was found in the game folder and kept, or null when there was nothing. */
export function keptMessage(result: unknown): string | null {
  const { keptMods, keptEdits } = (result ?? {}) as Pick<DeadlockLibrary, "keptMods" | "keptEdits">;
  const told = [keptMods && keptModsText(keptMods), keptEdits && keptEditsText(keptEdits)];
  return told.filter(Boolean).join(". ") || null;
}

function keptModsText(kept: DeadlockKeptMods): string {
  if (kept.count === 0) return `Saved your existing setup as ${kept.profileName}`;
  const mods = kept.count === 1 ? "mod" : "mods";
  return kept.newProfile
    ? `Saved ${kept.count} existing ${mods} as ${kept.profileName}`
    : `Added ${kept.count} ${mods} from the game folder to ${kept.profileName}`;
}

function keptEditsText({ files, profileName }: DeadlockKeptEdits): string | null {
  if (files.length === 0) return null;
  const names = files.length > 2 ? `${files.length} files` : files.join(" and ");
  return `Saved your edits to ${names} in ${profileName}`;
}
