import { GAME_LABELS, type GameId } from "../lib/game";
import { GameMark } from "./ui/Spinner";

const FRAME_STYLE: Record<GameId, { backgroundColor: string; borderColor: string }> = {
  tf2: {
    backgroundColor: "rgba(217, 132, 73, 0.12)",
    borderColor: "rgba(217, 132, 73, 0.4)",
  },
  deadlock: {
    backgroundColor: "rgba(78, 168, 153, 0.12)",
    borderColor: "rgba(78, 168, 153, 0.4)",
  },
};

/**
 * Brief full-window emblem veil while switching games so the change in
 * accent colour, logo, sidebar navigation and pane reads cleanly.
 */
export function GameSwitchOverlay({ game, phase }: { game: GameId; phase: "in" | "out" }) {
  return (
    <div
      data-testid="game-switch-overlay"
      data-phase={phase}
      aria-hidden="true"
      className="game-switch-veil pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-bg/95 backdrop-blur-sm"
    >
      <div className="flex flex-col items-center gap-4 text-center">
        <div
          className="game-switch-mark flex size-28 items-center justify-center rounded-full border text-brand"
          style={FRAME_STYLE[game]}
        >
          <GameMark game={game} size={72} />
        </div>
        <div className="game-switch-label flex flex-col items-center gap-2">
          <span className="h-0.5 w-7 rounded-full bg-brand" />
          <p className="text-[20px] font-semibold tracking-tight text-ink">
            {GAME_LABELS[game].name}
          </p>
        </div>
      </div>
    </div>
  );
}
