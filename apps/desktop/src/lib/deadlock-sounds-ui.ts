import type {
  DeadlockHitsoundConfig,
  DeadlockHitsoundSlot,
  DeadlockHitsoundSource,
  DeadlockHitsoundWaveform,
} from "./bridge";

export type DeadlockHitsoundSlotKind = "body" | "headshot" | "kill";

export type DeadlockHitsoundPresetSpec = {
  id: string;
  label: string;
  detail: string;
};

export const DEADLOCK_HITSOUND_PRESETS: readonly DeadlockHitsoundPresetSpec[] = [
  { id: "crisp-tick", label: "Crisp tick", detail: "Short dry tick for rapid fire." },
  { id: "soft-pop", label: "Soft pop", detail: "Warm rounded pop with quick decay." },
  { id: "bell-ping", label: "Bell ping", detail: "Bright metallic ping." },
  { id: "glass-chime", label: "Glass chime", detail: "High crystalline chime for headshots." },
  { id: "heavy-thud", label: "Heavy thud", detail: "Deep punchy low-end hit for kills." },
  { id: "sharp-snap", label: "Sharp snap", detail: "Tight dual-transient snap." },
];

export type DeadlockHitsoundSlotMeta = {
  kind: DeadlockHitsoundSlotKind;
  label: string;
  description: string;
  targetPattern: string;
  recommendedPreset: string;
};

export const DEADLOCK_HITSOUND_SLOTS: readonly DeadlockHitsoundSlotMeta[] = [
  {
    kind: "body",
    label: "Body hit",
    description: "Plays on normal weapon and ability hits.",
    targetPattern: "sounds/hit_indicators/damage_send_default_01..06.vsnd_c",
    recommendedPreset: "crisp-tick",
  },
  {
    kind: "headshot",
    label: "Headshot",
    description: "Plays on critical headshots.",
    targetPattern: "sounds/hit_indicators/damage_send_crit_01..06.vsnd_c",
    recommendedPreset: "glass-chime",
  },
  {
    kind: "kill",
    label: "Kill",
    description: "Plays on lethal hits.",
    targetPattern: "sounds/hit_indicators/damage_send_lethal_01..06.vsnd_c",
    recommendedPreset: "heavy-thud",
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
  };
}

export function cloneHitsoundSlot(slot: DeadlockHitsoundSlot): DeadlockHitsoundSlot {
  return {
    source:
      slot.source.kind === "custom"
        ? { kind: "custom", sha256: slot.source.sha256, name: slot.source.name }
        : slot.source.kind === "preset"
          ? { kind: "preset", id: slot.source.id }
          : { kind: "stock" },
    trimStartMs: slot.trimStartMs,
    ...(slot.trimEndMs !== undefined && slot.trimEndMs !== null
      ? { trimEndMs: slot.trimEndMs }
      : {}),
    gainDb: slot.gainDb,
    pitchPct: slot.pitchPct,
  };
}

export function cloneHitsoundConfig(config: DeadlockHitsoundConfig): DeadlockHitsoundConfig {
  return {
    body: cloneHitsoundSlot(config.body),
    headshot: cloneHitsoundSlot(config.headshot),
    kill: cloneHitsoundSlot(config.kill),
  };
}

export function hitsoundSourcesEqual(
  a: DeadlockHitsoundSource,
  b: DeadlockHitsoundSource,
): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "preset" && b.kind === "preset") return a.id === b.id;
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
  return (
    hitsoundSlotsEqual(a.body, b.body) &&
    hitsoundSlotsEqual(a.headshot, b.headshot) &&
    hitsoundSlotsEqual(a.kill, b.kill)
  );
}

export function hitsoundSourceKey(source: DeadlockHitsoundSource): string {
  switch (source.kind) {
    case "stock":
      return "stock";
    case "preset":
      return `preset:${source.id}`;
    case "custom":
      return `custom:${source.sha256}`;
  }
}

export function hitsoundSourceLabel(source: DeadlockHitsoundSource): string {
  switch (source.kind) {
    case "stock":
      return "Stock";
    case "preset":
      return DEADLOCK_HITSOUND_PRESETS.find((p) => p.id === source.id)?.label ?? source.id;
    case "custom":
      return source.name;
  }
}

export function customHitsoundCount(config: DeadlockHitsoundConfig): number {
  return (
    Number(config.body.source.kind !== "stock") +
    Number(config.headshot.source.kind !== "stock") +
    Number(config.kill.source.kind !== "stock")
  );
}

export function deadlockHitsoundsSummary(
  config: DeadlockHitsoundConfig,
  pakName?: string | null,
): string {
  const count = customHitsoundCount(config);
  if (count === 0) return "Stock Deadlock sounds";
  const slotsText = `${count} custom ${count === 1 ? "slot" : "slots"}`;
  return pakName ? `${slotsText} · ${pakName}` : slotsText;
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

/** Deterministic preview waveform and PCM16 WAV generator for browser preview mode. */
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
  const baseFreq =
    slot.source.kind === "preset"
      ? slot.source.id === "glass-chime"
        ? 2200
        : slot.source.id === "heavy-thud"
          ? 140
          : slot.source.id === "bell-ping"
            ? 1568
            : slot.source.id === "soft-pop"
              ? 420
              : 1850
      : 1200;
  const freq = baseFreq * (slot.pitchPct / 100);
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
