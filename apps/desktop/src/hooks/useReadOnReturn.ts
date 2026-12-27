import { useCallback, useEffect, useRef } from "react";

/** The least time between two reads of the profile. */
export const READ_AGAIN_MS = 5000;

/**
 * Coming back to execs reads the profile again, for what was changed outside it
 * in the meantime. While `blocked` or during a save the read waits; one that
 * began after the return anyway, such as the one behind that save, does instead.
 */
export function useReadOnReturn({
  blocked,
  saving,
  read,
}: {
  blocked: boolean;
  /** Asked at the last moment: a save can start before `blocked` says so. */
  saving: () => boolean;
  read: () => void;
}) {
  const latest = useRef({ blocked, saving, read });
  latest.current = { blocked, saving, read };
  const returned = useRef(false);
  const lastRead = useRef(Number.NEGATIVE_INFINITY);
  const timer = useRef<number | undefined>(undefined);
  /** Call it where a read of the profile begins. */
  const reading = useCallback(() => {
    lastRead.current = performance.now();
    returned.current = false;
  }, []);

  const go = useCallback(() => {
    window.clearTimeout(timer.current);
    if (!returned.current || latest.current.blocked || latest.current.saving()) return;
    const wait = lastRead.current + READ_AGAIN_MS - performance.now();
    if (wait > 0) {
      timer.current = window.setTimeout(go, wait);
      return;
    }
    reading();
    latest.current.read();
  }, [reading]);

  useEffect(() => {
    const onFocus = () => {
      returned.current = true;
      go();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearTimeout(timer.current);
    };
  }, [go]);
  useEffect(() => {
    if (!blocked) go();
  }, [blocked, go]);
  return reading;
}
