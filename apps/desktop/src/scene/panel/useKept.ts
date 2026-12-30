import { useRef } from "react";

/**
 * The ids given so far for this owner. A row that shows only because the player
 * changed it stays until the owner changes, so it can't go from under the pointer.
 */
export function useKept<Id extends string>(owner: string, ids: readonly Id[]): ReadonlySet<Id> {
  const kept = useRef<{ owner: string; ids: ReadonlySet<Id> }>({ owner, ids: new Set() });
  const before = kept.current.owner === owner ? kept.current.ids : new Set<Id>();
  if (kept.current.owner !== owner || ids.some((id) => !before.has(id)))
    kept.current = { owner, ids: new Set([...before, ...ids]) };
  return kept.current.ids;
}
