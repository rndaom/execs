import { useCallback, useEffect, useRef, useState } from "react";

/** Resolves once everything that was set until now is on screen, or this is gone. */
export function useCommitted(): () => Promise<void> {
  const [asked, setAsked] = useState(0);
  const count = useRef(0);
  const waiting = useRef<{ at: number; go: () => void }[]>([]);
  const gone = useRef(false);
  useEffect(() => {
    const ready = waiting.current.filter(({ at }) => at <= asked);
    waiting.current = waiting.current.filter(({ at }) => at > asked);
    for (const { go } of ready) go();
  }, [asked]);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      for (const { go } of waiting.current.splice(0)) go();
    };
  }, []);
  return useCallback(
    () =>
      new Promise<void>((go) => {
        if (gone.current) {
          go();
          return;
        }
        count.current += 1;
        waiting.current.push({ at: count.current, go });
        setAsked(count.current);
      }),
    [],
  );
}
