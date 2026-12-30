import { type CSSProperties, type PointerEvent, useEffect, useRef } from "react";
import {
  clampTrimRange,
  formatMs,
  DEADLOCK_HITSOUND_MIN_TRIM_MS as MIN_TRIM_MS,
} from "../lib/deadlock-sounds-ui";

export type WaveformSummary = {
  durationMs: number;
  peaks: number[];
  suggestedTrimStartMs: number;
  suggestedTrimEndMs: number;
};
export type SoundTrim = { trimStartMs: number; trimEndMs: number | undefined };

/** What is left of a clip without the silence around it, or null if there is none. */
export function silenceTrim(
  waveform: WaveformSummary | null,
  { trimStartMs, trimEndMs }: { trimStartMs?: number; trimEndMs?: number | null },
): SoundTrim | null {
  if (!waveform) return null;
  const trim = clampTrimRange(
    waveform.suggestedTrimStartMs,
    waveform.suggestedTrimEndMs,
    waveform.durationMs,
  );
  return trim.trimStartMs === (trimStartMs ?? 0) && (trim.trimEndMs ?? null) === (trimEndMs ?? null)
    ? null
    : trim;
}

const FLAT = Array.from({ length: 64 }, () => 4);

/** The bars between two points of the clip, 0 to 1. */
function bars(peaks: readonly number[], from: number, to: number): string {
  const step = 100 / peaks.length;
  return peaks
    .map((peak, index) => {
      const at = (index + 0.5) / peaks.length;
      if (at < from || at > to) return "";
      const height = Math.max(4, Math.min(100, peak));
      return `M${(index * step + step * 0.18).toFixed(2)},${((100 - height) / 2).toFixed(2)}h${(step * 0.64).toFixed(2)}v${height.toFixed(2)}h-${(step * 0.64).toFixed(2)}Z`;
    })
    .join("");
}

/**
 * A sound as bars that fill while it plays. With `onTrim`, its two ends can be
 * dragged or moved with the arrow keys.
 */
export function SoundWave({
  waveform,
  trimStartMs = 0,
  trimEndMs,
  playing,
  rate = 1,
  testId,
  onTrim,
}: {
  waveform: WaveformSummary | null;
  trimStartMs?: number;
  trimEndMs?: number | null;
  playing: boolean;
  /** How fast it plays, for the bars to keep up. */
  rate?: number;
  testId?: string;
  onTrim?: (trim: SoundTrim) => void;
}) {
  const track = useRef<HTMLDivElement | null>(null);
  const stopDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDrag.current?.(), []);

  const durationMs = Math.max(MIN_TRIM_MS, waveform?.durationMs ?? trimEndMs ?? 0);
  const endMs = Math.min(durationMs, Math.max(trimStartMs + MIN_TRIM_MS, trimEndMs ?? durationMs));
  const start = waveform ? Math.min(1, trimStartMs / durationMs) : 0;
  const end = waveform ? endMs / durationMs : 1;
  const peaks = waveform?.peaks.length ? waveform.peaks : FLAT;

  const moved = (edge: "start" | "end", ms: number) =>
    edge === "start"
      ? clampTrimRange(Math.min(ms, endMs - MIN_TRIM_MS), endMs, durationMs)
      : clampTrimRange(trimStartMs, Math.max(ms, trimStartMs + MIN_TRIM_MS), durationMs);

  function drag(edge: "start" | "end", event: PointerEvent<HTMLButtonElement>) {
    if (!onTrim || !waveform) return;
    event.preventDefault();
    event.currentTarget.focus();
    stopDrag.current?.();
    const move = ({ clientX }: { clientX: number }) => {
      const box = track.current?.getBoundingClientRect();
      if (!box?.width) return;
      const ratio = Math.max(0, Math.min(1, (clientX - box.left) / box.width));
      onTrim(moved(edge, Math.round(ratio * durationMs)));
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      stopDrag.current = null;
    };
    stopDrag.current = stop;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  }

  const handle = (edge: "start" | "end") => {
    const at = edge === "start" ? trimStartMs : endMs;
    return (
      <button
        type="button"
        role="slider"
        className="sound-trim"
        aria-label={edge === "start" ? "Trim start" : "Trim end"}
        aria-valuemin={edge === "start" ? 0 : trimStartMs + MIN_TRIM_MS}
        aria-valuemax={edge === "start" ? endMs - MIN_TRIM_MS : durationMs}
        aria-valuenow={at}
        aria-valuetext={formatMs(at)}
        title="Drag to trim"
        data-testid={testId && `${testId}-${edge}`}
        disabled={!waveform}
        style={{ left: `${(edge === "start" ? start : end) * 100}%` }}
        onPointerDown={(event) => drag(edge, event)}
        onKeyDown={(event) => {
          const way = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
          if (!way || !waveform) return;
          event.preventDefault();
          onTrim?.(moved(edge, at + way * (event.shiftKey ? 25 : 5)));
        }}
      />
    );
  };

  return (
    <div
      ref={track}
      className="sound-wave"
      data-testid={testId}
      data-playing={playing || undefined}
      style={
        {
          "--from": `${start * 100}%`,
          "--to": `${(1 - end) * 100}%`,
          "--length": `${Math.round((endMs - trimStartMs) / rate)}ms`,
        } as CSSProperties
      }
    >
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <path className="sound-cut" d={bars(peaks, 0, start) + bars(peaks, end, 1)} />
        <path d={bars(peaks, start, end)} />
      </svg>
      {playing ? (
        <svg
          className="sound-played"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path d={bars(peaks, start, end)} />
        </svg>
      ) : null}
      {onTrim ? (
        <>
          {handle("start")}
          {handle("end")}
        </>
      ) : null}
    </div>
  );
}
