import type { GameId } from "./game";

export type MotionPreference = "system" | "reduce";

export type AppPreferences = {
  checkForUpdatesOnStartup: boolean;
  motion: MotionPreference;
};

export type AppSettingsPayload = {
  preferences: AppPreferences;
  dataDirectory: string;
  activeGame: GameId;
};

export const DEFAULT_APP_PREFERENCES: AppPreferences = {
  checkForUpdatesOnStartup: true,
  motion: "system",
};

export const APP_SUPPORT_URL = "https://github.com/rndaom/execs/issues/new/choose";
export const APP_RELEASES_URL = "https://github.com/rndaom/execs/releases";
export const APP_NOTICES_URL = "https://github.com/rndaom/execs/blob/main/THIRD_PARTY.md";

/** Which Steam library a game folder is in, short enough for one line. */
export function installPlace(root: string): string {
  const library = root.split(/[\\/]steamapps[\\/]/i)[0];
  const parts = library.split(/[\\/]/).filter(Boolean);
  const last = parts.at(-1) ?? root;
  return /^[a-z]:$/i.test(parts[0] ?? "") && parts.length > 1 ? `${parts[0]} ${last}` : last;
}

export type StorageGroupId =
  "profiles" | "restorePoints" | "downloads" | "retired" | "logs" | "protected" | "other";

export type StorageGroup = {
  id: StorageGroupId;
  bytes: number;
  files: number;
  unreadable: number;
  clearable: boolean;
};

export type StorageReport = {
  groups: StorageGroup[];
  totalBytes: number;
  clearableBytes: number;
  partial: boolean;
};

export type ClearReport = { freedBytes: number; failed: string[] };

const STORAGE_ROWS: readonly {
  id: string;
  label: string;
  detail: string;
  groups: readonly StorageGroupId[];
}[] = [
  { id: "profiles", label: "Profiles", detail: "", groups: ["profiles"] },
  {
    id: "restorePoints",
    label: "Restore points",
    detail: "Saving a new one removes your oldest.",
    groups: ["restorePoints"],
  },
  {
    id: "downloads",
    label: "Downloads",
    detail: "Downloaded again when needed.",
    groups: ["downloads", "retired"],
  },
  {
    id: "other",
    label: "Everything else",
    detail: "Needed to undo changes, and logs.",
    groups: ["protected", "logs", "other"],
  },
];

export function formatStorageBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** The rows of Storage: always the profiles, otherwise only what takes space. */
export function storageRows(report: StorageReport) {
  return STORAGE_ROWS.map(({ groups, ...row }) => {
    const members = report.groups.filter(({ id }) => groups.includes(id));
    return {
      ...row,
      bytes: members.reduce((sum, { bytes }) => sum + bytes, 0),
      unreadable: members.reduce((sum, { unreadable }) => sum + unreadable, 0),
    };
  }).filter(({ id, bytes, unreadable }) => id === "profiles" || bytes > 0 || unreadable > 0);
}

export function clearResultCopy(result: ClearReport): string {
  const freed = `Freed ${formatStorageBytes(result.freedBytes)}.`;
  if (result.failed.length === 0) return freed;
  return `${freed} ${result.failed.length === 1 ? "One item was" : `${result.failed.length} items were`} in use and kept: ${result.failed.join(", ")}. Try again later.`;
}
