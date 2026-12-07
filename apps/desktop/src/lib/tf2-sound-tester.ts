import type { Api } from "./api";
import type { HitsoundPick } from "./bridge";

export type DamagePreset = {
  id: "chip" | "shot" | "crit";
  label: string;
  damage: number;
};

export const TF2_DAMAGE_TEST_PRESETS: readonly DamagePreset[] = [
  { id: "chip", label: "Chip", damage: 15 },
  { id: "shot", label: "Shot", damage: 65 },
  { id: "crit", label: "Crit", damage: 150 },
];

export const RAPID_BURST_TICKS = 6;
export const RAPID_BURST_SPACING_MS = 75;

/**
 * Exact TF2 Source engine damage-to-pitch interpolation:
 * damage is clamped to `[10, 150]`, interpolated linearly from `pitchMin`
 * (at 10 damage) to `pitchMax` (at 150 damage), then divided by 100 for
 * playback rate.
 */
export function tf2DamagePitch(
  damage: number,
  pitchMin: number,
  pitchMax: number,
): { pitch: number; playbackRate: number } {
  const t = Math.max(0, Math.min(1, (damage - 10) / (150 - 10)));
  const pitch = Math.round(pitchMin + (pitchMax - pitchMin) * t);
  const playbackRate = Math.max(0.25, Math.min(4.0, pitch / 100));
  return { pitch, playbackRate };
}

/**
 * Simulate rapid consecutive hits spaced by `spacingMs` and filter out hits
 * suppressed by `tf_dingalingaling_repeat_delay` (seconds).
 * Returns the timestamps (in ms) of the hits that actually sound.
 */
export function rapidBurstScheduleMs(
  ticks: number,
  spacingMs: number,
  repeatDelaySeconds: number,
): number[] {
  const delayMs = Math.max(0, repeatDelaySeconds) * 1000;
  const played: number[] = [];
  let lastPlayed = -Infinity;
  for (let i = 0; i < ticks; i += 1) {
    const t = i * spacingMs;
    if (t - lastPlayed >= delayMs - 0.001) {
      played.push(t);
      lastPlayed = t;
    }
  }
  return played;
}

const decodedCache = new Map<string, AudioBuffer>();
let sharedContext: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedContext || sharedContext.state === "closed") {
    sharedContext = new Ctor();
  }
  if (sharedContext.state === "suspended") {
    void sharedContext.resume();
  }
  return sharedContext;
}

function playSynthDing(ctx: AudioContext, playbackRate: number, gain: number, delaySec = 0) {
  const start = ctx.currentTime + delaySec;
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = "triangle";
  osc.frequency.setValueAtTime(880 * playbackRate, start);
  osc.frequency.exponentialRampToValueAtTime(660 * playbackRate, start + 0.14);
  amp.gain.setValueAtTime(0.001, start);
  amp.gain.linearRampToValueAtTime(Math.min(0.85, gain * 0.45), start + 0.006);
  amp.gain.exponentialRampToValueAtTime(0.0008, start + 0.16);
  osc.connect(amp);
  amp.connect(ctx.destination);
  osc.start(start);
  osc.stop(start + 0.17);
}

async function resolveAudioBuffer(
  api: Api,
  ctx: AudioContext,
  pick: HitsoundPick,
): Promise<AudioBuffer | null> {
  const key = JSON.stringify(pick);
  if (pick.kind !== "installed") {
    const hit = decodedCache.get(key);
    if (hit) return hit;
  }
  try {
    const raw = await api.hitsoundBytes(pick);
    if (!raw || raw.byteLength < 44) return null;
    const copy = raw.slice(0);
    const decoded = await ctx.decodeAudioData(copy);
    if (pick.kind !== "installed") {
      if (decodedCache.size > 24) {
        const oldest = decodedCache.keys().next().value;
        if (oldest) decodedCache.delete(oldest);
      }
      decodedCache.set(key, decoded);
    }
    return decoded;
  } catch {
    return null;
  }
}

export type PitchedPlaybackOptions = {
  api: Api;
  pick: HitsoundPick;
  playbackRate: number;
  volumePercent: number;
  previewLevel: number;
  boostDb: number;
  trimStartMs?: number;
  trimEndMs?: number;
  /** Only slice `[trimStartMs, trimEndMs]` when playing an unprocessed source. */
  applyTrimSlice?: boolean;
};

/**
 * Play one pitched preview hit (honoring volume, preview level, boost, and
 * optional trim slice). Falls back to a crisp Web Audio ding in browser preview.
 */
export async function playPitchedHitsound(opts: PitchedPlaybackOptions): Promise<void> {
  const ctx = getAudioContext();
  if (!ctx) return;
  const linearGain = Math.max(
    0,
    Math.min(1.5, (opts.volumePercent / 100) * opts.previewLevel * 10 ** (opts.boostDb / 20)),
  );
  if (linearGain <= 0.001) return;

  const buffer = await resolveAudioBuffer(opts.api, ctx, opts.pick);
  if (!buffer) {
    playSynthDing(ctx, opts.playbackRate, linearGain, 0);
    return;
  }
  scheduleBufferHit(ctx, buffer, opts, linearGain, 0);
}

/**
 * Play a simulated rapid burst of hits spaced at 75 ms, dropping hits inside
 * `repeatDelaySeconds` so players directly hear how repeat delay behaves.
 */
export async function playRapidBurstHitsound(
  opts: PitchedPlaybackOptions & {
    pitchMin: number;
    pitchMax: number;
    repeatDelaySeconds: number;
  },
): Promise<number> {
  const schedule = rapidBurstScheduleMs(
    RAPID_BURST_TICKS,
    RAPID_BURST_SPACING_MS,
    opts.repeatDelaySeconds,
  );
  const ctx = getAudioContext();
  if (!ctx) return schedule.length;
  const linearGain = Math.max(
    0,
    Math.min(1.5, (opts.volumePercent / 100) * opts.previewLevel * 10 ** (opts.boostDb / 20)),
  );
  if (linearGain <= 0.001) return schedule.length;

  const buffer = await resolveAudioBuffer(opts.api, ctx, opts.pick);
  const burstDamages = [18, 22, 24, 28, 35, 65];
  schedule.forEach((ms, idx) => {
    const dmg = burstDamages[idx % burstDamages.length];
    const { playbackRate } = tf2DamagePitch(dmg, opts.pitchMin, opts.pitchMax);
    if (buffer) {
      scheduleBufferHit(ctx, buffer, { ...opts, playbackRate }, linearGain, ms / 1000);
    } else {
      playSynthDing(ctx, playbackRate, linearGain, ms / 1000);
    }
  });
  return schedule.length;
}

function scheduleBufferHit(
  ctx: AudioContext,
  buffer: AudioBuffer,
  opts: PitchedPlaybackOptions,
  linearGain: number,
  delaySec: number,
) {
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.value = opts.playbackRate;
  const gainNode = ctx.createGain();
  gainNode.gain.value = linearGain;
  source.connect(gainNode);
  gainNode.connect(ctx.destination);

  const when = ctx.currentTime + delaySec;
  if (opts.applyTrimSlice && ((opts.trimStartMs ?? 0) > 0 || opts.trimEndMs !== undefined)) {
    const offset = Math.max(0, Math.min(buffer.duration, (opts.trimStartMs ?? 0) / 1000));
    const end =
      opts.trimEndMs !== undefined
        ? Math.max(offset + 0.02, Math.min(buffer.duration, opts.trimEndMs / 1000))
        : buffer.duration;
    const duration = Math.max(0.02, end - offset);
    source.start(when, offset, duration);
  } else {
    source.start(when);
  }
}
