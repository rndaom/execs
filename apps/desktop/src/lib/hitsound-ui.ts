import type {
  HitsoundEntry,
  HitsoundKind,
  HitsoundPick,
  HitsoundRecord,
  HitsoundSlotChange,
  PickedHitsound,
} from "./bridge";
import { allCfgLines, type CfgLines, isLinePart, lineParts, linesFromParts } from "./cfg-lines";
import { communityHitsoundLabel } from "./community-hitsounds";
import type { GameplaySettings } from "./gameplay-ui";
import { LOST, type Parts, type SettingRules } from "./setting";

/**
 * The nine built-in effects `tf_dingalingaling_effect` and
 * `tf_dingalingaling_last_effect` index into. Index 0 is the one that reads
 * the customizable file; the others are fixed engine sounds. The stems are
 * the first file each effect plays, for auditioning from the user's VPK.
 */
export const STOCK_HITSOUND_EFFECTS: { index: number; label: string; hit: string; kill: string }[] =
  [
    { index: 0, label: "Default ding", hit: "hitsound", kill: "killsound" },
    { index: 1, label: "Electro", hit: "hitsound_electro1", kill: "killsound_electro" },
    { index: 2, label: "Notes", hit: "hitsound_menu_note1", kill: "killsound_note" },
    { index: 3, label: "Percussion", hit: "hitsound_percussion1", kill: "killsound_percussion" },
    { index: 4, label: "Retro", hit: "hitsound_retro1", kill: "killsound_retro" },
    { index: 5, label: "Space", hit: "hitsound_space", kill: "killsound_space" },
    { index: 6, label: "Beepo", hit: "hitsound_beepo", kill: "killsound_beepo" },
    { index: 7, label: "Vortex", hit: "hitsound_vortex1", kill: "killsound_vortex" },
    { index: 8, label: "Squasher", hit: "hitsound_squasher", kill: "killsound_squasher" },
  ];

export const HITSOUND_CASUAL_COPY =
  "Custom files play on Valve Casual: TF2 exempts these two names from sv_pure.";

/** What one slot should sound like after the next apply. */
export type SoundChoice =
  | { kind: "stock"; effect: number }
  | { kind: "community"; id: string }
  | { kind: "file"; picked: PickedHitsound }
  | { kind: "comfig"; hash: string; name: string }
  | { kind: "gamebanana"; file: number; path: string; name: string }
  /** The custom file already installed in this slot — nothing to re-send. */
  | { kind: "installed"; entry: HitsoundEntry };

/** Gain baked into a custom file, in dB. The engine caps the cvar volume at 1. */
export const BOOST_STEPS = [0, 6, 12] as const;
export type BoostDb = (typeof BOOST_STEPS)[number];

/** How the pitch follows the damage: at 10 damage and at 150. */
export const PITCH_STYLES = [
  { id: "same", label: "Same", pitchMin: 100, pitchMax: 100 },
  { id: "lower", label: "Lower", pitchMin: 130, pitchMax: 70 },
  { id: "higher", label: "Higher", pitchMin: 70, pitchMax: 130 },
] as const;
export type PitchStyleId = (typeof PITCH_STYLES)[number]["id"] | "custom";

export function pitchStyleOf(slot: Pick<SlotDraft, "pitchMin" | "pitchMax">): PitchStyleId {
  return (
    PITCH_STYLES.find(
      ({ pitchMin, pitchMax }) => pitchMin === slot.pitchMin && pitchMax === slot.pitchMax,
    )?.id ?? "custom"
  );
}

export function boostOf(entry: HitsoundEntry | null | undefined): BoostDb {
  const value = entry?.boost ?? 0;
  return BOOST_STEPS.includes(value as BoostDb) ? (value as BoostDb) : 0;
}

export function trimStartOf(entry: HitsoundEntry | null | undefined): number {
  const value = entry?.trimStartMs ?? 0;
  return Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

export function trimEndOf(entry: HitsoundEntry | null | undefined): number | undefined {
  const value = entry?.trimEndMs;
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : undefined;
}

export type SlotDraft = {
  enabled: boolean;
  choice: SoundChoice;
  /** 0–100, the cvar's 0–1 scaled. */
  volume: number;
  boost: BoostDb;
  /** Non-destructive trim start in ms (0 = untrimmed start). */
  trimStartMs?: number;
  /** Non-destructive trim end in ms (`undefined` = untrimmed end). */
  trimEndMs?: number;
  pitchMin: number;
  pitchMax: number;
};

export type SoundsDraft = {
  hit: SlotDraft;
  kill: SlotDraft;
  /** Seconds between hit sounds; 0 plays every damage instance. */
  repeatDelay: number;
  /** The sound cvars the managed cfg has a line for. */
  lines: CfgLines;
};

function stockEffect(index: number): number {
  return Number.isFinite(index) ? Math.min(8, Math.max(0, Math.round(index))) : 0;
}

/**
 * Seed the pane from the installed record plus the managed cvars. A custom
 * file only plays while the effect index is 0, so an installed file with a
 * non-zero effect reads as that effect (the file is dormant).
 */
export function seedSoundsDraft(
  record: HitsoundRecord | null | undefined,
  cvars: GameplaySettings,
  lines: CfgLines = {},
): SoundsDraft {
  const slot = (kind: HitsoundKind): SlotDraft => {
    const entry = kind === "hit" ? (record?.hit ?? null) : (record?.kill ?? null);
    const effect = stockEffect(
      kind === "hit" ? cvars.tf_dingalingaling_effect : cvars.tf_dingalingaling_last_effect,
    );
    const choice: SoundChoice =
      entry && effect === 0 ? { kind: "installed", entry } : { kind: "stock", effect };
    const playing = choice.kind === "installed" ? entry : null;
    return {
      enabled: (kind === "hit" ? cvars.tf_dingalingaling : cvars.tf_dingalingaling_lasthit) === 1,
      choice,
      boost: boostOf(playing),
      trimStartMs: trimStartOf(playing),
      trimEndMs: trimEndOf(playing),
      volume: Math.round(
        (kind === "hit" ? cvars.tf_dingaling_volume : cvars.tf_dingaling_lasthit_volume) * 100,
      ),
      pitchMin:
        kind === "hit" ? cvars.tf_dingaling_pitchmindmg : cvars.tf_dingaling_lasthit_pitchmindmg,
      pitchMax:
        kind === "hit" ? cvars.tf_dingaling_pitchmaxdmg : cvars.tf_dingaling_lasthit_pitchmaxdmg,
    };
  };
  return {
    hit: slot("hit"),
    kill: slot("kill"),
    repeatDelay: cvars.tf_dingalingaling_repeat_delay,
    lines,
  };
}

/** TF2's own volumes are in the same part of the cfg, and nothing here sets them. */
const VOLUMES = ["volume", "snd_musicvolume"];

/** The lines a change writes: all of them, but a volume only where there was one. */
export function soundLines(before: CfgLines): CfgLines {
  return Object.fromEntries(
    Object.entries(allCfgLines("sounds")).filter(
      ([name]) => !VOLUMES.includes(name) || before[name],
    ),
  );
}

/** The managed cvars this draft implies, merged over the rest of the file. */
export function soundsToCvars(draft: SoundsDraft, base: GameplaySettings): GameplaySettings {
  const effectOf = (slot: SlotDraft) => (slot.choice.kind === "stock" ? slot.choice.effect : 0);
  return {
    ...base,
    tf_dingalingaling: draft.hit.enabled ? 1 : 0,
    tf_dingaling_volume: draft.hit.volume / 100,
    tf_dingaling_pitchmindmg: draft.hit.pitchMin,
    tf_dingaling_pitchmaxdmg: draft.hit.pitchMax,
    tf_dingalingaling_effect: effectOf(draft.hit),
    tf_dingalingaling_repeat_delay: draft.repeatDelay,
    tf_dingalingaling_lasthit: draft.kill.enabled ? 1 : 0,
    tf_dingaling_lasthit_volume: draft.kill.volume / 100,
    tf_dingaling_lasthit_pitchmindmg: draft.kill.pitchMin,
    tf_dingaling_lasthit_pitchmaxdmg: draft.kill.pitchMax,
    tf_dingalingaling_last_effect: effectOf(draft.kill),
  };
}

/** What Apply has to do to the pack for one slot. */
export function slotChange(
  kind: HitsoundKind,
  slot: SlotDraft,
  installed: HitsoundEntry | null,
): HitsoundSlotChange {
  const boost = slot.boost;
  const trimStartMs = slot.trimStartMs ?? 0;
  const trimEndMs = slot.trimEndMs;
  const trimFields =
    trimStartMs > 0 || trimEndMs !== undefined
      ? { trimStartMs, ...(trimEndMs !== undefined ? { trimEndMs } : {}) }
      : {};
  switch (slot.choice.kind) {
    case "community":
      return { change: "install", pick: { kind: "community", name: slot.choice.id }, boost };
    case "file":
      return {
        change: "install",
        pick: { kind: "file", token: slot.choice.picked.token, name: slot.choice.picked.name },
        boost,
        ...trimFields,
      };
    case "comfig":
      return {
        change: "install",
        pick: { kind: "comfig", hash: slot.choice.hash, name: slot.choice.name },
        boost,
        ...trimFields,
      };
    case "gamebanana":
      return { change: "install", pick: pickForChoice(kind, slot.choice), boost, ...trimFields };
    case "installed": {
      // Same file, different loudness or trim: the backend re-encodes from the source.
      const unchanged =
        boost === boostOf(installed) &&
        trimStartMs === trimStartOf(installed) &&
        trimEndMs === trimEndOf(installed);
      return unchanged
        ? { change: "keep" }
        : { change: "install", pick: { kind: "installed", slot: kind }, boost, ...trimFields };
    }
    case "stock":
      // A nonzero built-in effect leaves a saved custom WAV dormant. Keep it
      // when unrelated settings change; selecting the default file effect
      // must clear it or the old custom WAV would play instead of TF2's ding.
      return installed && stockEffect(slot.choice.effect) === 0
        ? { change: "clear" }
        : { change: "keep" };
  }
}

/** Whether the pack needs touching at all (cvars are saved regardless). */
export function packChangeNeeded(draft: SoundsDraft, record: HitsoundRecord | null): boolean {
  const hit = slotChange("hit", draft.hit, record?.hit ?? null);
  const kill = slotChange("kill", draft.kill, record?.kill ?? null);
  return hit.change !== "keep" || kill.change !== "keep";
}

/** The installed file as something the library can install again, if its source is still there. */
function sourceOf(
  entry: HitsoundEntry,
  picked: ReadonlyMap<string, PickedHitsound>,
): SoundChoice | null {
  if (entry.source === "comfig" && entry.hash)
    return { kind: "comfig", hash: entry.hash, name: entry.name };
  const [, id, path] = entry.from?.match(/^gamebanana:(\d+):(.+)$/) ?? [];
  if (path) return { kind: "gamebanana", file: Number(id), path, name: entry.name };
  const file = entry.source === "file" && entry.token ? picked.get(entry.token) : undefined;
  return file ? { kind: "file", picked: file } : null;
}

/**
 * What puts a slot back as it was before `change`, or null when that takes a
 * file execs no longer has. `picked` holds the files added since the app started.
 */
export function slotBefore(
  slot: SlotDraft,
  change: HitsoundSlotChange,
  installed: HitsoundEntry | null,
  picked: ReadonlyMap<string, PickedHitsound>,
): SlotDraft | null {
  if (change.change === "keep" || !installed) return slot;
  // Only its boost or trim changes: the source stays with the profile.
  if (change.change === "install" && change.pick.kind === "installed")
    return installed.token || installed.hash || installed.from ? slot : null;
  if (slot.choice.kind !== "installed") return null;
  const choice = sourceOf(installed, picked);
  return choice && { ...slot, choice };
}

/** The library's id of the GameBanana sound a choice is, if it is one. */
export function gameBananaId(choice: SoundChoice): string | null {
  if (choice.kind === "gamebanana") return `gamebanana:${choice.file}:${choice.path}`;
  return choice.kind === "installed" ? (choice.entry.from ?? null) : null;
}

/** The pick to audition for a slot's current choice. */
export function pickForChoice(kind: HitsoundKind, choice: SoundChoice): HitsoundPick {
  switch (choice.kind) {
    case "stock": {
      const effect = STOCK_HITSOUND_EFFECTS[stockEffect(choice.effect)];
      return { kind: "stock", stem: kind === "hit" ? effect.hit : effect.kill };
    }
    case "community":
      return { kind: "community", name: choice.id };
    case "file":
      return { kind: "file", token: choice.picked.token, name: choice.picked.name };
    case "comfig":
      return { kind: "comfig", hash: choice.hash, name: choice.name };
    case "gamebanana":
      return { kind: "gamebanana", file: choice.file, path: choice.path };
    default:
      return { kind: "installed", slot: kind };
  }
}

/** A short, human name for what a slot will play. */
export function choiceLabel(choice: SoundChoice): string {
  switch (choice.kind) {
    case "stock":
      return STOCK_HITSOUND_EFFECTS[stockEffect(choice.effect)].label;
    case "community":
      return communityHitsoundLabel(choice.id);
    case "file":
      return choice.picked.name;
    case "comfig":
    case "gamebanana":
      return choice.name;
    default:
      return choice.entry.source === "community"
        ? communityHitsoundLabel(choice.entry.name)
        : choice.entry.name;
  }
}

/** Where the slot's sound comes from, for the meta line. */
export function choiceSourceLabel(choice: SoundChoice): string {
  switch (choice.kind) {
    case "stock":
      return "TF2's own";
    case "community":
      return "Community pack";
    case "file":
      return choice.picked.converted ? "Your file · converted to 16-bit 44.1 kHz" : "Your file";
    case "comfig":
      return "comfig.app";
    case "gamebanana":
      return "GameBanana";
    default:
      if (choice.entry.from) return "GameBanana · saved by execs";
      return choice.entry.source === "community"
        ? "Community pack · saved by execs"
        : choice.entry.source === "comfig"
          ? "comfig.app · saved by execs"
          : "Your file · saved by execs";
  }
}

/** Two choices mean the same audible thing. */
export function sameChoice(a: SoundChoice, b: SoundChoice): boolean {
  // An installed slot still matches the library row it came from.
  if (a.kind === "installed" && b.kind !== "installed") {
    return sameChoice(b, a);
  }
  if (b.kind === "installed" && a.kind !== "installed") {
    const entry = b.entry;
    return (
      (a.kind === "community" && entry.source === "community" && a.id === entry.name) ||
      (a.kind === "comfig" && entry.source === "comfig" && a.hash === entry.hash) ||
      (a.kind === "gamebanana" && gameBananaId(a) === entry.from) ||
      (a.kind === "file" && entry.source === "file" && a.picked.token === entry.token)
    );
  }
  if (a.kind !== b.kind) {
    return false;
  }
  switch (a.kind) {
    case "stock":
      return a.effect === (b as typeof a).effect;
    case "community":
      return a.id === (b as typeof a).id;
    case "file":
      return a.picked.token === (b as typeof a).picked.token;
    case "comfig":
      return a.hash === (b as typeof a).hash;
    case "gamebanana":
      return gameBananaId(a) === gameBananaId(b);
    default:
      return (
        a.entry.name === (b as typeof a).entry.name &&
        a.entry.source === (b as typeof a).entry.source &&
        a.entry.hash === (b as typeof a).entry.hash &&
        a.entry.from === (b as typeof a).entry.from &&
        a.entry.token === (b as typeof a).entry.token
      );
  }
}

/** The same sound reads the same whether it was just picked or is already installed. */
export function choiceIdentity(choice: SoundChoice): unknown[] {
  switch (choice.kind) {
    case "stock":
      return ["stock", choice.effect];
    case "community":
      return ["community", choice.id];
    case "file":
      return ["file", choice.picked.token];
    case "comfig":
      return ["comfig", choice.hash];
    case "gamebanana":
      return [gameBananaId(choice)];
    default: {
      const { source, name, hash, token, from } = choice.entry;
      if (from) return [from];
      if (source === "community") return [source, name];
      const id = source === "file" ? token : hash;
      return id ? [source, id] : ["installed", source, name];
    }
  }
}

export function serializeSoundsDraft(draft: SoundsDraft): string {
  const slot = (value: SlotDraft) =>
    JSON.stringify([
      value.enabled,
      value.boost,
      choiceIdentity(value.choice),
      value.volume,
      value.trimStartMs ?? 0,
      value.trimEndMs ?? null,
      value.pitchMin,
      value.pitchMax,
    ]);
  return JSON.stringify([slot(draft.hit), slot(draft.kill), draft.repeatDelay]);
}

/** What Undo calls the way back from one saved draft to another. */
export function soundsChangeName(before: SoundsDraft, after: SoundsDraft): string {
  const changed = (["hit", "kill"] as const).filter(
    (kind) =>
      serializeSoundsDraft({ ...before, [kind]: after[kind] }) !== serializeSoundsDraft(before) ||
      (kind === "hit" && before.repeatDelay !== after.repeatDelay),
  );
  if (changed.length !== 1) return "sound changes";
  return changed[0] === "hit" ? "Hit sound" : "Kill sound";
}

type SlotSound = Pick<SlotDraft, "choice" | "boost" | "trimStartMs" | "trimEndMs">;
const SOUND = ".sound";
const KINDS = ["hit", "kill"] as const;

/** What can be changed on its own. A sound goes with its loudness and its trim. */
export function soundParts({ hit, kill, lines, ...others }: SoundsDraft): Parts {
  const parts: Record<string, unknown> = { ...others, ...lineParts(lines) };
  for (const [kind, slot] of [["hit", hit] as const, ["kill", kill] as const]) {
    const { choice, boost, trimStartMs, trimEndMs, ...rest } = slot;
    parts[kind + SOUND] = { choice, boost, trimStartMs, trimEndMs } satisfies SlotSound;
    for (const [name, value] of Object.entries(rest)) parts[`${kind}.${name}`] = value;
  }
  return parts;
}

export function soundsFromParts(parts: Parts): SoundsDraft {
  const [hit, kill] = KINDS.map((kind) => {
    const rest = Object.entries(parts)
      .filter(([name]) => name.startsWith(`${kind}.`) && name !== kind + SOUND)
      .map(([name, value]) => [name.slice(kind.length + 1), value]);
    return { ...Object.fromEntries(rest), ...(parts[kind + SOUND] as SlotSound) } as SlotDraft;
  });
  return {
    hit,
    kill,
    repeatDelay: parts.repeatDelay as number,
    lines: linesFromParts(parts),
  };
}

/** `record` is what the pack holds now; `picked` the files added since the app started. */
export function soundRules(
  record: () => HitsoundRecord | null,
  picked: ReadonlyMap<string, PickedHitsound>,
): SettingRules {
  const key = (name: string, value: unknown) => {
    if (!name.endsWith(SOUND)) return value;
    const { choice, boost, trimStartMs, trimEndMs } = value as SlotSound;
    return [choiceIdentity(choice), boost, trimStartMs ?? 0, trimEndMs ?? null];
  };
  return {
    key,
    follows: isLinePart,
    // A sound in the pack is there only for as long as the pack holds it.
    gone: (parts) =>
      KINDS.every((kind) => {
        const { choice } = parts[kind + SOUND] as SlotSound;
        const entry = record()?.[kind];
        return (
          choice.kind !== "installed" ||
          (entry != null &&
            JSON.stringify(choiceIdentity(choice)) ===
              JSON.stringify(choiceIdentity({ kind: "installed", entry })))
        );
      })
        ? null
        : "Its sound file was deleted.",
    // A file that leaves the pack can only come back from where it came from.
    remember: (name, value, from, to) => {
      const kind = KINDS.find((entry) => name === entry + SOUND);
      const installed = kind && record()?.[kind];
      if (!kind || !installed) return value;
      const change = slotChange(kind, to[name] as SlotDraft, installed);
      const slot = value as SlotDraft;
      if (
        change.change === "keep" ||
        (slot.choice.kind !== "installed" &&
          JSON.stringify(key(name, value)) !== JSON.stringify(key(name, from[name])))
      )
        return value;
      return slotBefore(slot, change, installed, picked) ?? LOST;
    },
  };
}
