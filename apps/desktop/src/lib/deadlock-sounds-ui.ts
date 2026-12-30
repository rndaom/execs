import type {
  DeadlockHitsoundAssetInfo,
  DeadlockHitsoundConfig,
  DeadlockHitsoundSlot,
  DeadlockHitsoundSlotKind,
  DeadlockHitsoundSource,
  DeadlockHitsoundWaveform,
  DeadlockSoundMod,
} from "./bridge";
import type { SoundLibraryEntry } from "./sound-library";

type DeadlockHitsoundSlotMeta = {
  kind: DeadlockHitsoundSlotKind;
  label: string;
  description: string;
  /** Suggested comfig.app filter when browsing community clips for this cue. */
  defaultComfigKind: "all" | "hit" | "kill";
};

export const DEADLOCK_HITSOUND_SLOTS: readonly DeadlockHitsoundSlotMeta[] = [
  {
    kind: "body",
    label: "Body hit",
    description: "Weapon and ability hits",
    defaultComfigKind: "hit",
  },
  {
    kind: "headshot",
    label: "Headshot",
    description: "Headshots you land or take",
    defaultComfigKind: "hit",
  },
  {
    kind: "lastHit",
    label: "Last hit",
    description: "The hit that kills a trooper or a hero",
    defaultComfigKind: "kill",
  },
  {
    kind: "heavyMelee",
    label: "Heavy melee",
    description: "Charged melee that lands",
    defaultComfigKind: "all",
  },
  {
    kind: "parry",
    label: "Parry",
    description: "Parry that succeeds",
    defaultComfigKind: "all",
  },
  {
    kind: "kill",
    label: "Enemy death",
    description: "An enemy hero dies",
    defaultComfigKind: "kill",
  },
  {
    kind: "teammateDeath",
    label: "Teammate death",
    description: "A hero of your team dies",
    defaultComfigKind: "kill",
  },
  {
    kind: "death",
    label: "Your death",
    description: "The music when you die",
    defaultComfigKind: "kill",
  },
  {
    kind: "soulOrb",
    label: "Soul orb",
    description: "Securing or popping orbs",
    defaultComfigKind: "hit",
  },
  {
    kind: "soulDeny",
    label: "Deny",
    description: "Denying an orb, or having one denied",
    defaultComfigKind: "hit",
  },
];

export const DEADLOCK_HITSOUND_MIN_GAIN_DB = -18;
export const DEADLOCK_HITSOUND_MAX_GAIN_DB = 12;
export const DEADLOCK_HITSOUND_MIN_PITCH_PCT = 50;
export const DEADLOCK_HITSOUND_MAX_PITCH_PCT = 200;
export const DEADLOCK_HITSOUND_MIN_TRIM_MS = 10;

export function emptyHitsoundSlot(): DeadlockHitsoundSlot {
  return {
    source: { kind: "stock" },
    trimStartMs: 0,
    gainDb: 0,
    pitchPct: 100,
  };
}

function hitsoundConfig(
  slot: (kind: DeadlockHitsoundSlotKind) => DeadlockHitsoundSlot,
): DeadlockHitsoundConfig {
  return Object.fromEntries(
    DEADLOCK_HITSOUND_SLOTS.map(({ kind }) => [kind, slot(kind)]),
  ) as DeadlockHitsoundConfig;
}

export function emptyHitsoundConfig(): DeadlockHitsoundConfig {
  return hitsoundConfig(emptyHitsoundSlot);
}

export function cloneHitsoundSlot(slot: DeadlockHitsoundSlot | undefined): DeadlockHitsoundSlot {
  if (!slot) return emptyHitsoundSlot();
  return {
    source: slot.source.kind === "custom" ? { ...slot.source } : { kind: "stock" },
    trimStartMs: slot.trimStartMs,
    ...(slot.trimEndMs !== undefined && slot.trimEndMs !== null
      ? { trimEndMs: slot.trimEndMs }
      : {}),
    gainDb: slot.gainDb,
    pitchPct: slot.pitchPct,
  };
}

export function cloneHitsoundConfig(
  config: Partial<DeadlockHitsoundConfig> | undefined,
): DeadlockHitsoundConfig {
  return hitsoundConfig((kind) => cloneHitsoundSlot(config?.[kind]));
}

/** GameBanana's sounds made for one of the game's sounds, most downloaded first. */
export function soundModEntries(
  mods: readonly DeadlockSoundMod[],
  sound: DeadlockHitsoundSlotKind,
): SoundLibraryEntry[] {
  return mods
    .filter(({ sounds }) => sounds.includes(sound))
    .map((mod, order) => ({
      id: soundModId(mod),
      label: mod.variant ? `${mod.name} (${mod.variant})` : mod.name,
      title: mod.name,
      source: "gamebanana",
      by: mod.variant ? `${mod.variant} by ${mod.author}` : mod.author,
      sourceLabel: `${mod.author} on GameBanana`,
      order,
      choiceFor: () => ({ kind: "stock", effect: 0 }),
      pickFor: () => ({ kind: "gamebanana", file: mod.file, pack: mod.pack, sound }),
    }));
}

/** Kept with a chosen sound, so the page knows it again. */
export function soundModId({ file, pack }: DeadlockSoundMod): string {
  return `gamebanana:${file}:${pack}`;
}

export function hitsoundSourceKey(source: DeadlockHitsoundSource): string {
  switch (source.kind) {
    case "stock":
      return "stock";
    case "custom":
      return `custom:${source.sha256}`;
  }
}

export function hitsoundSourceLabel(source: DeadlockHitsoundSource): string {
  switch (source.kind) {
    case "stock":
      return "Deadlock's own";
    case "custom":
      return source.name;
  }
}

/**
 * A clip that was just added, without the silence around it. Several clips that
 * take turns stay whole: the silence of one says nothing about the others.
 */
export function importedHitsoundSlot(
  before: DeadlockHitsoundSlot,
  { sha256, name, more = [], waveform }: DeadlockHitsoundAssetInfo,
  from?: string,
): DeadlockHitsoundSlot {
  const own = before.source.kind === "custom";
  const { trimStartMs, trimEndMs } = more.length
    ? { trimStartMs: 0, trimEndMs: undefined }
    : clampTrimRange(
        waveform.suggestedTrimStartMs,
        waveform.suggestedTrimEndMs,
        waveform.durationMs,
      );
  return {
    source: {
      kind: "custom",
      sha256,
      name,
      ...(more.length ? { more } : {}),
      ...(from ? { from } : {}),
    },
    trimStartMs,
    ...(trimEndMs === undefined ? {} : { trimEndMs }),
    gainDb: own ? before.gainDb : 0,
    pitchPct: own ? before.pitchPct : 100,
  };
}

export function customHitsoundCount(config: DeadlockHitsoundConfig): number {
  let count = 0;
  for (const { kind } of DEADLOCK_HITSOUND_SLOTS) {
    if (config[kind]?.source.kind === "custom") count += 1;
  }
  return count;
}

export function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0 ms";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatDb(db: number): string {
  if (db > 0) return `+${db} dB`;
  return `${db} dB`;
}

export function clampTrimRange(
  startMs: number,
  endMs: number,
  durationMs: number,
): { trimStartMs: number; trimEndMs: number | undefined } {
  const maxMs = Math.max(DEADLOCK_HITSOUND_MIN_TRIM_MS, Math.round(durationMs));
  const clampedStart = Math.max(
    0,
    Math.min(Math.round(startMs), maxMs - DEADLOCK_HITSOUND_MIN_TRIM_MS),
  );
  const clampedEnd = Math.max(
    clampedStart + DEADLOCK_HITSOUND_MIN_TRIM_MS,
    Math.min(Math.round(endMs), maxMs),
  );
  return {
    trimStartMs: clampedStart,
    trimEndMs: clampedEnd >= maxMs ? undefined : clampedEnd,
  };
}

/** Deterministic preview waveform and test WAV builder for browser preview mode only. */
export function buildPreviewHitsoundWaveform(seed: string): DeadlockHitsoundWaveform {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const durationMs = 45 + (Math.abs(hash) % 120);
  const peaks: number[] = [];
  for (let i = 0; i < 120; i += 1) {
    const t = i / 120;
    const attack = Math.min(1, t / 0.04);
    const env = attack * Math.exp(-t * 4.2);
    const ripple = 0.72 + 0.28 * Math.abs(Math.sin(t * 28 + (hash % 7)));
    peaks.push(Math.max(2, Math.min(100, Math.round(env * ripple * 100))));
  }
  return {
    durationMs,
    suggestedTrimStartMs: 0,
    suggestedTrimEndMs: durationMs,
    peaks,
  };
}

export function buildPreviewHitsoundWav(slot: DeadlockHitsoundSlot): ArrayBuffer {
  if (slot.source.kind === "stock") return new ArrayBuffer(0);
  const sampleRate = 44100;
  const freq = 1100 * (slot.pitchPct / 100);
  const gain = 10 ** (slot.gainDb / 20);
  const sampleCount = Math.max(441, Math.round(sampleRate * 0.08));
  const dataBytes = sampleCount * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const writeStr = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < sampleCount; i += 1) {
    const t = i / sampleRate;
    const env = Math.min(1, t / 0.002) * Math.exp(-t * 45);
    const val = Math.max(-1, Math.min(1, Math.sin(2 * Math.PI * freq * t) * env * 0.7 * gain));
    view.setInt16(44 + i * 2, Math.round(val * 32767), true);
  }
  return buf;
}
