import { type PointerEvent, useEffect, useMemo, useRef } from "react";

/** The ways to end what is being tried now. */
const tried = new Set<() => void>();
/** The pointer has not moved over a choice since the last Undo. */
let resting = false;
/** How many choices there are. */
let choices = 0;

/** After an Undo the scene shows what was undone, not what the pointer still rests on. */
export function endTries() {
  resting = choices > 0;
  for (const end of [...tried]) end();
}

/** Tries something for as long as the pointer or the keyboard is on it, or until an Undo. */
export function useTry(onTry?: (here: boolean) => void) {
  const latest = useRef(onTry);
  latest.current = onTry;
  const way = useMemo(() => {
    let ended = false;
    const undone = () => {
      ended = true;
      stop();
    };
    const start = () => {
      tried.add(undone);
      latest.current?.(true);
    };
    const stop = () => {
      tried.delete(undone);
      latest.current?.(false);
    };
    return {
      mounted: () => {
        choices += 1;
        return () => {
          tried.delete(undone);
          choices -= 1;
          if (choices === 0) resting = false;
        };
      },
      handlers: {
        // A list that changes puts other rows under a pointer that rests.
        onPointerEnter: (event: PointerEvent) => {
          if (event.pointerType !== "touch" && !resting) start();
        },
        onPointerMove: (event: PointerEvent) => {
          if (!resting || event.pointerType === "touch") return;
          if (event.movementX === 0 && event.movementY === 0) return;
          resting = false;
          if (!ended) start();
        },
        onPointerLeave: () => {
          ended = false;
          stop();
        },
        onFocus: start,
        onBlur: stop,
      },
    };
  }, []);
  useEffect(() => way.mounted(), [way]);
  return way.handlers;
}
