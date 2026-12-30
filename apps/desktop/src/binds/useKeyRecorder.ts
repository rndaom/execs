import { useEffect, useRef } from "react";
import { createBindMouseReleaseGuard, setNativeBindMouseCapture } from "../lib/bind-mouse-capture";
import {
  sourceKeyFromKeyboardEvent,
  sourceKeyFromMouseButton,
  sourceKeyFromWheelDelta,
} from "../lib/binds-ui";

export type KeyModifier = "ALT" | "SHIFT" | "CTRL";

const MODIFIERS: Readonly<Record<string, KeyModifier>> = {
  alt: "ALT",
  ralt: "ALT",
  shift: "SHIFT",
  rshift: "SHIFT",
  ctrl: "CTRL",
  rctrl: "CTRL",
};

type Held = Pick<KeyboardEvent, "altKey" | "shiftKey" | "ctrlKey">;

function modifierHeld(event: Held, key: string | null): KeyModifier | undefined {
  if (key === null || key in MODIFIERS) return undefined;
  if (event.altKey) return "ALT";
  if (event.shiftKey) return "SHIFT";
  return event.ctrlKey ? "CTRL" : undefined;
}

/**
 * Listens for the next key, mouse button or wheel turn while `on`. Clicks on
 * `data-bind-navigation` and on the page's tabs and search end it instead.
 */
export function useKeyRecorder(options: {
  on: boolean;
  /** Whether a modifier held with the key belongs to it; alone it then counts once let go. */
  chords: boolean;
  /** Off for a page with keys to click: a left click is then no Mouse 1. */
  leftClick?: boolean;
  /** The Source name of the key, or null for one the game has no name for. True ends it. */
  onKey: (key: string | null, modifier?: KeyModifier) => boolean;
  onStop: () => void;
  onFail: () => void;
}) {
  const { on } = options;
  const latest = useRef(options);
  latest.current = options;
  const guard = useRef<ReturnType<typeof createBindMouseReleaseGuard> | null>(null);

  useEffect(() => {
    const release = createBindMouseReleaseGuard(window);
    guard.current = release;
    return () => {
      release.dispose();
      guard.current = null;
    };
  }, []);

  useEffect(() => {
    if (!on) return;
    let armed = false;
    const armTimer = window.setTimeout(() => {
      armed = true;
    }, 0);
    let cancelled = false;
    let finished = false;
    let alone: string | null = null;
    void setNativeBindMouseCapture(true).catch(() => {
      if (!cancelled) latest.current.onFail();
    });

    function finish(key: string | null, event: Held) {
      if (finished) return;
      const { chords, onKey } = latest.current;
      finished = onKey(key, chords ? modifierHeld(event, key) : undefined);
    }
    function take(event: Event) {
      event.preventDefault();
      event.stopPropagation();
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.repeat) return;
      take(event);
      const key = sourceKeyFromKeyboardEvent(event);
      alone = latest.current.chords && key !== null && key in MODIFIERS ? key : null;
      if (alone === null) finish(key, event);
    }
    function onKeyUp(event: KeyboardEvent) {
      if (alone === null || sourceKeyFromKeyboardEvent(event) !== alone) return;
      take(event);
      finish(alone, event);
      alone = null;
    }
    function onMouseDown(event: MouseEvent) {
      if (!armed || (event.button === 0 && latest.current.leftClick === false)) return;
      const navigation =
        event.button === 0 && event.target instanceof Element
          ? event.target.closest("[data-bind-navigation], .page-bar")
          : null;
      if (navigation) {
        // The recording row's own click stops it; stopping here would start it again.
        if (navigation.getAttribute("aria-pressed") !== "true") latest.current.onStop();
        return;
      }
      take(event);
      guard.current?.capture(event.button);
      finish(sourceKeyFromMouseButton(event.button), event);
    }
    function onMouseUp(event: MouseEvent) {
      // Some hosts deliver the side-button release without a DOM press.
      if (!armed || event.defaultPrevented || event.button < 3) return;
      take(event);
      guard.current?.capture(event.button);
      guard.current?.release(event);
      finish(sourceKeyFromMouseButton(event.button), event);
    }
    function onWheel(event: WheelEvent) {
      if (!armed || event.deltaY === 0) return;
      take(event);
      finish(sourceKeyFromWheelDelta(event.deltaY), event);
    }
    function onBlur() {
      latest.current.onStop();
    }

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("mouseup", onMouseUp, true);
    window.addEventListener("wheel", onWheel, { capture: true, passive: false });
    window.addEventListener("contextmenu", take, true);
    window.addEventListener("blur", onBlur);
    return () => {
      cancelled = true;
      void setNativeBindMouseCapture(false).catch(() => {});
      window.clearTimeout(armTimer);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("mouseup", onMouseUp, true);
      window.removeEventListener("wheel", onWheel, true);
      window.removeEventListener("contextmenu", take, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [on]);
}
