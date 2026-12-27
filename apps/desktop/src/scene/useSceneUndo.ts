import { createContext, useCallback, useEffect, useRef, useState } from "react";
import { useCommitted } from "../hooks/useCommitted";
import { endTries } from "./panel/useTry";

/**
 * True once the change is taken back, false when that did not work now, or the
 * reason why it can never work any more.
 */
export type Undone = boolean | { gone: string };

export const CHANGED_SINCE = "It was changed again since.";

export type UndoStep = {
  id: number;
  label: string;
  /** Takes the change back. */
  undo: () => Promise<Undone>;
  /**
   * For a change that is made at once: whether it worked. Nothing is taken back
   * before that is known. "final" is a change nothing can take back, so the
   * older steps with its key go with it.
   */
  made?: Promise<boolean | "final">;
  key?: string;
  /** Only the newest step with this key can be taken back. */
  only?: boolean;
};

type Listed = UndoStep & { going: boolean };

const MAX_STEPS = 30;
let lastId = 0;
export const nextStepId = () => ++lastId;

/**
 * The way back from each change made on Home and the pages, in the order they
 * were made, for as long as the app is open. A step is there from the moment of
 * its change. Each Undo takes the newest one that is not being taken back yet.
 */
export function useSceneUndo(
  profileId: string | null,
  /** Tells why a step went without being taken back. */
  onGone?: (label: string, reason: string) => void,
) {
  const [steps, setSteps] = useState<readonly Listed[]>([]);
  const list = useRef(steps);
  const tell = useRef(onGone);
  tell.current = onGone;
  const committed = useCommitted();
  const put = useCallback((change: (current: readonly Listed[]) => readonly Listed[]) => {
    list.current = change(list.current);
    setSteps(list.current);
  }, []);
  const clear = useCallback(() => {
    if (list.current.length > 0) put(() => []);
  }, [put]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another profile's changes are not this one's to undo.
  useEffect(clear, [profileId]);

  const drop = useCallback(
    (id: number) => {
      if (list.current.some((step) => step.id === id))
        put((current) => current.filter((step) => step.id !== id));
    },
    [put],
  );
  const add = useCallback(
    (step: UndoStep) => {
      put((current) => [...current, { ...step, going: false }].slice(-MAX_STEPS));
      void step.made?.then((made) => {
        if (!made) drop(step.id);
        else if (step.key && (made === "final" || step.only))
          put((current) => {
            const at = current.findIndex(({ id }) => id === step.id);
            return current.filter(
              ({ key }, index) => key !== step.key || (made === "final" ? index > at : index >= at),
            );
          });
      });
    },
    [put, drop],
  );
  /** The newest step, whose change may still go on. */
  const newest = useCallback(() => list.current.at(-1)?.id, []);

  // A change that is made at once can stand on everything before it, so it waits until
  // all of that is taken back. Settings only wait for such a change.
  const all = useRef<Promise<boolean> | null>(null);
  const atOnce = useRef<Promise<boolean> | null>(null);
  const undo = useCallback(async () => {
    const step = list.current.filter(({ going }) => !going).at(-1);
    if (!step) return;
    endTries();
    const mark = (going: boolean) =>
      put((current) =>
        current.map((entry) => (entry.id === step.id ? { ...entry, going } : entry)),
      );
    mark(true);
    const before = step.made ? all.current : atOnce.current;
    const take = async (): Promise<Undone> => {
      if (before) {
        if (!(await before)) return false;
        await committed();
      }
      if (step.made) {
        if (!(await step.made)) return true;
        await committed();
      }
      return step.undo();
    };
    const going = take().catch(() => false as const);
    const wait = (chain: typeof all, ended: Promise<boolean>) => {
      chain.current = ended;
      void ended.then(() => {
        if (chain.current === ended) chain.current = null;
      });
    };
    const ended = going.then((done) => done !== false);
    const earlier = all.current;
    if (step.made) wait(atOnce, ended);
    wait(
      all,
      earlier ? Promise.all([earlier, ended]).then((every) => !every.includes(false)) : ended,
    );
    const done = await going;
    if (done === false) {
      mark(false);
      return;
    }
    drop(step.id);
    if (done !== true) tell.current?.(step.label, done.gone);
  }, [put, drop, committed]);

  const label = steps.filter(({ going }) => !going).at(-1)?.label ?? null;
  return { label, add, drop, clear, newest, undo };
}

/** The one list of steps that Home and the pages add to. */
export const UndoContext = createContext<ReturnType<typeof useSceneUndo>>({
  label: null,
  add: () => {},
  drop: () => {},
  clear: () => {},
  newest: () => undefined,
  undo: async () => {},
});
