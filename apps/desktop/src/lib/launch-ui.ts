export type SteamWriteStatus =
  "written" | "steam_open" | "no_account" | "write_failed" | "not_requested";

/**
 * TF2-relevant options documented by comfig, Steam Support, and the Valve
 * Developer Community. Keep the guided list focused on options a player can
 * reasonably choose; the launch string remains available for other flags.
 * https://docs.comfig.app/latest/customization/launch_options/
 * https://help.steampowered.com/en/faqs/view/7D01-D2DD-D75E-2955
 * https://developer.valvesoftware.com/wiki/Command_line_options
 */
export const LAUNCH_PRESETS = [
  {
    id: "novid",
    label: "Skip intro",
    token: "-novid",
    kind: "flag",
    detail: "Skip the Valve startup video.",
  },
  {
    id: "nojoy",
    label: "No joystick",
    token: "-nojoy",
    kind: "flag",
    detail: "Do not initialize Source joystick support.",
  },
  {
    id: "nosteamcontroller",
    label: "No Steam controller",
    token: "-nosteamcontroller",
    kind: "flag",
    detail: "Skip Source's controller system; Steam Input remains available.",
  },
  {
    id: "nohltv",
    label: "No SourceTV",
    token: "-nohltv",
    kind: "flag",
    detail: "Do not host SourceTV locally.",
  },
  {
    id: "particles",
    label: "Fewer beams",
    token: "-particles 1",
    kind: "flag",
    detail: "Use the minimum beam allocation documented by comfig.",
  },
  {
    id: "console",
    label: "Console",
    token: "-console",
    kind: "flag",
    detail: "Show the console when TF2 starts.",
  },
  {
    id: "nostartupsound",
    label: "No menu music",
    token: "-nostartupsound",
    kind: "flag",
    detail: "Skip main menu music at startup.",
  },
  {
    id: "freq",
    label: "Refresh rate",
    token: "-freq",
    kind: "refresh",
    detail: "Force a refresh rate only if TF2 detects it incorrectly.",
  },
  {
    id: "resolution",
    label: "Resolution",
    token: "-w",
    kind: "resolution",
    detail: "Force a width and height; prefer TF2 Video settings when they work.",
  },
  {
    id: "windowed",
    label: "Windowed",
    token: "-windowed",
    kind: "flag",
    detail: "Start in a window. May override the video mode selected in TF2.",
  },
  {
    id: "fullscreen",
    label: "Fullscreen",
    token: "-fullscreen",
    kind: "flag",
    detail: "Start fullscreen. May override the video mode selected in TF2.",
  },
  {
    id: "noborder",
    label: "Borderless",
    token: "-noborder",
    kind: "flag",
    detail: "Remove the window border; use with windowed mode.",
  },
  {
    id: "no_texture_stream",
    label: "No texture streaming",
    token: "-no_texture_stream",
    kind: "flag",
    detail: "For systems with fast texture access and enough video memory.",
  },
  {
    id: "audiolanguage",
    label: "English voices",
    token: "-audiolanguage english",
    kind: "flag",
    detail: "Use English voice audio while keeping another game language.",
  },
  {
    id: "vulkan",
    label: "Vulkan",
    token: "-vulkan",
    kind: "flag",
    detail: "Windows: run TF2 through DXVK. Performance depends on GPU and driver.",
  },
  {
    id: "displayindex",
    label: "Monitor",
    token: "-displayindex",
    kind: "displayindex",
    detail: "Linux/macOS: choose a monitor by index; 0 is the primary display.",
  },
  {
    id: "nouserclip",
    label: "Software clipping",
    token: "-nouserclip",
    kind: "flag",
    detail: "Use software clipping; performance varies by CPU and GPU.",
  },
  {
    id: "small",
    label: "Small resolutions",
    token: "-small",
    kind: "flag",
    detail: "Permit compact video modes such as 640 × 360.",
  },
  {
    id: "dev",
    label: "Developer messages",
    token: "-dev",
    kind: "flag",
    detail: "Show extra console messages during debugging.",
  },
  {
    id: "condebug",
    label: "Console log",
    token: "-condebug",
    kind: "flag",
    detail: "Write console output to tf/console.log.",
  },
  {
    id: "conclearlog",
    label: "Clear console log",
    token: "-conclearlog",
    kind: "flag",
    detail: "Clear tf/console.log at startup; requires -condebug.",
  },
] as const;

export type LaunchPreset = (typeof LAUNCH_PRESETS)[number];
export type LaunchPresetId = LaunchPreset["id"];
export type LaunchPresetValues = {
  refresh: string;
  width: string;
  height: string;
  displayIndex?: string;
};

const REMEMBERED_DISPLAY = "TF2 remembers this display mode. Change it back in its Video settings.";

/**
 * Options TF2 saves into its own settings (the video mode in the registry or
 * `videoconfig`, `con_enable` in config.cfg), so they keep applying after the
 * option is removed or a profile without it is installed.
 */
export const REMEMBERED_LAUNCH_PRESETS: Partial<Record<LaunchPresetId, string>> = {
  resolution: "TF2 remembers this resolution. Change it back in its Video settings.",
  windowed: REMEMBERED_DISPLAY,
  fullscreen: REMEMBERED_DISPLAY,
  noborder: REMEMBERED_DISPLAY,
  console: "TF2 keeps the console on. Turn it off in its Advanced options.",
};

/** Shown before More is chosen; the rest only while in use. */
const COMMON_LAUNCH_PRESETS: ReadonlySet<string> = new Set<LaunchPresetId>([
  "novid",
  "nojoy",
  "nosteamcontroller",
  "nohltv",
  "particles",
  "console",
  "nostartupsound",
  "windowed",
  "fullscreen",
  "noborder",
  "audiolanguage",
  "vulkan",
]);

/** An option the page offers, of either game. */
export type LaunchOption = Pick<LaunchPreset, "kind"> & {
  id: string;
  label: string;
  token: string;
  detail: string;
};

/** What the page needs to know about the game whose options these are. */
export type LaunchGame = {
  name: string;
  /** Its name in the Steam Library. */
  title: string;
  options: readonly LaunchOption[];
  /** The ones shown at first; all of them without it. */
  common?: ReadonlySet<string>;
  present: (raw: string, option: LaunchOption) => boolean;
  conflict: (raw: string, option: LaunchOption) => string | null;
  /** What the game keeps after an option is removed, by its id. */
  remembered: Readonly<Partial<Record<string, string>>>;
  /** Tokens that saving removes. */
  forbidden: (raw: string) => string[];
  /** Added where Steam is open: how launching the game deals with that. */
  steamOpen: string;
};

export const TF2_LAUNCH: LaunchGame = {
  name: "TF2",
  title: "Team Fortress 2",
  options: LAUNCH_PRESETS,
  common: COMMON_LAUNCH_PRESETS,
  present: launchPresetPresent,
  conflict: launchPresetConflict,
  remembered: REMEMBERED_LAUNCH_PRESETS,
  forbidden: forbiddenLaunchTokens,
  steamOpen: ", or press Launch TF2",
};

export function searchLaunchPresets(query: string, game = TF2_LAUNCH): LaunchOption[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return game.options.filter((preset) => {
    const haystack = `${preset.label} ${preset.token} ${preset.detail}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

export function launchPresetPresent(raw: string, preset: LaunchOption): boolean {
  const groups = launchOptionGroups(raw);
  if (!groups) return false;
  const tokens = groups.map((group) => group.text.split(/\s+/, 1)[0].toLowerCase());
  if (preset.kind === "resolution")
    return ["-w", "-h", "-width", "-height"].some((token) => tokens.includes(token));
  if (preset.kind === "refresh")
    return ["-freq", "-refresh", "-refreshrate"].some((token) => tokens.includes(token));
  if (preset.id === "windowed")
    return ["-windowed", "-window", "-sw", "-startwindowed"].some((token) =>
      tokens.includes(token),
    );
  if (preset.id === "fullscreen")
    return ["-fullscreen", "-full"].some((token) => tokens.includes(token));
  return tokens.includes(preset.token.split(" ", 1)[0].toLowerCase());
}

export function launchPresetConflict(raw: string, preset: LaunchOption): string | null {
  const tokens = launchOptionGroups(raw)?.map((group) =>
    group.text.split(/\s+/, 1)[0].toLowerCase(),
  );
  if (!tokens) return null;
  if (preset.id === "windowed" && ["-fullscreen", "-full"].some((token) => tokens.includes(token)))
    return "-fullscreen";
  if (
    preset.id === "fullscreen" &&
    ["-windowed", "-window", "-sw", "-startwindowed"].some((token) => tokens.includes(token))
  )
    return "-windowed";
  return null;
}

/** Only known options and bounded decimal values can enter the guided composer. */
export function buildLaunchPreset(
  preset: LaunchOption,
  values: LaunchPresetValues,
  allowSmall = false,
): string | null {
  if (preset.kind === "flag") return preset.token;
  const decimal = (raw: string, min: number, max: number) => {
    if (!/^[0-9]{1,5}$/.test(raw)) return null;
    const value = Number(raw);
    return value >= min && value <= max ? String(value) : null;
  };
  if (preset.kind === "refresh") {
    const refresh = decimal(values.refresh, 30, 1000);
    return refresh === null ? null : `-freq ${refresh}`;
  }
  if (preset.kind === "displayindex") {
    const index = decimal(values.displayIndex ?? "", 0, 16);
    return index === null ? null : `-displayindex ${index}`;
  }
  const width = decimal(values.width, 640, 16384);
  const height = decimal(values.height, allowSmall ? 360 : 480, 16384);
  return width === null || height === null ? null : `-w ${width} -h ${height}`;
}

/** The official mastercomfig set new and wizard profiles start from. */
export function recommendedLaunchOptions(): string {
  return "-novid -nojoy -nosteamcontroller -nohltv -particles 1";
}

/**
 * TF2 arguments a profile must never store (docs/ARCHITECTURE.md). The backend
 * strips these on save; the pane flags them as you type so the textarea never
 * changes under the user without an explanation. Before `%command%`, words are
 * a wrapper (`gamemoderun`, `mangohud`, environment variables) and are kept.
 */
export const FORBIDDEN_LAUNCH_TOKENS = [
  "-autoconfig",
  "-default",
  "-dxlevel",
  "+quit",
  "gamemoderun",
  "%command%",
] as const;

export type ForbiddenLaunchToken = (typeof FORBIDDEN_LAUNCH_TOKENS)[number];

type LaunchWord = { start: number; end: number; value: string };

/** Preserve source ranges and quoted arguments; these are editing aids, not a shell parser. */
function launchWords(raw: string): { words: LaunchWord[]; simple: boolean } {
  const words: LaunchWord[] = [];
  let quote: string | null = null;
  let escaped = false;
  let start = -1;
  let value = "";
  let simple = true;
  function push(end: number) {
    if (start >= 0) words.push({ start, end, value });
    start = -1;
    value = "";
  }
  for (let i = 0; i < raw.length; i++) {
    const character = raw[i];
    if (!quote && /\s/.test(character)) {
      push(i);
      escaped = false;
      continue;
    }
    if (!quote && character === ";") simple = false;
    if (start < 0) start = i;
    if ((character === '"' || character === "'") && !escaped) {
      if (quote === character) quote = null;
      else if (!quote) quote = character;
      else value += character;
      escaped = false;
      continue;
    }
    value += character;
    escaped = character === "\\" && !escaped;
  }
  push(raw.length);
  return { words, simple: simple && !quote };
}

/**
 * The Steam wrapper at the start of a launch string: everything through the
 * first `%command%` word, such as `gamemoderun %command%` or
 * `LD_PRELOAD="" %command%`. Steam passes only the words after it to TF2.
 * `null` when there is no `%command%`, so the whole string is TF2 arguments.
 */
export function steamWrapperPrefix(raw: string): string | null {
  const { words } = launchWords(raw);
  const wrapper = words.find((word) => raw.slice(word.start, word.end).includes("%command%"));
  if (wrapper) return raw.slice(0, wrapper.end);
  return raw.includes("%command%") ? raw : null;
}

/** The words Steam passes to TF2: everything after a `%command%` wrapper. */
export function tf2LaunchArguments(raw: string): string[] {
  const offset = steamWrapperPrefix(raw)?.length ?? 0;
  return launchWords(raw.slice(offset)).words.map((word) => word.value);
}

export type LaunchOptionGroup = { start: number; end: number; text: string };

/** Removing one option also removes its values, while preserving every other byte. */
export function launchOptionGroups(raw: string): LaunchOptionGroup[] | null {
  // A wrapper is not a TF2 option; only the arguments after it form groups.
  const offset = steamWrapperPrefix(raw)?.length ?? 0;
  const { words, simple } = launchWords(raw.slice(offset));
  if (!simple) return null;
  const groups: LaunchOptionGroup[] = [];
  for (const word of words) {
    const option = /^[-+][a-z_]/i.test(word.value);
    // A quoted option-looking word can be either a flag or argument data.
    // Keep that ambiguity in the raw editor rather than guessing a removal span.
    if (option && !/^[-+]/.test(raw.slice(offset + word.start, offset + word.end))) return null;
    if (groups.length === 0 && !option) return null;
    if (option) {
      groups.push({ start: offset + word.start, end: offset + word.end, text: "" });
    } else groups[groups.length - 1].end = offset + word.end;
  }
  return groups.map((group) => ({ ...group, text: raw.slice(group.start, group.end) }));
}

/** Appending must not rewrite the spelling, quotes or whitespace already entered. */
export function appendLaunchOption(raw: string, option: string): string {
  const next = option.trim();
  if (!next) return raw;
  return `${raw}${raw && !/\s$/.test(raw) ? " " : ""}${next}`;
}

export function removeLaunchOption(raw: string, group: LaunchOptionGroup): string {
  // Refuse a stale chip after its underlying launch string changed.
  if (raw.slice(group.start, group.end) !== group.text) return raw;
  const before = raw.slice(0, group.start);
  const after = raw.slice(group.end);
  return before && after ? before + after.replace(/^\s+/, "") : (before || after).trim();
}

/** Takes an option out everywhere it stands. */
export function removeLaunchPreset(raw: string, preset: LaunchOption, game = TF2_LAUNCH): string {
  return removeGroups(raw, (text) => game.present(text, preset));
}

/** Adds an option in place of the ones it can't be used with. */
export function addLaunchPreset(
  raw: string,
  preset: LaunchOption,
  option: string,
  game = TF2_LAUNCH,
): string {
  return appendLaunchOption(
    removeGroups(raw, (text) => game.conflict(text, preset) !== null),
    option,
  );
}

export function removeGroups(raw: string, matches: (text: string) => boolean): string {
  const group = launchOptionGroups(raw)?.find(({ text }) => matches(text));
  if (!group) return raw;
  const rest = removeLaunchOption(raw, group);
  return rest === raw ? raw : removeGroups(rest, matches);
}

/** What the player gave this option in `raw`, such as "144 Hz"; null for a plain one. */
export function launchPresetValue(
  raw: string,
  preset: LaunchOption,
  game = TF2_LAUNCH,
): string | null {
  const texts = (launchOptionGroups(raw) ?? [])
    .map(({ text }) => text)
    .filter((text) => game.present(text, preset));
  const given = (text = "") => text.split(/\s+/).slice(1).join(" ");
  if (preset.kind === "resolution") {
    const width = given(texts.find((text) => /^-w/i.test(text)));
    const height = given(texts.find((text) => /^-h/i.test(text)));
    return width || height ? `${width || "?"} × ${height || "?"}` : null;
  }
  const value = texts.map(given).find(Boolean);
  if (!value || value === given(preset.token)) return null;
  return preset.kind === "refresh" ? `${value} Hz` : value;
}

/**
 * Forbidden tokens present in `options`, in the order they are listed above.
 * `-dxlevel` matches its value argument too, and the match is case-insensitive
 * because Steam's own launch strings are.
 */
export function forbiddenLaunchTokens(options: string): ForbiddenLaunchToken[] {
  const lowered = options.slice(steamWrapperPrefix(options)?.length ?? 0).toLowerCase();
  const words = launchWords(lowered).words.flatMap((word) =>
    word.value
      .replace(/\\(?=["'])/g, "")
      .replace(/["']/g, "")
      .split(/[;\s]+/),
  );
  return FORBIDDEN_LAUNCH_TOKENS.filter((token) =>
    token === "%command%"
      ? words.some((word) => word.includes(token))
      : token === "-dxlevel"
        ? words.some((word) => word.startsWith(token))
        : words.includes(token),
  );
}

/** What the backend actually removed, comparing the sent and echoed strings. */
export function strippedLaunchTokens(sent: string, saved: string, game = TF2_LAUNCH): string[] {
  const kept = new Set(game.forbidden(saved));
  return game.forbidden(sent).filter((token) => !kept.has(token));
}

export function forbiddenLaunchNotice(tokens: string[]): string {
  if (tokens.length === 0) {
    return "";
  }
  return `${tokens.join(", ")} will be removed on save.`;
}

export function strippedLaunchNotice(tokens: string[]): string {
  if (tokens.length === 0) {
    return "";
  }
  return `Removed on save: ${tokens.join(", ")}.`;
}

/** The launch-time comparison of profile and Steam launch options. */
export type LaunchSync = {
  steamOptions: string | null;
  inSync: boolean;
  steamRunning: boolean;
  reviewToken?: string | null;
};

/**
 * What Launch TF2 does about Steam's launch options. Steam has to be closed to
 * write them, so a running Steam needs the player's consent before it closes.
 */
export type LaunchSyncAction = "launch" | "write-then-launch" | "ask";

export function launchSyncAction(sync: LaunchSync | null): LaunchSyncAction {
  if (!sync || sync.inSync || sync.steamOptions === null) {
    return "launch";
  }
  return "ask";
}

/** Header flag for a profile whose launch options are not in Steam yet. */
export function launchSyncWarning(sync: LaunchSync | null): string | null {
  return launchSyncAction(sync) === "launch" ? null : "Steam has different launch options";
}

/**
 * Where the Launch pane's options stand. "in-steam" comes only from the backend:
 * its read of Steam's saved copy, or a confirmed write. Copying to the
 * clipboard never changes this.
 */
export type LaunchSteamState =
  | "unsaved"
  | "in-steam"
  | "steam-open"
  | "steam-closed"
  | "write-failed"
  | "no-account"
  | "unknown";

export type LaunchSteamSync = LaunchSync & { profileOptions: string };

export function launchSteamState(
  value: string,
  saved: string,
  sync: LaunchSteamSync | null,
  steamWrite: SteamWriteStatus | null,
): LaunchSteamState {
  if (value !== saved) return "unsaved";
  // The comparison describes one profile string; a stale one says nothing.
  if (sync && sync.profileOptions === saved) {
    if (sync.steamOptions === null) return "no-account";
    if (sync.inSync) return "in-steam";
    if (steamWrite === "write_failed") return "write-failed";
    return sync.steamRunning ? "steam-open" : "steam-closed";
  }
  switch (steamWrite) {
    case "written":
      return "in-steam";
    case "steam_open":
      return "steam-open";
    case "no_account":
      return "no-account";
    case "write_failed":
      return "write-failed";
    default:
      return "unknown";
  }
}

export function launchSteamCopy(
  state: LaunchSteamState,
  running: boolean,
  game = TF2_LAUNCH,
): string {
  switch (state) {
    case "unsaved":
      return running ? `Saves after ${game.name} closes.` : "Saving…";
    case "in-steam":
      return "In Steam";
    case "steam-open":
      return `Steam has different options. Close it to replace them${game.steamOpen}.`;
    case "steam-closed":
      return "Steam has different options.";
    case "write-failed":
      return "Steam could not be updated. Try again, or paste them into Steam yourself.";
    case "no-account":
      return "No Steam account found. Paste them into Steam yourself.";
    case "unknown":
      return "Steam's options have not been checked yet.";
  }
}
