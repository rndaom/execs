import { BIND_GROUPS, bindActionById, searchBindActions } from "./binds-ui";
import { COMFIG_MAIN_MODULES, COMFIG_MODULES } from "./comfig-catalog";
import { OFFICIAL_ADDONS } from "./first-run-ui";
import { GAMEPLAY_NAMES, MOUSE_CVARS } from "./gameplay-ui";
import { searchLaunchPresets } from "./launch-ui";
import { SETTINGS_TAB_GROUPS, SETTINGS_TAB_LABELS, type SettingsTab } from "./settings-ui";

/** App settings belongs to execs, not to a profile, but is found the same way. */
export type SettingsPlace = SettingsTab | "app";

export type SettingMatch<Tab extends string = SettingsTab> = {
  name: string;
  /** The panel or page, or App settings, which belongs to execs and not to a profile. */
  tab: Tab | "app";
  /** The tab it is on in that panel or page, or null. */
  part: string | null;
  /** Where it is, or null for the panel or page itself. */
  place: string | null;
};

export type SettingEntry<Tab extends string = SettingsTab> = SettingMatch<Tab> & {
  /** Other words for it, such as its console command. */
  also: string;
};

/**
 * Names that are only written in their panel or page. A test looks each one up
 * there, so a renamed setting can't stay behind here.
 */
export const WRITTEN_IN_PLACE: readonly {
  tab: SettingsPlace;
  file: string;
  part?: string;
  names: readonly (readonly [name: string, also?: string])[];
}[] = [
  {
    tab: "viewmodels",
    file: "scene/panel/WeaponPanel.tsx",
    part: "view",
    names: [
      ["Distance", "viewmodel fov viewmodel_fov"],
      ["Weapons on screen", "hide show viewmodels r_drawviewmodel"],
      ["Size", "minimized small viewmodels tf_use_min_viewmodels"],
      ["Side", "left right hand handed flip viewmodels cl_flipviewmodels"],
      ["Transparent", "invisible viewmodels"],
      ["Bullet tracers", "r_drawtracers_firstperson"],
    ],
  },
  {
    tab: "crosshair",
    file: "scene/panel/CrosshairPanel.tsx",
    names: [["Size", "crosshair cl_crosshair_scale"]],
  },
  {
    tab: "crosshair",
    file: "scene/panel/CrosshairPanel.tsx",
    part: "draw",
    names: [["Draw", "crosshair design"]],
  },
  {
    tab: "crosshair",
    file: "scene/panel/CrosshairPanel.tsx",
    part: "weapons",
    names: [["Per weapon", "crosshair"]],
  },
  { tab: "crosshair", file: "crosshair/ColorPicker.tsx", names: [["Color", "crosshair"]] },
  {
    tab: "sounds",
    file: "sounds/SoundSlot.tsx",
    names: [
      ["Hit sound", "hitsound ding pitch"],
      ["Kill sound", "killsound last hit pitch"],
    ],
  },
  { tab: "sounds", file: "sounds/SoundLibrary.tsx", names: [["Sound library"]] },
  {
    tab: "mods",
    file: "ModsPane.tsx",
    part: "casual",
    names: [["Casual setup", "casual preloader"]],
  },
  {
    tab: "mods",
    file: "components/CasualSetup.tsx",
    part: "casual",
    names: [
      ["Show mods in Casual", "preload on launch material bypass sv_pure"],
      ["From your mods", "particles effects casual"],
    ],
  },
  {
    tab: "app",
    file: "AppSettingsPane.tsx",
    names: [
      ["Version", "update release notes"],
      ["Check for updates on startup", "automatic"],
      ["Reduce motion", "animations"],
      ["Welcome tour"],
      ["Report a bug", "support diagnostics"],
      ["Credits", "notices"],
      ["Uninstall", "remove delete execs"],
    ],
  },
  {
    tab: "app",
    file: "components/StorageUsage.tsx",
    names: [["Storage", "app data folder downloads kept huds"]],
  },
  {
    tab: "app",
    file: "components/InstallHealth.tsx",
    names: [["Health", "problems check"]],
  },
];

/** What the panel or page is called there and in the list. */
export function placeName(tab: SettingsPlace): string {
  return tab === "app" ? "App settings" : SETTINGS_TAB_LABELS[tab];
}

/** Weapon has this as its own setting. */
const ELSEWHERE = "transparent-viewmodels";

const ENTRIES: readonly SettingEntry[] = [
  ...[...SETTINGS_TAB_GROUPS.flat(), "app" as const].map((tab) => ({
    name: placeName(tab),
    tab,
    part: null,
    place: null,
    also: "",
  })),
  ...WRITTEN_IN_PLACE.flatMap(({ tab, part = null, names }) =>
    names.map(([name, also = ""]) => ({ name, tab, part, place: placeName(tab), also })),
  ),
  ...Object.entries(GAMEPLAY_NAMES).map(([cvar, name]) => ({
    name,
    tab: "gameplay" as const,
    part: null,
    place: placeName("gameplay"),
    also: MOUSE_CVARS.some((mouse) => mouse === cvar) ? `${cvar} mouse` : cvar,
  })),
  ...OFFICIAL_ADDONS.filter(({ id }) => id !== ELSEWHERE).map(({ label }) => ({
    name: label,
    tab: "comfig" as const,
    part: "addons",
    place: `${placeName("comfig")}, Add-ons`,
    also: "mastercomfig",
  })),
  ...COMFIG_MODULES.filter(({ id }) => COMFIG_MAIN_MODULES.includes(id)).map(({ label }) => ({
    name: label,
    tab: "comfig" as const,
    part: "quality",
    place: placeName("comfig"),
    also: "mastercomfig",
  })),
];

/** The entries with every word of a search, and what `matched` it already; names that start with it come first. */
export function foundSettings<Tab extends string>(
  query: string,
  entries: readonly SettingEntry<Tab>[],
  matched: readonly SettingMatch<Tab>[] = [],
): SettingMatch<Tab>[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const has = (text: string) => words.every((word) => text.toLowerCase().includes(word));
  const rank = ({ name }: SettingMatch<Tab>) => {
    const text = name.toLowerCase();
    if (text.startsWith(words[0])) return 0;
    return has(text) ? 1 : 2;
  };
  return [...entries.filter(({ name, also }) => has(`${name} ${also}`)), ...matched]
    .map(({ name, tab, part, place }) => ({ name, tab, part, place }))
    .sort((a, b) => rank(a) - rank(b));
}

/** Panels, pages and settings with every word of a search. */
export function searchSettings(query: string): SettingMatch[] {
  const matched: SettingMatch[] = [];
  const binds = searchBindActions(query, () => []);
  for (const { id: part, title, ids } of BIND_GROUPS) {
    for (const id of ids) {
      const name = binds.has(id) ? bindActionById(id)?.label : undefined;
      if (name)
        matched.push({ name, tab: "binds", part, place: `${placeName("binds")}, ${title}` });
    }
  }
  for (const { label } of searchLaunchPresets(query)) {
    matched.push({ name: label, tab: "launch", part: null, place: placeName("launch") });
  }
  return foundSettings(query, ENTRIES, matched);
}
