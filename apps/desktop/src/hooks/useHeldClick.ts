import { type RefObject, useEffect, useRef } from "react";

/** Longer than reading the settings again takes; after that the click is stale. */
export const HOLD_CLICK_MS = 5000;
const CONTROL = "button, a[href], input, select, label, summary";

const wordsOf = (control: HTMLElement) =>
  `${control.getAttribute("aria-label") ?? ""}|${control.textContent}`;

/**
 * An inert surface swallows clicks and doesn't look any different. While it is
 * blocked only for a moment, a click waits and is then made on the same control,
 * unless that has become something else.
 */
export function useHeldClick(
  surface: RefObject<HTMLElement | null>,
  { active, blocked, onLate }: { active: boolean; blocked: boolean; onLate: () => void },
) {
  const held = useRef<{ control: HTMLElement; words: string; timer: number } | null>(null);
  const latest = useRef({ blocked, onLate });
  latest.current = { blocked, onLate };

  useEffect(() => {
    if (!active) return;
    const drop = () => {
      clearTimeout(held.current?.timer);
      held.current = null;
    };
    const controlAt = (event: MouseEvent): HTMLElement | null => {
      const node = surface.current;
      if (!node) return null;
      const inert = node.hasAttribute("inert");
      if (inert) node.removeAttribute("inert");
      const found = document.elementFromPoint(event.clientX, event.clientY);
      if (inert) node.setAttribute("inert", "");
      const control = found?.closest<HTMLElement>(CONTROL) ?? null;
      return control && node.contains(control) ? control : null;
    };
    let pressed: HTMLElement | null = null;
    const onDown = (event: PointerEvent) => {
      drop();
      pressed = event.button === 0 ? controlAt(event) : null;
    };
    const onClick = (event: MouseEvent) => {
      const node = surface.current;
      const control = pressed;
      // Only a click that missed what is inside, before, during or after the block.
      if (!node || !control || event.detail === 0) return;
      pressed = null;
      const on = event.target as Node;
      if (on === node || !on.contains(node) || controlAt(event) !== control) return;
      if (!latest.current.blocked) {
        control.click();
        return;
      }
      const timer = window.setTimeout(() => {
        held.current = null;
        latest.current.onLate();
      }, HOLD_CLICK_MS);
      held.current = { control, words: wordsOf(control), timer };
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("click", onClick, true);
    return () => {
      drop();
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("click", onClick, true);
    };
  }, [active, surface]);

  useEffect(() => {
    if (blocked || !held.current) return;
    const { control, words, timer } = held.current;
    clearTimeout(timer);
    held.current = null;
    if (control.isConnected && wordsOf(control) === words) control.click();
  }, [blocked]);
}
