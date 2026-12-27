import type { ModRecord } from "../lib/bridge";
import type { SceneModChange } from "../lib/scene-ui";
import { CHANGED_SINCE, nextStepId, type useSceneUndo } from "./useSceneUndo";

const REMOVED_SINCE = "It was removed since.";

/** Switches mods, after removing others, in one save. `onDone` gets each one as it is switched. */
export type SetMods = (
  changes: SceneModChange[],
  more?: { remove?: string[]; onDone?: (change: SceneModChange) => void },
) => Promise<boolean>;

type ModWrites = {
  /** The profile's mods as they are now. */
  records: () => readonly ModRecord[];
  onSetMods: SetMods;
  /**
   * Shows the changes while they are saved. Resolves with what the save really
   * changed, or null when it failed.
   */
  show?: (
    changes: SceneModChange[],
    save: () => Promise<boolean>,
  ) => Promise<SceneModChange[] | null>;
};

/**
 * The changes to the profile's mods that Undo can take back, the same from Home
 * and from Mods. Removing a mod isn't one: no copy of it is kept.
 */
export function modSteps(
  undo: Pick<ReturnType<typeof useSceneUndo>, "add">,
  {
    records,
    onSetMods,
    show = async (changes, save) => ((await save()) ? changes : null),
  }: ModWrites,
) {
  const here = (id: string) => records().some((mod) => mod.id === id);
  return {
    /** Turns mods on and off. */
    set(changes: SceneModChange[], label: string): Promise<boolean> {
      if (changes.length === 0) return Promise.resolve(false);
      let did: SceneModChange[] = [];
      const done: SceneModChange[] = [];
      const saving = show(changes, () =>
        onSetMods(changes, { onDone: (change) => done.push(change) }),
      );
      const made = saving.then((saved) => {
        // One that failed halfway leaves the ones before it changed.
        did = saved ?? done;
        return did.length > 0;
      });
      undo.add({
        id: nextStepId(),
        label,
        made,
        undo: async () => {
          const back = did
            .filter(({ id, enabled }) =>
              records().some((mod) => mod.id === id && !mod.inactivePack === enabled),
            )
            .map(({ id, enabled }) => ({ id, enabled: !enabled }))
            .reverse();
          if (back.length === 0)
            return { gone: did.some(({ id }) => here(id)) ? CHANGED_SINCE : REMOVED_SINCE };
          return (await show(back, () => onSetMods(back))) !== null;
        },
      });
      return saving.then((saved) => saved !== null && saved.length > 0);
    },
    /** Mods that were just installed, and what was turned off for them in the same save. */
    installed(label: string, packs: readonly ModRecord[], turnedOff: SceneModChange[] = []) {
      let tried = false;
      undo.add({
        id: nextStepId(),
        label,
        made: Promise.resolve(true),
        undo: async () => {
          const own = packs.map(({ id }) => id).filter(here);
          if (own.length === 0 && !tried) return { gone: REMOVED_SINCE };
          tried = true;
          const before = turnedOff
            .filter(({ id }) => records().some((mod) => mod.id === id && mod.inactivePack))
            .map(({ id }) => ({ id, enabled: true }));
          const back = [...own.map((id) => ({ id, enabled: false })), ...before];
          return (await show(back, () => onSetMods(before, { remove: own }))) !== null;
        },
      });
    },
  };
}
