import { useEffect, useRef, useState } from "react";
import type { SceneClassId } from "../lib/scene-ui";
import type { Stage } from "./stage";

/** Hits one by one, added up as TF2 can do it, or healing. */
export type CombatNumbers = "hits" | "combined" | "healing";

const TARGETS: readonly SceneClassId[] = ["heavy", "medic"];
const BEAT_MS = 450;
/** Three hits, then time for the last number to fade before it starts again. */
const HITS = 3;
const BEATS = 8;
const AMOUNT = 24;

/** The numbers TF2 puts over someone who is hit or healed. */
export function CombatText({
  stage,
  kind,
  inset,
}: {
  stage: Stage;
  kind: CombatNumbers;
  /** What a panel covers at the left. */
  inset: number;
}) {
  const place = useRef<HTMLDivElement | null>(null);
  const [beat, setBeat] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setBeat((now) => now + 1), BEAT_MS);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    const follow = () => {
      const box = place.current;
      if (!box) return;
      const head = TARGETS.map((cls) => stage.head(cls)).find((at) => at && at.x > inset);
      box.hidden = !head;
      if (head)
        box.style.transform = `translate(${Math.round(head.x)}px, ${Math.round(head.y)}px) translate(-50%, -100%)`;
    };
    follow();
    stage.onFrame = follow;
    stage.wake();
    return () => {
      stage.onFrame = null;
    };
  }, [stage, inset]);
  const round = Math.floor(beat / BEATS);
  const hit = Math.min(beat % BEATS, HITS - 1);
  const numbers =
    kind === "combined"
      ? [{ id: hit, text: `-${AMOUNT * (hit + 1)}` }]
      : Array.from({ length: hit + 1 }, (_, id) => ({
          id,
          text: `${kind === "healing" ? "+" : "-"}${AMOUNT}`,
        }));
  return (
    <div ref={place} className="scene-numbers tnum" data-kind={kind} aria-hidden="true">
      {numbers.map(({ id, text }) => (
        <span key={`${kind} ${round} ${id}`}>{text}</span>
      ))}
    </div>
  );
}
