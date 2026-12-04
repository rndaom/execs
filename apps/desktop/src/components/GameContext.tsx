import { createContext, useContext } from "react";
import type { GameId } from "../lib/game";

export const GameContext = createContext<GameId>("tf2");

export function useActiveGame(): GameId {
  return useContext(GameContext);
}
