import type { DeadlockGameinfo } from "./bridge";
import type { Check, CheckChoice } from "./checks";

const lines = (count: number) => (count === 1 ? "1 line" : `${count} lines`);

/**
 * What stands between the profile and the game: "finish" and "repair" are what
 * Launch does first by itself, and "wait" ends without any of them.
 */
export function gameinfoFix(gameinfo: DeadlockGameinfo): "finish" | "repair" | "wait" | null {
  const { state, modsOff, replaced, updating, unfinished } = gameinfo;
  // The game folder can hold parts of two profiles, so nothing else in it counts yet.
  if (unfinished && !updating) return "finish";
  if (modsOff || replaced || state === "updated") return updating ? "wait" : "repair";
  return null;
}

export type GameinfoWork = {
  onFinish: () => Promise<boolean>;
  onRepair: () => Promise<boolean>;
  /** Opens the file in Files. */
  onOpen: () => void;
  isSettled: (key: string) => boolean;
  settle: (key: string) => void;
  unsettle: (key: string) => void;
};

/** What the player should know or decide about the profile's gameinfo.gi. */
export function gameinfoChecks(
  gameinfo: DeadlockGameinfo,
  profile: { id: string; name: string },
  { onFinish, onRepair, onOpen, isSettled, settle, unsettle }: GameinfoWork,
): Check[] {
  const { state, changes, sure, checked, modsOff, replaced, updating, unfinished } = gameinfo;
  const fix = gameinfoFix(gameinfo);
  if (fix === "finish")
    return [
      {
        id: "gameinfo:finish",
        icon: "damaged",
        title: `${unfinished} is only partly in the game`,
        why: "A change was cut off halfway.",
        choices: [
          {
            id: "finish",
            label: "Finish it",
            run: async () => ((await onFinish()) ? { said: `${unfinished} is complete` } : null),
          },
        ],
      },
    ];
  const files = changes.map(
    ({ key, yours, fits }) =>
      `${key} ${yours ?? "removed"}${fits || state === "yours" ? "" : " · doesn't fit any more"}`,
  );
  const open: CheckChoice = {
    id: "open",
    label: "Look at the file",
    free: true,
    run: async () => {
      onOpen();
      return null;
    },
  };
  const key = (what: string) => `gameinfo:${profile.id}:${what}`;
  const leave = (what: string, label: string, said: string): CheckChoice => ({
    id: "leave",
    label,
    free: true,
    run: async () => {
      settle(key(what));
      return {
        said,
        undo: async () => {
          unsettle(key(what));
          return true;
        },
      };
    },
  });
  const found: Check[] = [];
  const fitting = changes.some(({ fits }) => fits);
  const wrote = JSON.stringify(changes.map(({ key: name, yours }) => [name, yours]));
  if (fix)
    found.push({
      id: "gameinfo:off",
      icon: "off",
      title: modsOff ? "Your mods are off" : "Some of your settings are off",
      why: replaced
        ? `The last Deadlock update turned them off.${fitting && !sure ? " Some lines may be Deadlock's older ones." : ""}`
        : "gameinfo.gi was replaced.",
      files,
      choices: [
        {
          id: "repair",
          label: "Turn them on again",
          note: changes.length > 0 ? "Keeps your changes in gameinfo.gi" : undefined,
          blocked: updating ? "Steam is updating Deadlock" : undefined,
          run: async () =>
            (await onRepair()) ? { said: modsOff ? "Mods are on" : "Your settings are on" } : null,
        },
      ],
    });
  else if (changes.length > 0 && (state !== "yours" || fitting) && !isSettled(key(wrote)))
    found.push({
      id: "gameinfo:lines",
      icon: "file",
      title: `${lines(changes.length)} of yours ${changes.length === 1 ? "isn't" : "aren't"} in gameinfo.gi`,
      why: sure ? "The file was replaced." : "Some may be Deadlock's older ones.",
      files,
      choices: [
        {
          id: "repair",
          label: changes.length === 1 ? "Put it back" : "Put them back",
          blocked: updating ? "Steam is updating Deadlock" : undefined,
          run: async () => ((await onRepair()) ? { said: "Your lines are back" } : null),
        },
        leave(wrote, "Leave the file as it is", "gameinfo.gi stays as it is"),
      ],
    });
  else if (changes.length > 0 && !isSettled(key(wrote)))
    found.push({
      id: "gameinfo:misfit",
      icon: "file",
      title: `${lines(changes.length)} of yours ${changes.length === 1 ? "doesn't" : "don't"} fit gameinfo.gi`,
      why: "Deadlock's new file has no place for them.",
      files,
      choices: [open, leave(wrote, "Go on without them", "gameinfo.gi stays as it is")],
    });
  const sections = checked.join(", ");
  if (checked.length > 0 && !isSettled(key(sections)))
    found.push({
      id: "gameinfo:checked",
      icon: "file",
      title: "Matchmaking may refuse your gameinfo.gi",
      why: `${sections} ${checked.length === 1 ? "differs" : "differ"} from Deadlock's own.`,
      choices: [open, leave(sections, "Keep it", "Your gameinfo.gi stays")],
    });
  return found;
}
