import { CaretDown, Check } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { GAME_ACCENT, GAME_LABELS, GAMES, type GameId } from "../lib/game";
import { GameMark } from "./ui/Spinner";

const GAME_BADGE_STYLE: Record<GameId, { backgroundColor: string; borderColor: string }> = {
  tf2: {
    backgroundColor: "rgba(217, 132, 73, 0.16)",
    borderColor: "rgba(217, 132, 73, 0.42)",
  },
  deadlock: {
    backgroundColor: "rgba(78, 168, 153, 0.16)",
    borderColor: "rgba(78, 168, 153, 0.42)",
  },
};

/**
 * Compact header/onboarding dropdown for switching between supported games,
 * displaying each game's emblem and name.
 */
export function GameSwitcher({
  game,
  disabled = false,
  align = "left",
  onChange,
}: {
  game: GameId;
  disabled?: boolean;
  align?: "left" | "right";
  onChange: (next: GameId) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  useEffect(() => {
    if (!open) return;
    const active = menuRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]');
    (
      active ?? menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"]')
    )?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        close(true);
      }
    }
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) {
        close(false);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open, close]);

  function onMenuKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [],
    );
    if (items.length === 0) return;
    event.preventDefault();
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "ArrowDown"
        ? (current + 1) % items.length
        : (Math.max(current, 0) - 1 + items.length) % items.length;
    items[next]?.focus();
  }

  return (
    <div ref={rootRef} className="relative inline-flex shrink-0" data-testid="game-switcher">
      <button
        ref={triggerRef}
        type="button"
        data-testid="game-switch-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Switch game"
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        className="inline-flex h-8 items-center gap-2 rounded-[6px] border border-edge bg-bg px-2.5 text-[13px] font-medium text-ink transition-colors duration-150 hover:border-edge-strong hover:bg-panel-raised disabled:cursor-not-allowed disabled:opacity-50"
      >
        <GameMark game={game} size={20} className="shrink-0 text-brand" />
        <span>{GAME_LABELS[game].shortName}</span>
        <CaretDown
          size={13}
          weight="bold"
          aria-hidden="true"
          className={`shrink-0 text-ink-faint transition-transform duration-150 ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open ? (
        <div
          ref={menuRef}
          role="menu"
          aria-label="Game"
          data-testid="game-switch-menu"
          onKeyDown={onMenuKeyDown}
          className={`game-menu-panel overlay absolute top-[calc(100%+6px)] z-50 min-w-[224px] p-1.5 text-left ${
            align === "right" ? "right-0" : "left-0"
          }`}
        >
          {GAMES.map((id) => {
            const active = id === game;
            return (
              <button
                key={id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                data-testid={`game-switch-${id}`}
                onClick={() => {
                  close(active);
                  if (!active) onChange(id);
                }}
                className={`menu-row w-full justify-between gap-3 ${active ? "menu-row-current" : ""}`}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <span
                    aria-hidden="true"
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-[6px] border"
                    style={{
                      color: GAME_ACCENT[id],
                      ...GAME_BADGE_STYLE[id],
                    }}
                  >
                    <GameMark game={id} size={22} />
                  </span>
                  <span className="truncate font-medium text-ink">{GAME_LABELS[id].name}</span>
                </span>
                {active ? (
                  <Check
                    size={14}
                    weight="bold"
                    aria-hidden="true"
                    className="shrink-0"
                    style={{ color: GAME_ACCENT[id] }}
                  />
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
