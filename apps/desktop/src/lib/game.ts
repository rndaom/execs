export type GameId = "tf2" | "deadlock";

export const GAMES: readonly GameId[] = ["tf2", "deadlock"];

export const GAME_ACCENT: Record<GameId, string> = {
  tf2: "#d98449",
  deadlock: "#4ea899",
};

export type GameCopy = {
  name: string;
  shortName: string;
  installSection: string;
  noInstall: string;
  findAction: string;
};

export const GAME_LABELS: Record<GameId, GameCopy> = {
  tf2: {
    name: "Team Fortress 2",
    shortName: "TF2",
    installSection: "TF2 folder",
    noInstall: "No TF2 folder confirmed yet.",
    findAction: "Find TF2",
  },
  deadlock: {
    name: "Deadlock",
    shortName: "Deadlock",
    installSection: "Deadlock installation",
    noInstall: "No Deadlock folder confirmed yet.",
    findAction: "Find Deadlock",
  },
};
