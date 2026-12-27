import { useCallback, useMemo, useRef, useState } from "react";
import type { SceneState } from "../lib/bridge";
import type { SceneModChange } from "../lib/scene-ui";
import type { useSceneState } from "./useSceneState";

type Scene = Pick<
  ReturnType<typeof useSceneState<SceneState>>,
  "state" | "current" | "asked" | "asks"
>;
type Save = {
  profileId: string;
  changes: SceneModChange[];
  /** The last time the state had been asked for when the save ended. */
  ended: number | null;
};

const NONE: SceneModChange[] = [];

/** `changes`, with the ones made after them. */
export function withLater(changes: SceneModChange[], later: SceneModChange[]): SceneModChange[] {
  return [...changes.filter(({ id }) => !later.some((change) => change.id === id)), ...later];
}

function shows(state: SceneState | null, { id, enabled }: SceneModChange): boolean {
  // A removed mod is off.
  return (state?.mods.find((mod) => mod.id === id)?.enabled ?? false) === enabled;
}

/** The changes that the scene's state does not show yet. Saves end in the order they were made. */
function unread(saves: Save[], { state, current, asked }: Scene): SceneModChange[] {
  let left = NONE;
  for (const { changes, ended } of saves) {
    if (ended !== null && asked > ended) left = NONE;
    else if (ended !== null && current && changes.every((change) => shows(state, change)))
      left = left.filter(({ id }) => !changes.some((change) => change.id === id));
    else left = withLater(left, changes);
  }
  return left;
}

/**
 * Mods on their way on or off show as if they were saved. Each change stays
 * until its own save fails, or until the state was read after it.
 */
export function useSceneSaves(profileId: string, scene: Scene) {
  const [saves, setSaves] = useState<Save[]>([]);
  const list = useRef(saves);
  const { state, current, asked, asks } = scene;
  const ahead = useMemo(() => {
    const own = saves.filter((save) => save.profileId === profileId);
    const left = unread(own, { state, current, asked, asks });
    return left.length > 0 ? left : NONE;
  }, [saves, profileId, state, current, asked, asks]);

  /**
   * Shows the changes at once, and what was there before when they are not saved.
   * Resolves with what the save really changed.
   */
  const showWhile = useCallback(
    async (
      changes: SceneModChange[],
      save: () => Promise<boolean>,
    ): Promise<SceneModChange[] | null> => {
      const put = (next: Save[]) => {
        list.current = next;
        setSaves(next);
      };
      const own: Save = { profileId, changes, ended: null };
      // Nothing is left to show of those that ended before the state was last asked for.
      put([...list.current.filter(({ ended }) => ended === null || ended >= asked), own]);
      let saved = false;
      try {
        saved = await save();
      } finally {
        const at = list.current.indexOf(own);
        if (saved) own.ended = asks.current;
        else {
          // The next save that meant to turn one of these back has nothing to do.
          for (const { id, enabled } of own.changes) {
            const next = list.current
              .slice(at + 1)
              .find((later) => later.changes.some((change) => change.id === id));
            if (next)
              next.changes = next.changes.filter(
                (change) => change.id !== id || change.enabled === enabled,
              );
          }
        }
        put(list.current.filter((entry) => saved || entry !== own));
      }
      return saved ? own.changes : null;
    },
    [profileId, asked, asks],
  );
  return { ahead, showWhile };
}
