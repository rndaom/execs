import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { SceneHudCounts } from "../lib/scene-ui";
import { defaultState, drawHud, type Hud, type Region, type RegionId } from "./hud";
import type { Stage } from "./stage";

/** Dragging HUD parts stays off until a moved part can be saved to the HUD's files. */
export const HUD_PARTS_MOVABLE: boolean = false;

const PARTS: RegionId[] = ["health", "ammo", "class", "points", "timer"];
const MIN_SCALE = 0.5;
const MAX_SCALE = 2;

/** How far a part has been dragged, in CSS pixels, and how much larger it is. */
export type PartMove = { x: number; y: number; scale: number };
const STILL: PartMove = { x: 0, y: 0, scale: 1 };

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Where a part's box is while it is being moved. */
export function movedBox(region: Region, move: PartMove) {
  return {
    x: region.still.x + (region.x - region.still.x) * move.scale + move.x,
    y: region.still.y + (region.y - region.still.y) * move.scale + move.y,
    w: region.w * move.scale,
    h: region.h * move.scale,
  };
}

/** Keep a dragged part on the screen. */
export function keepOnScreen(
  region: Region,
  move: PartMove,
  size: { w: number; h: number },
): PartMove {
  const box = movedBox(region, move);
  const x = clamp(box.x, 0, Math.max(0, size.w - box.w)) - box.x;
  const y = clamp(box.y, 0, Math.max(0, size.h - box.h)) - box.y;
  return { ...move, x: move.x + x, y: move.y + y };
}

function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** The same picture with room for a panel at its left. */
function beside(picture: HTMLCanvasElement, left: number): HTMLCanvasElement {
  const whole = document.createElement("canvas");
  whole.width = picture.width + left;
  whole.height = picture.height;
  whole.getContext("2d")?.drawImage(picture, left, 0);
  return whole;
}

/** The player's HUD, drawn over their own view. */
export function HudLayer({
  hud,
  counts,
  size: screen,
  inset = 0,
  stage,
  movable = HUD_PARTS_MOVABLE,
  onMove,
}: {
  hud: Hud;
  /** Health and ammo for the class and weapon in view; without `ammo` the HUD hides it. */
  counts: SceneHudCounts;
  size: { w: number; h: number };
  /** What a panel covers at the left; the HUD is laid out in the rest, as on a narrower screen. */
  inset?: number;
  stage: Stage;
  movable?: boolean;
  /** Saves a finished move; resolves false when it was not saved. */
  onMove?: (region: Region, move: PartMove) => Promise<boolean>;
}) {
  const front = useRef<HTMLCanvasElement | null>(null);
  const before = useRef<HTMLCanvasElement | null>(null);
  const spare = useMemo(() => document.createElement("canvas"), []);
  const [regions, setRegions] = useState<Region[]>([]);
  const [live, setLive] = useState<{ id: RegionId; move: PartMove } | null>(null);
  const [over, setOver] = useState<RegionId | null>(null);
  const drawn = useRef("");
  const { h } = screen;
  const w = Math.max(0, screen.w - inset);
  const size = useMemo(() => ({ w, h }), [w, h]);

  useEffect(() => {
    const canvas = front.current;
    if (!canvas || !size.w || !size.h) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    // The HUD that was there fades out over the new one, so a change reads as a change.
    const now = `${hud.id} ${inset}`;
    if (drawn.current && drawn.current !== now && before.current && !reducedMotion()) {
      const old = before.current;
      Object.assign(old.style, { left: canvas.style.left, width: canvas.style.width });
      old.width = canvas.width;
      old.height = canvas.height;
      old.getContext("2d")?.drawImage(canvas, 0, 0);
      const timing = { duration: 170, easing: "ease-out" };
      old.animate?.([{ opacity: 1 }, { opacity: 0 }], { ...timing, fill: "forwards" });
      canvas.animate?.([{ opacity: 0 }, { opacity: 1 }], timing);
    }
    drawn.current = now;
    Object.assign(canvas.style, { left: `${inset}px`, width: `${size.w}px` });
    const space = { ...size, dpr };
    const state = { ...defaultState, ...counts };
    const parts = PARTS.filter((id) => id !== "ammo" || counts.ammo !== undefined);
    const moveOf = (id: RegionId) => (live?.id === id ? live.move : STILL);
    const place = (region: Region, source: HTMLCanvasElement, target: HTMLCanvasElement) => {
      const move = moveOf(region.id);
      const context = target.getContext("2d");
      if (!context) return;
      context.setTransform(
        move.scale,
        0,
        0,
        move.scale,
        (region.still.x * (1 - move.scale) + move.x) * dpr,
        (region.still.y * (1 - move.scale) + move.y) * dpr,
      );
      context.drawImage(source, 0, 0);
      context.setTransform(1, 0, 0, 1, 0, 0);
    };
    // A figure in the HUD is drawn by the scene, over the HUD's own plate for it.
    const figure = drawHud(spare, hud, state, space, ["class"]).find(
      (region) => region.id === "class" && region.camera,
    );
    if (figure) {
      const plate = document.createElement("canvas");
      plate.width = spare.width;
      plate.height = spare.height;
      place(figure, spare, plate);
      const box = movedBox(figure, moveOf("class"));
      stage.setPortrait(
        { ...box, x: box.x + inset, camera: figure.camera },
        inset ? beside(plate, Math.round(inset * dpr)) : plate,
      );
    } else stage.setPortrait(null);
    const apart = parts.filter((id) => (id === "class" && figure) || live?.id === id);
    const seen = [
      ...drawHud(
        canvas,
        hud,
        state,
        space,
        parts.filter((id) => !apart.includes(id)),
      ),
    ];
    if (figure) seen.push(figure);
    if (live && !(live.id === "class" && figure)) {
      const region = drawHud(spare, hud, state, space, [live.id]).find(
        (candidate) => candidate.id === live.id,
      );
      if (region) {
        place(region, spare, canvas);
        seen.push(region);
      }
    }
    setRegions(seen);
  }, [hud, counts, size, inset, live, spare, stage]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the saved HUD already has the part where it was dropped.
  useEffect(() => setLive(null), [hud]);
  useEffect(() => () => stage.setPortrait(null), [stage]);
  useEffect(() => {
    const mask = hud.file.clear === undefined ? undefined : hud.images[hud.file.clear];
    if (!mask) return;
    const canvas = document.createElement("canvas");
    canvas.width = mask.width;
    canvas.height = mask.height;
    canvas.getContext("2d")?.drawImage(mask, 0, 0);
    stage.setGlass(canvas);
    return () => stage.setGlass(null);
  }, [hud, stage]);

  const finish = (region: Region, move: PartMove) => {
    if (!onMove) return setLive(null);
    void onMove(region, move).then((saved) => {
      if (!saved) setLive(null);
    });
  };
  const drag = (region: Region, how: "move" | "size") => (event: ReactPointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget as HTMLElement;
    target.setPointerCapture(event.pointerId);
    const from = live?.id === region.id ? live.move : STILL;
    const start = { x: event.clientX, y: event.clientY };
    let move = from;
    let moved = false;
    const follow = (next: PointerEvent) => {
      const dx = next.clientX - start.x;
      const dy = next.clientY - start.y;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      move =
        how === "size"
          ? {
              ...from,
              scale: clamp(
                from.scale + Math.max(dx / region.w, dy / region.h),
                MIN_SCALE,
                MAX_SCALE,
              ),
            }
          : { ...from, x: from.x + dx, y: from.y + dy };
      move = keepOnScreen(region, move, size);
      setLive({ id: region.id, move });
    };
    const end = () => {
      target.removeEventListener("pointermove", follow);
      target.removeEventListener("pointerup", end);
      target.removeEventListener("pointercancel", end);
      if (moved) finish(region, move);
    };
    target.addEventListener("pointermove", follow);
    target.addEventListener("pointerup", end);
    target.addEventListener("pointercancel", end);
  };
  const nudge = (region: Region) => (event: ReactKeyboardEvent) => {
    const step = event.shiftKey ? 10 : 2;
    const [x, y] =
      {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      }[event.key] ?? [];
    if (x === undefined || y === undefined) return;
    event.preventDefault();
    const from = live?.id === region.id ? live.move : STILL;
    const move = keepOnScreen(region, { ...from, x: from.x + x, y: from.y + y }, size);
    setLive({ id: region.id, move });
    finish(region, move);
  };

  return (
    <>
      <canvas ref={before} className="scene-hud" />
      <canvas ref={front} className="scene-hud" data-testid="scene-hud" />
      {movable
        ? regions.map((region) => {
            const box = movedBox(region, live?.id === region.id ? live.move : STILL);
            return (
              <div
                key={region.id}
                className="scene-part"
                data-hot={over === region.id || live?.id === region.id ? "true" : undefined}
                data-top={box.y < 40 ? "true" : undefined}
                style={{
                  left: box.x + inset - 6,
                  top: box.y - 6,
                  width: box.w + 12,
                  height: box.h + 12,
                }}
                onPointerEnter={() => setOver(region.id)}
                onPointerLeave={() => setOver(null)}
              >
                <button
                  type="button"
                  className="scene-part-grab"
                  aria-label={`Move ${region.label}`}
                  onPointerDown={drag(region, "move")}
                  onKeyDown={nudge(region)}
                />
                <span className="scene-part-name">{region.label}</span>
                <span className="scene-part-size" onPointerDown={drag(region, "size")} />
              </div>
            );
          })
        : null}
    </>
  );
}
