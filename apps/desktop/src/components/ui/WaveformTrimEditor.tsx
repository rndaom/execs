import { ArrowCounterClockwise, Scissors } from "@phosphor-icons/react";
import { useEffect, useRef } from "react";
import {
  clampTrimRange,
  DEADLOCK_HITSOUND_MIN_TRIM_MS,
  formatMs,
} from "../../lib/deadlock-sounds-ui";

export type WaveformSummary = {
  durationMs: number;
  peaks: number[];
  suggestedTrimStartMs: number;
  suggestedTrimEndMs: number;
};

/**
 * Interactive flat waveform display with draggable start/end trim handles,
 * keyboard-accessible range controls, and one-click silence auto-trim.
 * Shared by TF2 Sounds and Deadlock Sounds.
 */
export function WaveformTrimEditor({
  waveform,
  trimStartMs,
  trimEndMs,
  disabled,
  testIdPrefix = "waveform",
  plain = false,
  onChange,
}: {
  waveform: WaveformSummary | null;
  trimStartMs: number;
  trimEndMs?: number | null;
  disabled?: boolean;
  testIdPrefix?: string;
  /** Words for buttons and no frame, as on the TF2 pages. */
  plain?: boolean;
  onChange: (next: { trimStartMs: number; trimEndMs: number | undefined }) => void;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    },
    [],
  );

  const fallbackDuration = Math.max(100, trimEndMs ?? 0);
  const durationMs = Math.max(
    DEADLOCK_HITSOUND_MIN_TRIM_MS,
    waveform?.durationMs ?? fallbackDuration,
  );
  const controlsDisabled = Boolean(disabled) || waveform === null;
  const effectiveEndMs =
    trimEndMs !== undefined && trimEndMs !== null
      ? Math.min(durationMs, Math.max(trimStartMs + DEADLOCK_HITSOUND_MIN_TRIM_MS, trimEndMs))
      : durationMs;
  const startPct = Math.max(0, Math.min(100, (trimStartMs / durationMs) * 100));
  const endPct = Math.max(startPct, Math.min(100, (effectiveEndMs / durationMs) * 100));
  const trimmedDurationMs = Math.max(0, effectiveEndMs - trimStartMs);
  const isTrimmed = trimStartMs > 0 || effectiveEndMs < durationMs;

  const peaks = waveform?.peaks ?? [];
  const barCount = Math.max(1, peaks.length || 64);
  const bars = peaks.length > 0 ? peaks : Array.from({ length: 64 }, () => 8);

  const { activePath, mutedPath } = (() => {
    let activeD = "";
    let mutedD = "";
    const step = 100 / barCount;
    const barW = Math.max(0.35, step * 0.65);
    for (let i = 0; i < barCount; i += 1) {
      const pct = (i / barCount) * 100;
      const h = Math.max(8, bars[i] ?? 8);
      const y = (100 - h) / 2;
      const x = pct + (step - barW) / 2;
      const seg = `M${x.toFixed(2)},${y.toFixed(2)}h${barW.toFixed(2)}v${h.toFixed(2)}h-${barW.toFixed(2)}Z`;
      if (pct >= startPct && pct <= endPct) activeD += seg;
      else mutedD += seg;
    }
    return { activePath: activeD, mutedPath: mutedD };
  })();

  function msFromClientX(clientX: number): number {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Math.round(ratio * durationMs);
  }

  function startDrag(handle: "start" | "end", event: React.PointerEvent<HTMLButtonElement>) {
    if (controlsDisabled) return;
    event.preventDefault();
    dragCleanupRef.current?.();
    const target = event.currentTarget;
    target.setPointerCapture?.(event.pointerId);

    const update = (clientX: number) => {
      const ms = msFromClientX(clientX);
      if (handle === "start") {
        const nextStart = Math.min(ms, effectiveEndMs - DEADLOCK_HITSOUND_MIN_TRIM_MS);
        onChange(clampTrimRange(nextStart, effectiveEndMs, durationMs));
      } else {
        const nextEnd = Math.max(ms, trimStartMs + DEADLOCK_HITSOUND_MIN_TRIM_MS);
        onChange(clampTrimRange(trimStartMs, nextEnd, durationMs));
      }
    };

    const onMove = (moveEvent: PointerEvent) => update(moveEvent.clientX);
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      if (dragCleanupRef.current === cleanup) {
        dragCleanupRef.current = null;
      }
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  }

  function handleKeyStep(handle: "start" | "end", event: React.KeyboardEvent<HTMLButtonElement>) {
    if (controlsDisabled) return;
    const step = event.shiftKey ? 25 : 5;
    let delta = 0;
    if (event.key === "ArrowLeft") delta = -step;
    else if (event.key === "ArrowRight") delta = step;
    else return;
    event.preventDefault();
    if (handle === "start") {
      onChange(clampTrimRange(trimStartMs + delta, effectiveEndMs, durationMs));
    } else {
      onChange(clampTrimRange(trimStartMs, effectiveEndMs + delta, durationMs));
    }
  }

  const canAutoTrim =
    waveform !== null &&
    (waveform.suggestedTrimStartMs !== trimStartMs ||
      waveform.suggestedTrimEndMs !== effectiveEndMs);

  return (
    <div className={plain ? "space-y-2 pt-2" : "space-y-2"}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className={plain ? "text-[14px]" : "t-row"}>Trim</span>
          <span
            className="tnum font-mono text-[12px] text-ink-muted"
            data-testid={`${testIdPrefix}-range`}
          >
            {formatMs(trimStartMs)} – {formatMs(effectiveEndMs)} ({formatMs(trimmedDurationMs)})
          </span>
        </div>
        <div className={`flex flex-wrap items-center ${plain ? "gap-3.5" : "gap-1.5"}`}>
          <button
            type="button"
            data-testid={`${testIdPrefix}-auto-trim`}
            disabled={disabled || !canAutoTrim}
            onClick={() => {
              if (!waveform) return;
              onChange(
                clampTrimRange(
                  waveform.suggestedTrimStartMs,
                  waveform.suggestedTrimEndMs,
                  durationMs,
                ),
              );
            }}
            className={plain ? "panel-link" : "btn btn-ghost px-2 py-1 text-[12px]"}
          >
            {plain ? null : <Scissors size={13} aria-hidden="true" />}
            Auto-trim silence
          </button>
          {isTrimmed ? (
            <button
              type="button"
              data-testid={`${testIdPrefix}-reset-trim`}
              disabled={disabled}
              onClick={() => onChange({ trimStartMs: 0, trimEndMs: undefined })}
              className={plain ? "panel-link" : "btn btn-quiet px-2 py-1 text-[12px]"}
            >
              {plain ? null : <ArrowCounterClockwise size={13} aria-hidden="true" />}
              Reset trim
            </button>
          ) : null}
        </div>
      </div>

      <div
        ref={trackRef}
        className={`waveform-track relative w-full select-none overflow-hidden rounded-[6px] bg-bg ${plain ? "h-14" : "h-20 border border-edge"}`}
      >
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="h-full w-full px-1.5"
          aria-hidden="true"
        >
          {mutedPath ? <path d={mutedPath} className="fill-edge-strong opacity-45" /> : null}
          {activePath ? <path d={activePath} className="fill-brand" /> : null}
        </svg>

        {startPct > 0 ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 bg-bg/70"
            style={{ width: `${startPct}%` }}
          />
        ) : null}
        {endPct < 100 ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 bg-bg/70"
            style={{ width: `${100 - endPct}%` }}
          />
        ) : null}

        <button
          type="button"
          role="slider"
          aria-label="Trim start"
          aria-valuemin={0}
          aria-valuemax={Math.max(0, effectiveEndMs - DEADLOCK_HITSOUND_MIN_TRIM_MS)}
          aria-valuenow={trimStartMs}
          data-testid={`${testIdPrefix}-handle-start`}
          disabled={controlsDisabled}
          onPointerDown={(event) => startDrag("start", event)}
          onKeyDown={(event) => handleKeyStep("start", event)}
          className="waveform-handle absolute inset-y-0 z-10 w-3 -translate-x-1/2 cursor-ew-resize"
          style={{ left: `${startPct}%` }}
        >
          <span className="mx-auto block h-full w-0.5 bg-ink" />
        </button>

        <button
          type="button"
          role="slider"
          aria-label="Trim end"
          aria-valuemin={trimStartMs + DEADLOCK_HITSOUND_MIN_TRIM_MS}
          aria-valuemax={durationMs}
          aria-valuenow={effectiveEndMs}
          data-testid={`${testIdPrefix}-handle-end`}
          disabled={controlsDisabled}
          onPointerDown={(event) => startDrag("end", event)}
          onKeyDown={(event) => handleKeyStep("end", event)}
          className="waveform-handle absolute inset-y-0 z-10 w-3 -translate-x-1/2 cursor-ew-resize"
          style={{ left: `${endPct}%` }}
        >
          <span className="mx-auto block h-full w-0.5 bg-ink" />
        </button>
      </div>
    </div>
  );
}
