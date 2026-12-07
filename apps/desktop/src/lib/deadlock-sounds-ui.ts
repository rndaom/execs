import type {
  DeadlockHitsoundConfig,
  DeadlockHitsoundSlot,
  DeadlockHitsoundSource,
  DeadlockHitsoundWaveform,
} from "./bridge";

export type DeadlockHitsoundSlotKind =
  | "body"
  | "headshot"
  | "kill"
  | "death"
  | "heavyMelee"
  | "parry"
  | "soulOrb";

export type DeadlockHitsoundSlotMeta = {
  kind: DeadlockHitsoundSlotKind;
  label: string;
  description: string;
  targetPattern: string;
  /** Suggested comfig.app filter when browsing community clips for this cue. */
  defaultComfigKind: "all" | "hit" | "kill";
};

export const DEADLOCK_HITSOUND_SLOTS: readonly DeadlockHitsoundSlotMeta[] = [
  {
    kind: "body",
    label: "Body hit",
    description: "Plays on normal weapon and ability hits.",
    targetPattern: "sounds/hit_indicators/damage_send_default_01..06.vsnd_c",
    defaultComfigKind: "hit",
  },
  {
    kind: "headshot",
    label: "Headshot",
    description: "Plays on critical headshots.",
    targetPattern: "sounds/hit_indicators/damage_send_crit_01..06.vsnd_c",
    defaultComfigKind: "hit",
  },
  {
    kind: "kill",
    label: "Kill",
    description: "Plays on lethal hits and enemy eliminations.",
    targetPattern: "sounds/hit_indicators/damage_send_lethal_01..06.vsnd_c (+ opponent death UI)",
    defaultComfigKind: "kill",
  },
  {
    kind: "death",
    label: "Death",
    description: "Plays when you die.",
    targetPattern: "sounds/music/music_stinger_player_death.vsnd_c (+ team death UI)",
    defaultComfigKind: "kill",
  },
  {
    kind: "heavyMelee",
    label: "Heavy melee",
    description: "Plays when a charged heavy melee lands on a hero or trooper.",
    targetPattern: "sounds/hit_indicators/melee_impact_heavy_01..06 + npc_01..04.vsnd_c",
    defaultComfigKind: "all",
  },
  {
    kind: "parry",
    label: "Parry",
    description: "Plays when a melee parry succeeds.",
    targetPattern: "sounds/player/melee/shared/melee_parry_success.vsnd_c",
    defaultComfigKind: "all",
  },
  {
    kind: "soulOrb",
    label: "Soul orb",
    description: "Plays when securing or popping a soul orb.",
    targetPattern: "sounds/gameplay/orbs/xp_orb_hit_01..06 + xp_orbs_acquire_01..07.vsnd_c",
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

export function emptyHitsoundConfig(): DeadlockHitsoundConfig {
  return {
    body: emptyHitsoundSlot(),
    headshot: emptyHitsoundSlot(),
    kill: emptyHitsoundSlot(),
    death: emptyHitsoundSlot(),
    heavyMelee: emptyHitsoundSlot(),
    parry: emptyHitsoundSlot(),
    soulOrb: emptyHitsoundSlot(),
  };
}

export function cloneHitsoundSlot(slot: DeadlockHitsoundSlot | undefined): DeadlockHitsoundSlot {
  if (!slot) return emptyHitsoundSlot();
  return {
    source:
      slot.source.kind === "custom"
        ? { kind: "custom", sha256: slot.source.sha256, name: slot.source.name }
        : { kind: "stock" },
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
  return {
    body: cloneHitsoundSlot(config?.body),
    headshot: cloneHitsoundSlot(config?.headshot),
    kill: cloneHitsoundSlot(config?.kill),
    death: cloneHitsoundSlot(config?.death),
    heavyMelee: cloneHitsoundSlot(config?.heavyMelee),
    parry: cloneHitsoundSlot(config?.parry),
    soulOrb: cloneHitsoundSlot(config?.soulOrb),
  };
}

export function hitsoundSourcesEqual(
  a: DeadlockHitsoundSource,
  b: DeadlockHitsoundSource,
): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "custom" && b.kind === "custom") {
    return a.sha256 === b.sha256 && a.name === b.name;
  }
  return true;
}

export function hitsoundSlotsEqual(a: DeadlockHitsoundSlot, b: DeadlockHitsoundSlot): boolean {
  if (!hitsoundSourcesEqual(a.source, b.source)) return false;
  if (a.source.kind === "stock") return true;
  return (
    a.trimStartMs === b.trimStartMs &&
    (a.trimEndMs ?? null) === (b.trimEndMs ?? null) &&
    a.gainDb === b.gainDb &&
    a.pitchPct === b.pitchPct
  );
}

export function hitsoundConfigsEqual(
  a: DeadlockHitsoundConfig,
  b: DeadlockHitsoundConfig,
): boolean {
  return DEADLOCK_HITSOUND_SLOTS.every(({ kind }) => hitsoundSlotsEqual(a[kind], b[kind]));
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
      return "Stock";
    case "custom":
      return source.name;
  }
}

export function customHitsoundCount(config: DeadlockHitsoundConfig): number {
  let count = 0;
  for (const { kind } of DEADLOCK_HITSOUND_SLOTS) {
    if (config[kind]?.source.kind === "custom") count += 1;
  }
  return count;
}

export function deadlockHitsoundsSummary(
  config: DeadlockHitsoundConfig,
  pakName?: string | null,
): string {
  const count = customHitsoundCount(config);
  if (count === 0) return "Browse GameBanana sound mods or customize shared game cues.";
  const cuesText = `${count} custom ${count === 1 ? "cue" : "cues"}`;
  return pakName ? `${cuesText} · ${pakName}` : cuesText;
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
