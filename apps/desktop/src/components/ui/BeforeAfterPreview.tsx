import { ArrowsLeftRight, Pause, Play } from "@phosphor-icons/react";
import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";

export type BeforeAfterMedia =
  | {
      kind: "image";
      beforeSrc: string;
      afterSrc: string;
      altBefore: string;
      altAfter: string;
    }
  | {
      kind: "video";
      beforeSrc: string;
      afterSrc: string;
      posterBefore?: string;
      posterAfter?: string;
    }
  | {
      kind: "pending";
      beforeDetail: string;
      afterDetail: string;
    };

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value));
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  if (document.documentElement.dataset.motion === "reduce") return true;
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/**
 * Reusable flat before/after drag-divider preview component.
 *
 * Supports crisp WebP stills, synchronized looping WebM/MP4 clips, and an
 * interactive split-pane placeholder before in-game captures are attached.
 */
export function BeforeAfterPreview({
  beforeLabel,
  afterLabel,
  media,
  initialPosition = 50,
  testId,
}: {
  beforeLabel: string;
  afterLabel: string;
  media: BeforeAfterMedia;
  initialPosition?: number;
  testId?: string;
}) {
  const [position, setPosition] = useState(() => clampPercent(initialPosition));
  const [dragging, setDragging] = useState(false);
  const [playing, setPlaying] = useState(() => !prefersReducedMotion());
  const stageRef = useRef<HTMLDivElement | null>(null);
  const beforeVideoRef = useRef<HTMLVideoElement | null>(null);
  const afterVideoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (media.kind !== "video") return;
    const before = beforeVideoRef.current;
    const after = afterVideoRef.current;
    if (playing && before && after && before.readyState >= 1) {
      after.currentTime = before.currentTime;
    }
    const videos = [before, after].filter((el): el is HTMLVideoElement => el !== null);
    for (const video of videos) {
      if (playing) {
        void video.play?.()?.catch?.(() => {});
      } else {
        video.pause?.();
      }
    }
  }, [media.kind, playing]);

  useEffect(() => {
    if (media.kind !== "video") return;
    const before = beforeVideoRef.current;
    const after = afterVideoRef.current;
    if (!before || !after) return;

    function syncAfterToBefore() {
      if (!before || !after) return;
      if (Math.abs(after.currentTime - before.currentTime) > 0.08) {
        after.currentTime = before.currentTime;
      }
    }

    before.addEventListener("timeupdate", syncAfterToBefore);
    before.addEventListener("seeked", syncAfterToBefore);
    return () => {
      before.removeEventListener("timeupdate", syncAfterToBefore);
      before.removeEventListener("seeked", syncAfterToBefore);
    };
  }, [media.kind]);

  function updateFromClientX(clientX: number) {
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setPosition(clampPercent(pct));
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDragging(true);
    updateFromClientX(event.clientX);
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!dragging) return;
    updateFromClientX(event.clientX);
  }

  function handlePointerUp(event: PointerEvent<HTMLDivElement>) {
    if (!dragging) return;
    setDragging(false);
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  }

  function handleSliderKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 1 : 5;
    switch (event.key) {
      case "ArrowLeft":
      case "ArrowDown":
        event.preventDefault();
        setPosition((curr) => clampPercent(curr - step));
        break;
      case "ArrowRight":
      case "ArrowUp":
        event.preventDefault();
        setPosition((curr) => clampPercent(curr + step));
        break;
      case "Home":
        event.preventDefault();
        setPosition(0);
        break;
      case "End":
        event.preventDefault();
        setPosition(100);
        break;
    }
  }

  const roundedPos = Math.round(position);

  return (
    <div data-testid={testId} className="before-after-wrap">
      <div
        ref={stageRef}
        className="surface before-after-stage"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        {/* After layer (base, full width) */}
        <div className="before-after-layer before-after-after">
          {media.kind === "image" ? (
            <img
              src={media.afterSrc}
              alt={media.altAfter}
              draggable={false}
              className="h-full w-full object-cover select-none"
            />
          ) : media.kind === "video" ? (
            <video
              ref={afterVideoRef}
              src={media.afterSrc}
              poster={media.posterAfter}
              preload="auto"
              muted
              loop
              playsInline
              className="h-full w-full object-cover select-none"
            />
          ) : (
            <div className="before-after-pending before-after-pending-after">
              <span className="eyebrow">After</span>
              <p className="t-row mt-1">{afterLabel}</p>
              <p className="t-meta mt-1 max-w-xs">{media.afterDetail}</p>
            </div>
          )}
        </div>

        {/* Before layer (clipped from right to divider position) */}
        <div
          className="before-after-layer before-after-before"
          style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}
        >
          {media.kind === "image" ? (
            <img
              src={media.beforeSrc}
              alt={media.altBefore}
              draggable={false}
              className="h-full w-full object-cover select-none"
            />
          ) : media.kind === "video" ? (
            <video
              ref={beforeVideoRef}
              src={media.beforeSrc}
              poster={media.posterBefore}
              preload="auto"
              muted
              loop
              playsInline
              className="h-full w-full object-cover select-none"
            />
          ) : (
            <div className="before-after-pending before-after-pending-before">
              <span className="eyebrow">Before</span>
              <p className="t-row mt-1">{beforeLabel}</p>
              <p className="t-meta mt-1 max-w-xs">{media.beforeDetail}</p>
            </div>
          )}
        </div>

        {/* Corner labels */}
        <span className="before-after-tag before-after-tag-left">{beforeLabel}</span>
        <span className="before-after-tag before-after-tag-right">{afterLabel}</span>

        {media.kind === "pending" ? (
          <span className="badge before-after-pending-badge">Capture pending</span>
        ) : null}

        {/* Vertical divider + keyboard slider handle */}
        <div
          role="slider"
          tabIndex={0}
          aria-label={`Compare ${beforeLabel} and ${afterLabel}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={roundedPos}
          data-testid={testId ? `${testId}-slider` : "before-after-slider"}
          onKeyDown={handleSliderKeyDown}
          className="before-after-divider"
          style={{ left: `${position}%` }}
        >
          <span className="before-after-handle" aria-hidden="true">
            <ArrowsLeftRight size={13} />
          </span>
        </div>
      </div>

      {media.kind === "video" ? (
        <div className="mt-2 flex items-center justify-end">
          <button
            type="button"
            className="btn btn-quiet"
            onClick={() => setPlaying((curr) => !curr)}
          >
            {playing ? (
              <Pause size={13} aria-hidden="true" />
            ) : (
              <Play size={13} aria-hidden="true" />
            )}
            {playing ? "Pause clips" : "Play clips"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
