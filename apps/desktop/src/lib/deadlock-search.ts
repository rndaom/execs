import {
  DEADLOCK_BIND_ACTIONS,
  DEADLOCK_BIND_GROUPS,
  DEADLOCK_QUICK_CAST_SLOTS,
} from "./deadlock-binds-ui";
import { CROSSHAIR_SETTINGS } from "./deadlock-crosshair-ui";
import { CAMERA_SETTINGS, GAMEPLAY_SETTINGS, GAMEPLAY_WORDS } from "./deadlock-gameplay-ui";
import { HUD_SETTINGS } from "./deadlock-hpbars-ui";
import { GRAPHICS_SETTINGS } from "./deadlock-perf-ui";
import { DEADLOCK_HITSOUND_SLOTS } from "./deadlock-sounds-ui";
import {
  DEADLOCK_LAUNCH_PRESETS,
  DEADLOCK_TAB_GROUPS,
  DEADLOCK_TAB_LABELS,
  type DeadlockTab,
} from "./deadlock-ui";
import {
  foundSettings,
  type SettingEntry,
  type SettingMatch,
  WRITTEN_IN_PLACE,
} from "./settings-search";

type Named = readonly (readonly [name: string, also?: string])[];

function on(tab: DeadlockTab, names: Named, part: string | null = null) {
  return names.map(
    ([name, also = ""]): SettingEntry<DeadlockTab> => ({
      name,
      tab,
      part,
      place: DEADLOCK_TAB_LABELS[tab],
      also,
    }),
  );
}

const plain = (names: readonly string[]): Named => names.map((name) => [name]);

const ENTRIES: readonly SettingEntry<DeadlockTab>[] = [
  ...DEADLOCK_TAB_GROUPS.flat().map((tab) => ({
    name: DEADLOCK_TAB_LABELS[tab],
    tab,
    part: null,
    place: null,
    also: "",
  })),
  { name: "App settings", tab: "app", part: null, place: null, also: "" },
  ...HUD_SETTINGS.flatMap(({ part, name, also }) => on("hud", [[name, also]], part)),
  ...CROSSHAIR_SETTINGS.flatMap(({ part, name, also }) => on("crosshair", [[name, also]], part)),
  ...on(
    "camera",
    CAMERA_SETTINGS.map((name) => [name, GAMEPLAY_WORDS[name]]),
  ),
  ...GRAPHICS_SETTINGS.flatMap(({ part, name, also }) => on("graphics", [[name, also]], part)),
  ...on(
    "gameplay",
    GAMEPLAY_SETTINGS.map((name) => [name, GAMEPLAY_WORDS[name]]),
  ),
  ...DEADLOCK_BIND_ACTIONS.map(({ label, group }): SettingEntry<DeadlockTab> => {
    const title = DEADLOCK_BIND_GROUPS.find(({ id }) => id === group)?.title ?? "";
    return { name: label, tab: "binds", part: group, place: `Binds, ${title}`, also: "key" };
  }),
  ...on(
    "binds",
    plain([...DEADLOCK_QUICK_CAST_SLOTS.map(({ label }) => label), "Alternate cast"]),
    "casting",
  ),
  ...on("binds", [["Custom commands"]], "custom"),
  ...on(
    "sounds",
    plain([...DEADLOCK_HITSOUND_SLOTS.map(({ label }) => label), "Preview"]),
    "sounds",
  ),
  ...on("sounds", [["Sound library"]], "library"),
  ...on("sounds", [["Sound mods"]], "mods"),
  ...on("files", [["gameinfo.gi", "convars search paths"]]),
  ...on("launch", plain(DEADLOCK_LAUNCH_PRESETS.map(({ label }) => label))),
  // Health checks TF2's folder.
  ...WRITTEN_IN_PLACE.filter(
    ({ tab, names }) => tab === "app" && !names.some(([name]) => name === "Health"),
  ).flatMap(({ names }) =>
    names.map(
      ([name, also = ""]): SettingEntry<DeadlockTab> => ({
        name,
        tab: "app",
        part: null,
        place: "App settings",
        also,
      }),
    ),
  ),
];

/** Deadlock's panels, pages and settings with every word of a search. */
export function searchDeadlock(query: string): SettingMatch<DeadlockTab>[] {
  return foundSettings(query, ENTRIES);
}
