import type { Api } from "./api";
import type { HitsoundPick } from "./bridge";

/** A small hit, a normal shot and a crit. */
const SWEEP_DAMAGE = [15, 65, 150];
const SWEEP_SPACING_MS = 320;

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

const sounding = new Set<AudioScheduledSourceNode>();
let generation = 0;

/**
 * Plays a finished clip `times` in a row, each `spacingMs` after the one before
 * it. Resolves once the last one has ended or been stopped.
 */
export async function playClip(
  read: () => Promise<ArrayBuffer>,
  { level, times = 1, spacingMs = 0 }: { level: number; times?: number; spacingMs?: number },
): Promise<void> {
  stopTestSounds();
  const request = generation;
  const ctx = getAudioContext();
  if (!ctx || level <= 0.001) return;
  const bytes = await read();
  if (request !== generation) return;
  if (bytes.byteLength < 44) throw Error("Could not play that sound.");
  const buffer = await ctx.decodeAudioData(bytes.slice(0)).catch(() => {
    throw Error("Could not play that sound.");
  });
  if (request !== generation) return;
  await Promise.all(
    Array.from({ length: times }, (_, index) => {
      const source = ctx.createBufferSource();
      const amp = ctx.createGain();
      source.buffer = buffer;
      amp.gain.value = level;
      source.connect(amp);
      amp.connect(ctx.destination);
      const ended = untilEnded(source);
      source.start(ctx.currentTime + 0.01 + (index * spacingMs) / 1000);
      return ended;
    }),
  );
}

/** Silence every test sound, including burst hits that have not started yet. */
export function stopTestSounds() {
  generation += 1;
  for (const source of sounding) source.stop();
  sounding.clear();
}

function untilEnded(source: AudioScheduledSourceNode): Promise<void> {
  sounding.add(source);
  return new Promise((resolve) => {
    source.onended = () => {
      sounding.delete(source);
      resolve();
    };
  });
}

async function resolveAudioBuffer(
  api: Api,
  ctx: AudioContext,
  pick: HitsoundPick,
): Promise<AudioBuffer> {
  const key = JSON.stringify(pick);
  if (pick.kind !== "installed") {
    const hit = decodedCache.get(key);
    if (hit) return hit;
  }
  try {
    const raw = await api.hitsoundBytes(pick);
    if (!raw || raw.byteLength < 44) throw Error("Could not play that sound.");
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
  } catch (reason) {
    throw reason instanceof DOMException ? Error("Could not play that sound.") : reason;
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
 * optional trim slice).
 * Resolves once the sound has ended or been stopped.
 */
export async function playPitchedHitsound(opts: PitchedPlaybackOptions): Promise<void> {
  stopTestSounds();
  const request = generation;
  const ctx = getAudioContext();
  if (!ctx) return;
  const linearGain = gainOf(opts);
  if (linearGain <= 0.001) return;

  const buffer = await resolveAudioBuffer(opts.api, ctx, opts.pick);
  if (request !== generation) return;
  await scheduleBufferHit(ctx, buffer, opts, linearGain, 0);
}

/**
 * Play a small hit, a normal shot and a crit, each at the pitch TF2 gives it.
 * Resolves once the last one has ended or been stopped.
 */
export async function playDamageSweep(
  opts: Omit<PitchedPlaybackOptions, "playbackRate"> & { pitchMin: number; pitchMax: number },
): Promise<void> {
  stopTestSounds();
  const request = generation;
  const ctx = getAudioContext();
  const linearGain = gainOf(opts);
  if (!ctx || linearGain <= 0.001) return;
  const buffer = await resolveAudioBuffer(opts.api, ctx, opts.pick);
  if (request !== generation) return;
  await Promise.all(
    SWEEP_DAMAGE.map((damage, index) => {
      const { playbackRate } = tf2DamagePitch(damage, opts.pitchMin, opts.pitchMax);
      const delay = (index * SWEEP_SPACING_MS) / 1000;
      return scheduleBufferHit(ctx, buffer, { ...opts, playbackRate }, linearGain, delay);
    }),
  );
}

const gainOf = ({
  volumePercent,
  previewLevel,
  boostDb,
}: Pick<PitchedPlaybackOptions, "volumePercent" | "previewLevel" | "boostDb">) =>
  Math.max(0, Math.min(1.5, (volumePercent / 100) * previewLevel * 10 ** (boostDb / 20)));

function scheduleBufferHit(
  ctx: AudioContext,
  buffer: AudioBuffer,
  opts: PitchedPlaybackOptions,
  linearGain: number,
  delaySec: number,
): Promise<void> {
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.value = opts.playbackRate;
  const gainNode = ctx.createGain();
  gainNode.gain.value = linearGain;
  source.connect(gainNode);
  gainNode.connect(ctx.destination);

  const ended = untilEnded(source);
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
  return ended;
}
