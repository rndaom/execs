import type { ComfigPreset, ComfigRelease, OfficialAddon, ProfileDetail } from "./bridge";

const ADDON_FILE = /^mastercomfig-addon-(.+)\.vpk$/i;
const BASE_VPK = "mastercomfig-base.vpk";
const CUSTOM_PREFIX = "tf/custom/comfig-custom/";

/** The preset / module-override / addon triple the Graphics panel shows. */
export type ComfigUiState = {
  preset: ComfigPreset;
  modules: Record<string, string>;
  addons: OfficialAddon[];
  supportedLoader?: boolean;
  release?: ComfigRelease | null;
};

export const PREVIEW_COMFIG_STATE: ComfigUiState = {
  preset: "medium",
  modules: { texture_quality: "high" },
  addons: ["no-tutorial"],
};

/**
 * Addon names speak for themselves; only a real side effect gets a line,
 * shared by the Graphics panel, the wizard and the Weapon panel.
 */
export const OFFICIAL_ADDON_DETAILS: Partial<Record<OfficialAddon, string>> = {
  lowmem: "For PCs with little memory.",
  "null-canceling-movement": "Holding both directions moves the way you pressed last.",
  "flat-mouse": "Raw input, no acceleration.",
  "transparent-viewmodels": "Needs DirectX 9 and a HUD that supports it. Turns off anti-aliasing.",
};

/** This official addon is part of a Comfig profile, even before packages are installed. */
export function canUseTransparentViewmodels(layer: ProfileDetail["layer"] | null): boolean {
  return layer === "comfig";
}

export function defaultComfigState(): ComfigUiState {
  return {
    preset: "medium",
    modules: {},
    addons: [],
  };
}

/** Only a strictly newer stable numeric release is an update; unusual tags stay explicit. */
export function comfigUpdateAvailable(installed: string, latest: string): boolean {
  const parse = (value: string) =>
    /^v?\d+\.\d+\.\d+$/.test(value) ? value.replace(/^v/, "").split(".").map(BigInt) : null;
  const current = parse(installed);
  const candidate = parse(latest);
  if (!current || !candidate) return false;
  for (let index = 0; index < 3; index++) {
    if (candidate[index] !== current[index]) return candidate[index] > current[index];
  }
  return false;
}

export type ComfigReleaseView = {
  /** One short line on where this profile's packages stand. */
  status: string;
  /** The one thing that helps right now, when there is something to get. */
  action: { label: string } | null;
};

/** The profile's mastercomfig release against the latest one, which is null until it is known. */
export function comfigReleaseView({
  installed,
  packagesInstalled,
  latest,
  error,
}: {
  installed: string | null;
  packagesInstalled: boolean;
  latest: string | null;
  error: string | null;
}): ComfigReleaseView {
  if (!packagesInstalled)
    return { status: error ?? "Its packages are missing.", action: { label: "Install packages" } };
  if (error) return { status: error, action: null };
  if (!latest) return { status: "Checking for updates…", action: null };
  if (!installed)
    return {
      status: "Update before using add-ons.",
      action: { label: `Update to ${latest}` },
    };
  if (installed === latest) return { status: "Up to date.", action: null };
  if (comfigUpdateAvailable(installed, latest))
    return { status: "", action: { label: `Update to ${latest}` } };
  return { status: `The latest release is ${latest}.`, action: null };
}

export function setModuleLevel(
  modules: Record<string, string>,
  id: string,
  level: string,
): Record<string, string> {
  const next = { ...modules };
  if (!level) {
    delete next[id];
  } else {
    next[id] = level;
  }
  return next;
}

export function addonsFromFilePaths(paths: string[]): OfficialAddon[] {
  const found: OfficialAddon[] = [];
  for (const path of paths) {
    const name = path.replace(/\\/g, "/").split("/").pop() ?? "";
    const match = name.match(ADDON_FILE);
    if (!match) {
      continue;
    }
    const id = match[1].toLowerCase();
    if (isOfficialAddon(id) && !found.includes(id)) {
      found.push(id);
    }
  }
  return found;
}

export function hasBaseVpk(paths: string[]): boolean {
  return paths.some((path) => {
    const name = path.replace(/\\/g, "/").split("/").pop() ?? "";
    return name.toLowerCase() === BASE_VPK;
  });
}

export function hasComfigCustom(paths: string[]): boolean {
  return paths.some((path) => path.replace(/\\/g, "/").toLowerCase().startsWith(CUSTOM_PREFIX));
}

export function inferComfigState(detail: ProfileDetail | null): ComfigUiState {
  const state = defaultComfigState();
  if (!detail) {
    return state;
  }
  const paths = detail.files.map((file) => file.path);
  return {
    ...state,
    addons: addonsFromFilePaths(paths),
  };
}

function isOfficialAddon(value: string): value is OfficialAddon {
  return (
    value === "no-footsteps" ||
    value === "no-pyroland" ||
    value === "no-soundscapes" ||
    value === "no-tutorial" ||
    value === "lowmem" ||
    value === "null-canceling-movement" ||
    value === "flat-mouse" ||
    value === "transparent-viewmodels"
  );
}
