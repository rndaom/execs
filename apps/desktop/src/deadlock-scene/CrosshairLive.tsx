import { useEffect, useRef, useState } from "react";
import { DeadlockCrosshairVisual } from "../components/deadlock/DeadlockCrosshairVisual";
import type { DeadlockCrosshairConfig } from "../lib/bridge";
import type { ScenePlay } from "./moments";

const SPREAD = 7;
const SPREAD_MS = 260;

/** The crosshair as drafted; a shot moves its lines out and shows the hitmarker. */
export function CrosshairLive({
  config,
  play,
  scale = 1,
}: {
  config: DeadlockCrosshairConfig;
  play: ScenePlay | null;
  /** Screen pixels for one of the game's pixels at 1080p. */
  scale?: number;
}) {
  const [shot, setShot] = useState({ spread: 0, hit: false });
  const lasts = useRef(config.hitMarkerDurationMs);
  lasts.current = config.hitMarkerDurationMs;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `seq` shoots again.
  useEffect(() => {
    if (play?.moment !== "fire") return;
    const began = performance.now();
    let frame = 0;
    const draw = () => {
      const age = performance.now() - began;
      const left = Math.max(0, 1 - age / SPREAD_MS);
      const hit = age < lasts.current;
      setShot({ spread: SPREAD * left, hit });
      if (left > 0 || hit) frame = requestAnimationFrame(draw);
    };
    draw();
    return () => {
      cancelAnimationFrame(frame);
      setShot({ spread: 0, hit: false });
    };
  }, [play?.seq]);
  return (
    <DeadlockCrosshairVisual config={config} spread={shot.spread} hit={shot.hit} scale={scale} />
  );
}
