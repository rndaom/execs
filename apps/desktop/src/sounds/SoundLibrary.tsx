import { Plus, Star } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { Loading } from "../components/ui/Spinner";
import { type SoundPlayer, soundKey } from "../hooks/useSoundPlayer";
import type { HitsoundKind } from "../lib/bridge";
import {
  SOUND_FILTERS,
  type SoundFilter,
  type SoundLibraryEntry,
  soundSourceLabel,
} from "../lib/sound-library";
import { PageLine } from "../scene/panel/Page";
import { PanelFind, PanelMore, PanelTabs } from "../scene/panel/Panel";
import { PlayButton } from "./SoundPlay";
import type { SoundLibraryState } from "./useSoundLibrary";

/** One sound of the game that the library can choose for. */
export type LibrarySlot<Id extends string> = {
  id: Id;
  /** "Hit", on the tile it uses while another one is being chosen for. */
  tag: string;
  /** "Choose a hit sound" */
  title: string;
  /** "hits", after "Use Electro for". */
  noun: string;
  has: (entry: SoundLibraryEntry) => boolean;
  /** The clips made for it come first. */
  suits?: HitsoundKind;
};

/** Every sound there is, to hear and to use for one slot. */
export function SoundLibrary<Id extends string>({
  library,
  slots,
  target,
  player,
  canPlay,
  filters = SOUND_FILTERS,
  tools,
  note,
  problem,
  importing,
  onPlay,
  onUse,
}: {
  library: SoundLibraryState;
  slots: readonly LibrarySlot<Id>[];
  target: Id;
  player: SoundPlayer;
  canPlay: (entry: SoundLibraryEntry) => boolean;
  filters?: typeof SOUND_FILTERS;
  /** Buttons after the import. */
  tools: ReactNode;
  note?: string | null;
  /** Why the last sound could not be added. */
  problem: string | null;
  importing: { busy: boolean; blocked: string | null; formats: string; run: () => void };
  onPlay: (entry: SoundLibraryEntry) => void;
  onUse: (entry: SoundLibraryEntry) => void;
}) {
  const { shown, favorites } = library;
  const slot = slots.find(({ id }) => id === target) ?? slots[0];
  const add = {
    type: "button" as const,
    disabled: importing.busy || importing.blocked !== null,
    title: importing.blocked ?? importing.formats,
    onClick: importing.run,
  };
  const missing = [
    library.stockError && ["stock", `TF2's own sounds are missing: ${library.stockError}`],
    library.comfigError && ["comfig", `comfig.app sounds are missing: ${library.comfigError}`],
  ].filter((entry) => entry !== null) as [string, string][];
  return (
    <section aria-label="Sound library" data-setting="Sound library" className="sound-library">
      <header className="sound-tools">
        <h2>{slot.title}</h2>
        <PanelTabs
          label="Show"
          tabs={filters}
          selected={library.filter}
          onSelect={(id) => library.setFilter(id as SoundFilter)}
        />
        <PanelFind placeholder="Search sounds" term={library.query} onTerm={library.setQuery} />
        <button
          {...add}
          className="page-icon"
          aria-label="Import a sound"
          aria-busy={importing.busy}
          data-testid="sounds-import"
        >
          <Plus size={20} aria-hidden="true" />
        </button>
        {tools}
      </header>
      {problem ? (
        <PageLine problem testId="sounds-pick-error">
          {problem}
        </PageLine>
      ) : null}
      {player.error ? <PageLine problem>{player.error}</PageLine> : null}
      {missing.map(([source, text]) => (
        <PageLine
          key={source}
          problem
          testId={`sounds-${source}-error`}
          actions={
            <button
              type="button"
              className="panel-link"
              disabled={library.loading}
              onClick={library.reload}
            >
              Try again
            </button>
          }
        >
          {text}
        </PageLine>
      ))}
      {note ? <PageLine testId="sounds-gamebanana-added">{note}</PageLine> : null}
      {shown.length > 0 ? (
        <ul className="sound-grid" data-testid="sounds-library">
          {shown.map((entry) => {
            const name = library.names.get(entry.id) ?? entry.label;
            const chosen = slot.has(entry);
            // The game's own sound is in many places at once; there it says nothing.
            const used =
              entry.id === "default"
                ? []
                : slots.filter((other) => other.id !== slot.id && other.has(entry));
            const other = slot.suits !== entry.madeFor ? entry.madeFor : undefined;
            const starred = favorites.has(entry.id);
            const playable = canPlay(entry);
            return (
              <li
                key={entry.id}
                data-testid={`sounds-row-${entry.id}`}
                data-chosen={chosen || undefined}
                data-used={used.length > 0 || undefined}
              >
                {playable ? (
                  <PlayButton
                    verb="Preview"
                    clipName={name}
                    playing={player.playing === soundKey(entry.pickFor(slot.suits ?? "hit"))}
                    loading={player.loading}
                    onClick={() => onPlay(entry)}
                  />
                ) : null}
                <button
                  type="button"
                  className="sound-use"
                  data-testid={`sounds-assign-${slot.id}-${entry.id}`}
                  aria-label={`Use ${name} for ${slot.noun}`}
                  aria-pressed={chosen}
                  title={[entry.label, soundSourceLabel(entry), entry.meta]
                    .filter(Boolean)
                    .join(" · ")}
                  onClick={() => {
                    if (!chosen) onUse(entry);
                  }}
                >
                  <span>
                    {entry.title ?? entry.label}
                    {entry.by ? <i>{other ? `${other} sound, ${entry.by}` : entry.by}</i> : null}
                  </span>
                  {used.length > 2 ? (
                    <small>{used.length} sounds</small>
                  ) : (
                    used.map(({ id, tag }) => <small key={id}>{tag}</small>)
                  )}
                </button>
                <button
                  type="button"
                  className="sound-star"
                  data-testid={`sounds-favorite-${entry.id}`}
                  aria-pressed={starred}
                  aria-label={`Favorite ${name}`}
                  title={starred ? "Remove from favorites" : "Add to favorites"}
                  onClick={() => library.toggleFavorite(entry.id)}
                >
                  <Star size={15} weight={starred ? "fill" : "regular"} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : library.loading ? null : (
        <p className="panel-note" data-testid="sounds-empty">
          {library.query.trim() ? (
            `Nothing found for "${library.query.trim()}".`
          ) : library.filter === "favorites" ? (
            "Star a sound to keep it here."
          ) : (
            <>
              No sounds of your own yet.{" "}
              <button {...add} className="panel-link">
                Import one
              </button>
            </>
          )}
        </p>
      )}
      {library.loading ? (
        <p className="panel-note">
          <Loading>Loading sounds…</Loading>
        </p>
      ) : library.more ? (
        <PanelMore key={shown.length} onMore={library.more} />
      ) : null}
    </section>
  );
}
