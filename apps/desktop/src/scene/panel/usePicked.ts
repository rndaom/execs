import { useCallback, useRef, useState } from "react";

/**
 * Shows a choice at once while it is being saved, and the saved one again if
 * that fails. The last choice made is the one that shows.
 */
export function usePicked<T>(saved: T) {
  const [picked, setPicked] = useState<{ value: T } | null>(null);
  const latest = useRef(0);
  const pick = useCallback(async (value: T, save: () => Promise<boolean>) => {
    const mine = ++latest.current;
    setPicked({ value });
    try {
      return await save();
    } finally {
      if (mine === latest.current) setPicked(null);
    }
  }, []);
  return [picked ? picked.value : saved, pick] as const;
}
