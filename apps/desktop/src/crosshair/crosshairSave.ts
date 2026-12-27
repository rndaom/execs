import type { Api } from "../lib/api";
import type { CrosshairAssetPayload } from "../lib/bridge";
import {
  allCfgLines,
  type CfgLines,
  isLinePart,
  lineParts,
  linesFromParts,
} from "../lib/cfg-lines";
import { parseDesign, renderCrosshairDesign } from "../lib/crosshair-designer";
import { isCrosshairPreset, presetPixels } from "../lib/crosshair-presets";
import {
  CROSSHAIR_CANVAS_SIZE,
  type CrosshairColor,
  type CrosshairDraft,
  type CrosshairLibraryEntry,
  crosshairLibraryDirty,
  EXTERNAL_CROSSHAIR_CHOICE,
  effectiveAssignments,
  isBuiltinCrosshairShape,
  isTf2CrosshairChoice,
} from "../lib/crosshair-ui";
import { LOST, type Parts, type SettingRules } from "../lib/setting";
import type { PreviewPixels } from "./crosshairPixels";

/** A profile's whole crosshair. */
export type CrosshairSetup = {
  draft: CrosshairDraft;
  /** The custom pack draws it. */
  live: boolean;
  /** `cl_crosshair_file` without the pack, which TF2 goes back to when the pack is off. */
  file: string;
  /** `cl_crosshair_scale`. */
  scale: number;
  color: CrosshairColor;
  /** Which of TF2's own settings above the managed cfg has a line for. */
  lines: CfgLines;
};

export type CrosshairApi = Pick<
  Api,
  "applyCrosshairs" | "deactivateCrosshairs" | "removeCrosshairs"
>;

const WEAPON = "weapon:";
const OWN = "own:";

/** The player's own crosshairs; ready-made shapes are drawn again when needed. */
export function ownCrosshairs(draft: Pick<CrosshairDraft, "library">): string[] {
  return Object.keys(draft.library).filter((name) => !isCrosshairPreset(name));
}

/** What can be changed on its own: the main crosshair, one weapon's, one of the player's own. */
export function crosshairParts(setup: CrosshairSetup): Parts {
  const { draft, live, file, scale, color, lines } = setup;
  return {
    ...lineParts(lines),
    shape: draft.shape,
    live,
    file,
    scale,
    color,
    ...(draft.customRgba ? { image: draft.customRgba } : {}),
    ...(draft.design ? { design: draft.design } : {}),
    ...Object.fromEntries(
      Object.entries(effectiveAssignments(draft)).map(([script, name]) => [WEAPON + script, name]),
    ),
    ...Object.fromEntries(ownCrosshairs(draft).map((name) => [OWN + name, draft.library[name]])),
  };
}

function named<T>(parts: Parts, prefix: string): Record<string, T> {
  return Object.fromEntries(
    Object.entries(parts)
      .filter(([name]) => name.startsWith(prefix))
      .map(([name, value]) => [name.slice(prefix.length), value as T]),
  );
}

export function crosshairSetup(parts: Parts): CrosshairSetup {
  return {
    draft: {
      shape: parts.shape as string,
      assignments: named(parts, WEAPON),
      customRgba: (parts.image as number[] | undefined) ?? null,
      color: null,
      library: named<CrosshairLibraryEntry>(parts, OWN),
      design: (parts.design as string | undefined) ?? null,
    },
    live: parts.live as boolean,
    file: parts.file as string,
    scale: parts.scale as number,
    color: parts.color as CrosshairColor,
    lines: linesFromParts(parts),
  };
}

/** `stored` is the picture of a crosshair in the profile's pack. */
export function crosshairRules(stored: (name: string) => PreviewPixels | null): SettingRules {
  return {
    follows: (name) => name === "live" || name === "file" || isLinePart(name),
    // An imported VTF exists only in the pack; designs and pictures can be made again.
    remember: (part, value, from, to) => {
      const entry = value as CrosshairLibraryEntry | undefined;
      if (!part.startsWith(OWN) || !entry || entry.bytes) return value;
      if ((to[part] as CrosshairLibraryEntry | undefined)?.bytes === null) return value;
      const name = part.slice(OWN.length);
      const design = parseDesign(designLibrary((from.design as string | undefined) ?? null)[name]);
      const sprite = stored(name);
      const whole =
        sprite?.width === CROSSHAIR_CANVAS_SIZE && sprite.height === CROSSHAIR_CANVAS_SIZE;
      const bytes = design
        ? Array.from(renderCrosshairDesign(design, null))
        : entry.format === "rgba" && whole
          ? Array.from(sprite.rgba)
          : null;
      return bytes ? { format: "rgba", bytes } : LOST;
    },
    gone: (parts) =>
      [parts.shape as string, ...Object.values(named<string>(parts, WEAPON))].every(
        (name) =>
          isBuiltinCrosshairShape(name) ||
          isTf2CrosshairChoice(name) ||
          isCrosshairPreset(name) ||
          name === EXTERNAL_CROSSHAIR_CHOICE ||
          OWN + name in parts,
      )
        ? null
        : "That crosshair was deleted.",
  };
}

/** The native side refuses anything a cfg couldn't hold. */
function cfgSafe(file: string): string {
  return /^[A-Za-z0-9_\-./]{0,128}$/.test(file) ? file : "";
}

function packFiles(draft: CrosshairDraft) {
  const presets = [...new Set([draft.shape, ...Object.values(draft.assignments)])].filter(
    isCrosshairPreset,
  );
  const own = ownCrosshairs(draft);
  const library: Record<string, CrosshairAssetPayload> = {};
  for (const name of own) {
    // Entries without bytes are already in the pack, which keeps them.
    const { format, bytes } = draft.library[name];
    if (bytes) library[name] = { format, bytes };
  }
  for (const name of presets)
    library[name] = { format: "rgba", bytes: Array.from(presetPixels(name) ?? []) };
  return { library, libraryNames: [...own, ...presets] };
}

/** The pack has to be written, not only TF2's own settings. */
export function crosshairPackChanges(to: CrosshairSetup, from: CrosshairSetup): boolean {
  const pack = ({ draft }: CrosshairSetup) =>
    JSON.stringify([draft.shape, Object.entries(draft.assignments).sort()]);
  return (
    to.live !== from.live ||
    crosshairLibraryDirty(to.draft, from.draft) ||
    (to.live && pack(to) !== pack(from))
  );
}

/** Brings the profile from one setup to another. Runs inside a write. */
export async function writeCrosshair(
  api: CrosshairApi,
  /** Writes TF2's own settings for the crosshair. */
  writeCfg: (setup: CrosshairSetup) => Promise<void>,
  to: CrosshairSetup,
  from: CrosshairSetup,
  {
    rebuild = false,
    keep = false,
  }: {
    rebuild?: boolean;
    /** The pack holds something of the player's that the library doesn't list. */
    keep?: boolean;
  } = {},
): Promise<void> {
  const { draft, color, scale } = to;
  const stock = { file: cfgSafe(to.file), scale };
  const changed = crosshairLibraryDirty(draft, from.draft);
  let file = from.live ? "" : from.file;
  let { lines } = from;
  if (
    rebuild ||
    (to.live && crosshairPackChanges(to, from)) ||
    (changed && (keep || ownCrosshairs(draft).length > 0))
  ) {
    const { library, libraryNames } = packFiles(draft);
    await api.applyCrosshairs(
      draft.shape,
      effectiveAssignments(draft),
      draft.customRgba ?? undefined,
      color,
      library,
      draft.design,
      { scale, stock, libraryNames },
    );
    // The pack also keeps the player's crosshairs while TF2 draws its own.
    if (!to.live) await api.deactivateCrosshairs(stock);
    file = to.live ? "" : to.file;
    lines = allCfgLines("crosshair");
  } else {
    if (from.live && !to.live) {
      await api.deactivateCrosshairs(stock);
      file = to.file;
      lines = allCfgLines("crosshair");
    }
    if (changed) await api.removeCrosshairs();
  }
  const same = scale === from.scale && color.join() === from.color.join();
  const names = (of: CfgLines) => Object.keys(of).sort().join();
  if (!same || file !== (to.live ? "" : to.file) || names(lines) !== names(to.lines))
    await writeCfg(to);
}

export function designLibrary(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value)
      ? value.style
        ? { designed: raw }
        : (Object.fromEntries(
            Object.entries(value).filter(([, text]) => typeof text === "string"),
          ) as Record<string, string>)
      : {};
  } catch {
    return {};
  }
}
