import type { ProfileLibrary } from "./bridge";
import { canWrite } from "./write-gate";

export const SETTINGS_TABS = [
  "home",
  "comfig",
  "binds",
  "gameplay",
  "hud",
  "crosshair",
  "viewmodels",
  "sounds",
  "mods",
  "files",
  "launch",
  "inventory",
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number];

export const SETTINGS_TAB_LABELS: Record<SettingsTab, string> = {
  home: "Home",
  comfig: "Graphics",
  binds: "Binds",
  gameplay: "Gameplay",
  hud: "HUD",
  crosshair: "Crosshair",
  viewmodels: "Weapon",
  sounds: "Sounds",
  mods: "Mods",
  files: "Files",
  launch: "Launch options",
  inventory: "Inventory",
};

/**
 * All settings: what is changed on Home, how TF2 plays, and the profile's files.
 * Home itself is always in the row below.
 */
export const SETTINGS_TAB_GROUPS: readonly (readonly SettingsTab[])[] = [
  ["hud", "crosshair", "viewmodels", "comfig"],
  ["binds", "gameplay", "sounds"],
  ["mods", "files", "launch", "inventory"],
];

/** Settings that are made on Home, in a list beside your own view. */
export type HomePanel = "hud" | "crosshair" | "weapon" | "graphics" | "gameplay";

/** The panels that have a word in the row below, and the tab that opens each. */
export const ROW_PANELS: readonly { id: HomePanel; label: string; tab: SettingsTab }[] = [
  { id: "hud", label: "HUD", tab: "hud" },
  { id: "crosshair", label: "Crosshair", tab: "crosshair" },
  { id: "weapon", label: "Weapon", tab: "viewmodels" },
  { id: "graphics", label: "Graphics", tab: "comfig" },
];

/** The rest open from All settings and from links. */
const HOME_PANELS: readonly { id: HomePanel; tab: SettingsTab }[] = [
  ...ROW_PANELS,
  { id: "gameplay", tab: "gameplay" },
];

/** The panel that opens for a tab, or null for Home itself and pages of their own. */
export function homePanel(tab: SettingsTab): HomePanel | null {
  return HOME_PANELS.find((panel) => panel.tab === tab)?.id ?? null;
}

/** The tab that means Home with this panel open. */
export function homePanelTab(panel: HomePanel | null): SettingsTab {
  return HOME_PANELS.find(({ id }) => id === panel)?.tab ?? "home";
}

/** The pane a tab is shown on: a panel's tab is Home with that panel open. */
export function settingsSurface(tab: SettingsTab): SettingsTab {
  return homePanel(tab) ? "home" : tab;
}

export function showSettingsChrome(library: ProfileLibrary | null): boolean {
  return (
    library?.usable === true &&
    !library.rootMismatch &&
    library.profiles.length > 0 &&
    library.activeProfileId !== null
  );
}

export function canWriteSettings(running: boolean, busy: boolean): boolean {
  return canWrite(running, busy);
}

/** Why a pane's saved settings cannot be copied to other profiles right now. */
export function copySettingsBlocked(
  running: boolean,
  busy: boolean,
  dirty: boolean,
): string | null {
  if (running) return "Close TF2 to copy settings to other profiles.";
  if (dirty) return "Wait for your changes to save, then copy them.";
  if (busy) return "Wait for the current change to finish.";
  return null;
}

/** `window.localStorage`, or null where it is unavailable. */
export function browserStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}
