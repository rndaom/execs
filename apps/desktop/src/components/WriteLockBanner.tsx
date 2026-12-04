import type { GameId } from "../lib/game";

/** The write-lock strip shown while the active game is running. */
export function WriteLockBanner({
  game = "tf2",
  running,
  degraded,
  maintenance,
}: {
  game?: GameId;
  running: boolean;
  degraded: string | null;
  maintenance?: string | null;
}) {
  if (!running && !degraded && !maintenance) {
    return null;
  }
  const tone =
    game === "deadlock"
      ? "border-brand/50 bg-brand/10 transition-colors duration-300"
      : "border-warn/50 bg-warn/10 transition-colors duration-300";
  if (degraded) {
    return (
      <div
        role="status"
        data-testid="write-lock-degraded"
        className={`t-body border-b px-4 py-2 text-center text-ink ${tone}`}
      >
        {degraded}
      </div>
    );
  }
  if (maintenance) {
    return (
      <div
        role="status"
        data-testid="maintenance-write-lock"
        className={`t-body border-b px-4 py-2 text-center text-ink ${tone}`}
      >
        {maintenance}
      </div>
    );
  }
  if (game === "deadlock") {
    return (
      <div
        role="status"
        data-testid="deadlock-write-lock"
        className={`t-body border-b px-4 py-2 text-center text-ink ${tone}`}
      >
        Deadlock is running — execs is read-only until it closes.
      </div>
    );
  }
  return (
    <div
      role="status"
      data-testid="tf2-write-lock"
      className={`t-body border-b px-4 py-2 text-center text-ink ${tone}`}
    >
      TF2 is running — settings keep drafts until it closes. Files requires Save after closing TF2.
    </div>
  );
}
