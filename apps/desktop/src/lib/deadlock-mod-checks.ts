import type { DeadlockModConflict, DeadlockModView } from "./bridge";
import { type Check, type CheckChoice, type CheckSource, GROUP_FROM } from "./checks";
import { type DeadlockModChange, type ModName, modNames, movedBeside } from "./deadlock-mods-ui";

export type DeadlockModWork = {
  change: (change: DeadlockModChange, label: string) => Promise<boolean>;
  isSettled: (key: string) => boolean;
  settle: (...keys: string[]) => void;
  unsettle: (...keys: string[]) => void;
};

/** The mods that are on and bring the same files, as the order has them now. */
export function clashesNow(
  mods: readonly DeadlockModView[],
  conflicts: readonly DeadlockModConflict[],
): DeadlockModConflict[] {
  const on = new Set(mods.filter(({ enabled }) => enabled).map(({ id }) => id));
  return conflicts.filter(({ winnerId, loserId }) => on.has(winnerId) && on.has(loserId));
}

const clashKey = (profile: string, winner: string, loser: string) =>
  `clash:${profile}:${winner}>${loser}`;

export const clashKeys = (profile: string, clashes: readonly DeadlockModConflict[]) =>
  clashes.map(({ winnerId, loserId }) => clashKey(profile, winnerId, loserId));

const oldKey = (profile: string, { id, layoutIssues = [] }: DeadlockModView) =>
  `old:${profile}:${id}:${layoutIssues.length}`;

/** Mods that share files, and mods that a Deadlock update has left behind. */
export function deadlockModChecks(
  profile: string,
  mods: readonly DeadlockModView[],
  conflicts: readonly DeadlockModConflict[],
  { change, isSettled, settle, unsettle }: DeadlockModWork,
): CheckSource {
  const checks: Check[] = [];
  const old = mods.filter(
    (mod) => mod.enabled && (mod.layoutIssues?.length ?? 0) > 0 && !isSettled(oldKey(profile, mod)),
  );
  if (old.length > 0) {
    const one = old.length === 1;
    const what = one ? old[0].name : `${old.length} mods`;
    const switched = (enabled: boolean) =>
      change({ switches: old.map(({ id }) => ({ id, enabled })) }, what);
    const keys = old.map((mod) => oldKey(profile, mod));
    checks.push({
      id: "old-mods",
      icon: "old",
      title: `${what} ${one ? "is" : "are"} older than Deadlock's last update`,
      why: `${one ? "It" : "They"} can break its menus.`,
      files: one ? undefined : old.map(({ name }) => name),
      choices: [
        {
          id: "off",
          label: one ? "Turn it off" : "Turn them off",
          run: async () =>
            (await switched(false))
              ? { said: `${what} ${one ? "is" : "are"} off`, undo: () => switched(true) }
              : null,
        },
        {
          id: "on",
          label: one ? "Keep it on" : "Keep them on",
          free: true,
          run: async () => {
            settle(...keys);
            return {
              said: `${what} ${one ? "stays" : "stay"} on`,
              undo: async () => {
                unsettle(...keys);
                return true;
              },
            };
          },
        },
      ],
    });
  }

  const nameOf = modNames(mods);
  const order = mods.map(({ id }) => id);
  const clashes = clashesNow(mods, conflicts).filter(
    ({ winnerId, loserId }) => !isSettled(clashKey(profile, winnerId, loserId)),
  );
  const note = (name: ModName, wins: boolean) =>
    [name.part, wins ? "Wins now" : null].filter(Boolean).join(" · ") || undefined;
  const asked = clashes.map(({ winnerId, loserId, sharedCount, samplePaths }): Check => {
    const winner = nameOf(winnerId);
    const loser = nameOf(loserId);
    const now = clashKey(profile, winnerId, loserId);
    const then = clashKey(profile, loserId, winnerId);
    const more = sharedCount - samplePaths.length;
    const keep: CheckChoice = {
      id: winnerId,
      label: winner.name,
      note: note(winner, true),
      on: true,
      free: true,
      run: async () => {
        settle(now);
        return {
          said: `${winner.name} still wins`,
          undo: async () => {
            unsettle(now);
            return true;
          },
        };
      },
    };
    return {
      id: `clash:${[winnerId, loserId].sort().join(":")}`,
      title: "Which mod should win?",
      why: `Both change the same ${sharedCount === 1 ? "file" : `${sharedCount} files`}, so you only see one.`,
      files: more > 0 ? [...samplePaths, `and ${more} more`] : samplePaths,
      pair: true,
      choices: [
        keep,
        {
          id: loserId,
          label: loser.name,
          note: note(loser, false),
          run: async () => {
            const next = movedBeside(order, loserId, winnerId, "before");
            settle(then);
            if (!(await change({ order: next }, loser.name))) {
              unsettle(then);
              return null;
            }
            return {
              said: `${loser.name} wins`,
              undo: async () => {
                if (!(await change({ order }, loser.name))) return false;
                unsettle(then);
                return true;
              },
            };
          },
        },
      ],
    };
  });
  const keys = clashKeys(profile, clashes);
  return {
    checks: [...checks, ...asked],
    groups:
      asked.length < GROUP_FROM
        ? []
        : [
            {
              id: "clashes",
              title: `${asked.length} pairs of mods share files`,
              of: asked.map(({ id }) => id),
              choice: {
                id: "keep-all",
                label: "Keep them all as they are",
                free: true,
                run: async () => {
                  settle(...keys);
                  return {
                    said: "The order stays as it is",
                    undo: async () => {
                      unsettle(...keys);
                      return true;
                    },
                  };
                },
              },
            },
          ],
  };
}
