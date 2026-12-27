import { useCallback, useEffect, useRef, useState } from "react";

const NONE: ReadonlySet<string> = new Set();

/** Which pictures are still being read. Asking again for the same one waits for the last answer. */
export function useWaits() {
  const [waits, setWaits] = useState(NONE);
  const asked = useRef(new Map<string, Promise<unknown>>());
  const track = useCallback(<T>(what: string, reading: Promise<T>): Promise<T> => {
    const { current } = asked;
    const tell = () => setWaits(new Set(current.keys()));
    const end = () => {
      if (current.get(what) !== reading) return;
      current.delete(what);
      tell();
    };
    current.set(what, reading);
    tell();
    reading.then(end, end);
    return reading;
  }, []);
  return { waits, track };
}

/** True once `on` has lasted for `delay` milliseconds, until it ends. */
export function useLong(on: boolean, delay: number): boolean {
  const [long, setLong] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setLong(true), delay);
    return () => {
      clearTimeout(timer);
      setLong(false);
    };
  }, [on, delay]);
  return on && long;
}
