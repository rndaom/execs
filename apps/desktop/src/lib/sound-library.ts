import type {
  ComfigHitsound,
  GameBananaSounds,
  HitSoundMod,
  HitsoundEntry,
  HitsoundKind,
  HitsoundPick,
  PickedHitsound,
} from "./bridge";
import {
  choiceLabel,
  choiceSourceLabel,
  gameBananaId,
  pickForChoice,
  type SoundChoice,
  STOCK_HITSOUND_EFFECTS,
} from "./hitsound-ui";

/** Where a library sound comes from. */
export type SoundSourceId = "own" | "stock" | "gamebanana" | "comfig";

export const SOUND_SOURCE_LABELS: Record<SoundSourceId, string> = {
  own: "Your file",
  stock: "TF2's own",
  gamebanana: "GameBanana",
  comfig: "comfig.app",
};

/** One row of the browsable library, usable in either slot. */
export type SoundLibraryEntry = {
  /** Stable key across sources. */
  id: string;
  label: string;
  /** Its name where `by` says the rest. */
  title?: string;
  source: SoundSourceId;
  /** Shown in place of the source's usual label (a downloaded file says where from). */
  sourceLabel?: string;
  /** Its author, and which version it is when there are several. */
  by?: string;
  /** What the picker installs / auditions for a given slot. */
  choiceFor: (kind: HitsoundKind) => SoundChoice;
  pickFor: (kind: HitsoundKind) => HitsoundPick;
  /** More about it, for its tooltip. */
  meta?: string;
  /** The slot an uploader made it for; either slot still accepts it. */
  madeFor?: HitsoundKind;
  /** Position in its source's own list. */
  order?: number;
};

export type SoundFilter = "all" | "favorites" | "own";

export const SOUND_FILTERS: { id: SoundFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "favorites", label: "Favorites" },
  { id: "own", label: "Yours" },
];

const FAVORITES_KEY = "execs.sounds.favorites";
const PREVIEW_KEY = "execs.sounds.preview";

/** Previews start quieter than TF2 plays them; clips are often loud. */
export const DEFAULT_PREVIEW_VOLUME = 50;

export type SoundPreviewLevel = { volume: number; muted: boolean };

/** The preview level is an app-wide convenience, never part of a profile. */
export function readSoundPreviewLevel(): SoundPreviewLevel {
  try {
    const stored = JSON.parse(window.localStorage.getItem(PREVIEW_KEY) ?? "null");
    const volume = Number(stored?.volume);
    return {
      volume:
        Number.isInteger(volume) && volume >= 0 && volume <= 100 ? volume : DEFAULT_PREVIEW_VOLUME,
      muted: stored?.muted === true,
    };
  } catch {
    return { volume: DEFAULT_PREVIEW_VOLUME, muted: false };
  }
}

export function writeSoundPreviewLevel(level: SoundPreviewLevel) {
  try {
    window.localStorage.setItem(PREVIEW_KEY, JSON.stringify(level));
  } catch {
    // Ignored: remembering the level is a convenience, not a requirement.
  }
}

/** Favorite sounds are an app-wide convenience, never part of a profile. */
export function readSoundFavorites(): Set<string> {
  try {
    const stored = JSON.parse(window.localStorage.getItem(FAVORITES_KEY) ?? "[]");
    return new Set(
      Array.isArray(stored)
        ? stored.filter((id): id is string => typeof id === "string" && id.length <= 200)
        : [],
    );
  } catch {
    return new Set();
  }
}

export function writeSoundFavorites(favorites: ReadonlySet<string>) {
  try {
    window.localStorage.setItem(FAVORITES_KEY, JSON.stringify([...favorites].slice(0, 5000)));
  } catch {
    // Ignored: remembering favorites is a convenience, not a requirement.
  }
}

const SOURCE_ORDER: SoundSourceId[] = ["own", "stock", "gamebanana", "comfig"];

export function stockEntries(): SoundLibraryEntry[] {
  return STOCK_HITSOUND_EFFECTS.map((effect) => ({
    id: `stock:${effect.index}`,
    label: effect.label,
    source: "stock",
    order: effect.index,
    choiceFor: () => ({ kind: "stock", effect: effect.index }),
    pickFor: (kind) => ({ kind: "stock", stem: kind === "hit" ? effect.hit : effect.kill }),
  }));
}

/** Clips longer than this get a note: a hit sound plays on every hit. */
export const LONG_CLIP_MS = 1000;

/** What the player should know about a file they added: conversion and length. */
export function ownEntryMeta(picked: PickedHitsound): string | undefined {
  const { info } = picked;
  const facts = [];
  if (picked.converted) {
    facts.push(`Converted to ${info.bitsPerSample}-bit ${info.sampleRate / 1000} kHz`);
  }
  if (info.durationMs > LONG_CLIP_MS) {
    facts.push(
      `${(info.durationMs / 1000).toFixed(1)} s long; hit sounds usually last under a second`,
    );
  }
  return facts.length ? facts.join(" · ") : undefined;
}

/** The label for where a library sound comes from. */
export function soundSourceLabel(entry: SoundLibraryEntry): string {
  return entry.sourceLabel ?? SOUND_SOURCE_LABELS[entry.source];
}

/** `from` names where a downloaded file came from (GameBanana). */
export function ownEntry(picked: PickedHitsound, from?: string): SoundLibraryEntry {
  return {
    id: `own:${picked.token}`,
    label: picked.name,
    source: "own",
    sourceLabel: from ? `From ${from}` : undefined,
    meta: ownEntryMeta(picked),
    choiceFor: () => ({ kind: "file", picked }),
    pickFor: () => ({ kind: "file", token: picked.token, name: picked.name }),
  };
}

/** One handoff from a GameBanana hit or kill sound card; `key` makes it happen once. */
export type IncomingSounds = GameBananaSounds & { key: number };

/** What a GameBanana handoff added to the library, in plain words. */
export function gameBananaAddedNote(added: GameBananaSounds): string {
  const count = added.sounds.length;
  const parts = [
    count === 1
      ? `Added “${added.title}” from GameBanana.`
      : `Added ${count} sounds from “${added.title}”.`,
  ];
  if (added.skipped > 0)
    parts.push(`${added.skipped} ${added.skipped === 1 ? "file" : "files"} couldn't be used.`);
  if (added.truncated) parts.push("Only the first ones are listed.");
  return parts.join(" ");
}

/** The file a profile has for a slot, also while another sound plays there. */
export function savedEntry(entry: HitsoundEntry): SoundLibraryEntry {
  const choice: SoundChoice = { kind: "installed", entry };
  return {
    id: "saved",
    label: choiceLabel(choice),
    source: "own",
    sourceLabel: choiceSourceLabel(choice),
    choiceFor: () => choice,
    pickFor: (kind) => pickForChoice(kind, choice),
  };
}

/** How the library shows a sound from GameBanana. */
export function gameBananaTile({
  name,
  variant,
  author,
}: {
  name: string;
  variant?: string;
  author: string;
}) {
  return {
    label: variant ? `${name} (${variant})` : name,
    title: name,
    source: "gamebanana" as const,
    by: variant ? `${variant} by ${author}` : author,
    sourceLabel: `${author} on GameBanana`,
  };
}

/** GameBanana's hit and kill sounds for TF2, most downloaded first. */
export function hitSoundEntries(mods: readonly HitSoundMod[]): SoundLibraryEntry[] {
  return mods.map((mod, order) => {
    const tile = gameBananaTile(mod);
    const choice: SoundChoice = {
      kind: "gamebanana",
      file: mod.file,
      path: mod.path,
      name: tile.label,
    };
    return {
      ...tile,
      id: gameBananaId(choice) ?? "",
      madeFor: mod.sound,
      order,
      choiceFor: () => choice,
      pickFor: (kind) => pickForChoice(kind, choice),
    };
  });
}

export function comfigEntries(index: ComfigHitsound[]): SoundLibraryEntry[] {
  return index.map((entry) => ({
    id: `comfig:${entry.hash}`,
    label: entry.name,
    source: "comfig",
    madeFor: entry.kind,
    order: entry.order,
    choiceFor: () => ({ kind: "comfig", hash: entry.hash, name: entry.name }),
    pickFor: () => ({ kind: "comfig", hash: entry.hash, name: entry.name }),
  }));
}

/** Stable across filtering/sorting; duplicate source names get a local ordinal. */
export function soundAccessibleNames(entries: SoundLibraryEntry[]): Map<string, string> {
  const groups = new Map<string, SoundLibraryEntry[]>();
  for (const entry of entries) {
    const key = JSON.stringify([entry.source, entry.label]);
    const group = groups.get(key) ?? [];
    group.push(entry);
    groups.set(key, group);
  }
  const names = new Map<string, string>();
  for (const group of groups.values()) {
    group.forEach((entry, index) => {
      const duplicate = group.length > 1 ? `, sound ${index + 1}` : "";
      names.set(entry.id, `${entry.label} (${soundSourceLabel(entry)}${duplicate})`);
    });
  }
  return names;
}

/**
 * Search and filter. Yours come first, then the game's own, then GameBanana's
 * and comfig.app's made for the slot being chosen, then their others, each in its
 * source's own order.
 */
export function filterSoundLibrary(
  entries: SoundLibraryEntry[],
  query: string,
  options: {
    filter?: SoundFilter;
    favorites?: ReadonlySet<string>;
    /** The slot being chosen. */
    target?: HitsoundKind;
  } = {},
): SoundLibraryEntry[] {
  const { filter = "all", favorites = new Set<string>(), target = "hit" } = options;
  const needle = query.trim().toLowerCase();
  const rank = (entry: SoundLibraryEntry) =>
    SOURCE_ORDER.indexOf(entry.source) +
    (entry.madeFor && entry.madeFor !== target ? SOURCE_ORDER.length : 0);
  return entries
    .filter(
      (entry) =>
        (filter !== "favorites" || favorites.has(entry.id)) &&
        (filter !== "own" || entry.source === "own") &&
        (!needle ||
          entry.label.toLowerCase().includes(needle) ||
          soundSourceLabel(entry).toLowerCase().includes(needle)),
    )
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) ||
        a.label.localeCompare(b.label, undefined, { sensitivity: "base", numeric: true }),
    );
}
