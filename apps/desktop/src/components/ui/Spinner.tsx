import type { ReactNode } from "react";
import {
  DEADLOCK_IRIS_PATH,
  DEADLOCK_OUTER_ARC_PATH,
  DEADLOCK_WEDGE_A_PATH,
  DEADLOCK_WEDGE_B_PATH,
} from "../../lib/deadlock-emblem";
import type { GameId } from "../../lib/game";
import { EMBLEM_QUADRANT_PATH, EMBLEM_TILT } from "../../lib/tf2-emblem";
import { useActiveGame } from "../GameContext";

/*
 * Flat redraws of the active game's emblem. The geometries live in
 * lib/tf2-emblem and lib/deadlock-emblem; TF2 is four-fold symmetric (quarter
 * turn loop) and Deadlock is two-fold symmetric (half-turn loop).
 */
/** The TF2 emblem as a flat, single-colour mark. */
export function Tf2Mark({
  size = 24,
  className = "",
  title,
}: {
  size?: number;
  className?: string;
  /** Accessible name when the mark stands alone. */
  title?: string;
}) {
  return (
    <svg
      viewBox="-12 -12 24 24"
      width={size}
      height={size}
      className={className || undefined}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <g transform={`rotate(${EMBLEM_TILT})`} fill="currentColor">
        {[0, 90, 180, 270].map((turn) => (
          <path key={turn} d={EMBLEM_QUADRANT_PATH} transform={`rotate(${turn})`} />
        ))}
      </g>
    </svg>
  );
}

/** The Deadlock emblem as a flat, single-colour mark. */
export function DeadlockMark({
  size = 24,
  className = "",
  title,
}: {
  size?: number;
  className?: string;
  title?: string;
}) {
  return (
    <svg
      viewBox="-12 -12 24 24"
      width={size}
      height={size}
      className={className || undefined}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <g fill="currentColor">
        {[0, 90, 180, 270].map((turn) => (
          <path key={turn} d={DEADLOCK_OUTER_ARC_PATH} transform={`rotate(${turn})`} />
        ))}
        {[
          [1, 1],
          [-1, 1],
          [1, -1],
          [-1, -1],
        ].map(([sx, sy]) => (
          <g key={`${sx},${sy}`} transform={`scale(${sx} ${sy})`}>
            <path d={DEADLOCK_WEDGE_A_PATH} />
            <path d={DEADLOCK_WEDGE_B_PATH} />
          </g>
        ))}
        <path d={DEADLOCK_IRIS_PATH} fillRule="evenodd" />
      </g>
    </svg>
  );
}

export function GameMark({
  game,
  size = 24,
  className = "",
  title,
}: {
  game: GameId;
  size?: number;
  className?: string;
  title?: string;
}) {
  return game === "deadlock" ? (
    <DeadlockMark size={size} className={className} title={title} />
  ) : (
    <Tf2Mark size={size} className={className} title={title} />
  );
}

/**
 * The app's loading indicator: the active game's emblem stepping through
 * quarter turns in the accent colour. Global reduced-motion rules stop it,
 * leaving a still emblem beside the status text.
 */
export function Spinner({
  size = 16,
  className = "",
  label,
  game,
}: {
  size?: number;
  className?: string;
  /** Accessible name when the spinner stands alone; omit when text accompanies it. */
  label?: string;
  game?: GameId;
}) {
  const activeGame = useActiveGame();
  const markGame = game ?? activeGame;
  return (
    <span
      className={`spinner ${className}`.trim()}
      data-game={markGame}
      role="img"
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-testid="spinner"
      style={{ width: size, height: size }}
    >
      <GameMark game={markGame} size={size} />
    </span>
  );
}

/** Loading text with the emblem in front, for status lines and busy buttons. */
export function Loading({
  children,
  size = 14,
  className = "",
}: {
  children: ReactNode;
  size?: number;
  className?: string;
}) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`.trim()}>
      <Spinner size={size} />
      <span>{children}</span>
    </span>
  );
}

/**
 * A whole-surface wait: a large emblem over one line of status. Used where a
 * pane or screen has nothing to show until a read finishes.
 */
export function LoadingState({
  children,
  testId,
  className = "",
}: {
  children: ReactNode;
  testId?: string;
  className?: string;
}) {
  return (
    <div
      data-testid={testId}
      role="status"
      className={`loading-state enter-fade ${className}`.trim()}
    >
      <Spinner size={40} />
      <p className="t-meta">{children}</p>
    </div>
  );
}
