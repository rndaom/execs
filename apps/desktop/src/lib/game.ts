export type GameId = "tf2" | "deadlock";

export const GAMES: readonly GameId[] = ["tf2", "deadlock"];

export const GAME_ACCENT: Record<GameId, string> = {
  tf2: "#d98449",
  deadlock: "#4ea899",
};

export type GameCopy = {
  name: string;
  shortName: string;
  finderTitle: string;
  finderSection: string;
  finderStep: string;
  installSection: string;
  noInstall: string;
  findAction: string;
};

export const GAME_LABELS: Record<GameId, GameCopy> = {
  tf2: {
    name: "Team Fortress 2",
    shortName: "TF2",
    finderTitle: "Find your Team Fortress 2 install",
    finderSection: "TF2 location",
    finderStep: "Find TF2",
    installSection: "TF2 installation",
    noInstall: "No TF2 folder confirmed yet.",
    findAction: "Find TF2",
  },
  deadlock: {
    name: "Deadlock",
    shortName: "Deadlock",
    finderTitle: "Find your Deadlock install",
    finderSection: "Deadlock location",
    finderStep: "Find Deadlock",
    installSection: "Deadlock installation",
    noInstall: "No Deadlock folder confirmed yet.",
    findAction: "Find Deadlock",
  },
};
