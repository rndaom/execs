import type { Check, Said } from "./checks";

type LaunchSync = {
  profileOptions: string;
  steamOptions: string | null;
  inSync: boolean;
  steamRunning: boolean;
};

/** Steam and the profile have different launch options, and the game gets Steam's. */
export function launchCheck(
  sync: LaunchSync | null,
  profile: string,
  use: (whose: "profile" | "steam") => Promise<Said | null>,
  { game, asked = false }: { game: "TF2" | "Deadlock"; asked?: boolean },
): Check | null {
  if (!sync || sync.inSync || sync.steamOptions === null) return null;
  const restarts = sync.steamRunning;
  return {
    id: "launch",
    title: "Which launch options?",
    why: `Steam and ${profile} don't have the same ones.`,
    pair: true,
    foot: asked
      ? `${game} starts right after. Steam's keeps them for ${profile} too.`
      : `Steam's keeps them for ${profile} too.`,
    choices: [
      {
        id: "profile",
        label: `${profile}'s`,
        code: sync.profileOptions,
        note: asked && restarts ? "Restarts Steam; downloads and chat pause" : undefined,
        blocked: !asked && restarts ? "Close Steam first" : undefined,
        run: () => use("profile"),
      },
      { id: "steam", label: "Steam's", code: sync.steamOptions, run: () => use("steam") },
    ],
  };
}
