import { ArrowLeft, ArrowRight, Star } from "@phosphor-icons/react";
import { type ReactNode, useEffect, useState } from "react";
import { Loading } from "../components/ui/Spinner";
import { type SoundPlayer, soundKey } from "../hooks/useSoundPlayer";
import type { HitsoundKind } from "../lib/bridge";
import {
  gameBananaAddedNote,
  type IncomingSounds,
  parseSoundPageJump,
  SOUND_FILTERS,
  SOUND_SORTS,
  type SoundFilter,
  type SoundLibraryEntry,
  soundPageLinks,
  soundSourceLabel,
} from "../lib/sound-library";
import { PageColumns } from "../scene/panel/Page";
import { PanelFind, PanelGroup, PanelPick, PanelRows, PanelTabs } from "../scene/panel/Panel";
import { PlayButton } from "./SoundPlay";
import type { SoundLibraryState } from "./useSoundLibrary";

/** One sound of the game that the library can choose for. */
export type LibrarySlot<Id extends string> = {
  id: Id;
  /** "Hit sound" */
  title: string;
  /** "hit sound", after "your" and "Use as". */
  name: string;
  /** "hits", after "Use Electro for". */
  noun: string;
  /** What it plays now. */
  sound: string;
  has: (entry: SoundLibraryEntry) => boolean;
  /** The clips made for it; without it every clip says what it was made for. */
  suits?: HitsoundKind;
};

/** More slots than fit side by side go on in the next line. */
const SLOTS_IN_LINE = 4;

/** Every sound there is, chosen for one slot at a time and heard before that. */
export function SoundLibrary<Id extends string>({
  library,
  slots,
  target,
  onTarget,
  player,
  canPlay,
  filters = SOUND_FILTERS,
  preview,
  added = null,
  onAddedSeen,
  pickError,
  onPlay,
  onUse,
  onOpenCredits,
}: {
  library: SoundLibraryState;
  slots: readonly LibrarySlot<Id>[];
  target: Id;
  onTarget: (id: Id) => void;
  player: SoundPlayer;
  canPlay: boolean;
  filters?: typeof SOUND_FILTERS;
  /** The preview volume, in reach at any scroll position. */
  preview: ReactNode;
  added?: IncomingSounds | null;
  onAddedSeen?: () => void;
  pickError: string | null;
  onPlay: (entry: SoundLibraryEntry) => void;
  onUse: (entry: SoundLibraryEntry) => void;
  onOpenCredits: () => void;
}) {
  const { paged, favorites, count, total } = library;
  const slot = slots.find(({ id }) => id === target) ?? slots[0];
  const shown = filters.map((option) =>
    option.id === "favorites" && favorites.size
      ? { ...option, label: `Favorites ${favorites.size}` }
      : option,
  );
  return (
    <>
      <div className="sound-tools">
        <PanelPick
          label="Choosing for"
          wrap={slots.length > SLOTS_IN_LINE ? "words" : undefined}
          options={slots.map(({ id, title }) => ({ id, label: title }))}
          value={target}
          onPick={onTarget}
        />
        <PanelTabs
          label="Show"
          tabs={shown}
          selected={library.filter}
          onSelect={(id) => library.setFilter(id as SoundFilter)}
        />
        <PanelFind sorts={SOUND_SORTS} sort={library.sort} onSort={library.setSort} />
        <div className="sound-status">
          <p className="panel-note" aria-live="polite">
            {slot.title}: {slot.sound} ·{" "}
            {library.loading ? (
              <Loading>Loading sounds…</Loading>
            ) : count === total ? (
              `${total} sounds`
            ) : (
              `${count} of ${total} sounds`
            )}
          </p>
          {preview}
        </div>
      </div>
      {pickError ? (
        <p data-testid="sounds-pick-error" role="alert" className="panel-note text-warn">
          {pickError}
        </p>
      ) : null}
      {added ? (
        <p data-testid="sounds-gamebanana-added" role="status" className="panel-note">
          {gameBananaAddedNote(added)}{" "}
          <button type="button" className="panel-link" onClick={onAddedSeen}>
            Dismiss
          </button>
        </p>
      ) : null}
      {library.stockError || library.comfigError ? (
        <p className="panel-note text-warn" role="alert">
          {library.stockError ? (
            <span data-testid="sounds-stock-error">
              TF2's own sounds are missing: {library.stockError}{" "}
            </span>
          ) : null}
          {library.comfigError ? (
            <span data-testid="sounds-comfig-error">
              comfig.app sounds are missing: {library.comfigError}{" "}
            </span>
          ) : null}
          <button
            type="button"
            className="panel-link"
            disabled={library.loading}
            onClick={library.reload}
          >
            Try again
          </button>
        </p>
      ) : null}
      {count === 0 ? (
        <p className="panel-note" data-testid="sounds-empty">
          {library.query.trim()
            ? `Nothing found for "${library.query.trim()}".`
            : library.filter === "favorites"
              ? "Star a sound to keep it here."
              : "No sounds here yet."}
        </p>
      ) : (
        <PageColumns flow>
          <PanelGroup>
            <PanelRows testId="sounds-library">
              {paged.entries.map((entry) => {
                const note = [
                  soundSourceLabel(entry),
                  ...slots.map((other) =>
                    other !== slot && other.has(entry) ? `your ${other.name}` : null,
                  ),
                  entry.meta,
                  entry.madeFor && entry.madeFor !== slot.suits
                    ? `made as a ${entry.madeFor} sound`
                    : null,
                ];
                return (
                  <SoundRow
                    key={entry.id}
                    entry={entry}
                    name={library.names.get(entry.id) ?? entry.label}
                    note={note.filter(Boolean).join(" · ")}
                    slot={slot}
                    chosen={slot.has(entry)}
                    favorite={favorites.has(entry.id)}
                    playing={player.playing === soundKey(entry.pickFor(slot.suits ?? "hit"))}
                    canPlay={canPlay && library.available(entry)}
                    onPlay={() => onPlay(entry)}
                    onUse={() => onUse(entry)}
                    onFavorite={() => library.toggleFavorite(entry.id)}
                  />
                );
              })}
            </PanelRows>
          </PanelGroup>
        </PageColumns>
      )}
      <div className="sound-foot">
        {paged.pageCount > 1 ? (
          <SoundPages
            page={paged.page}
            pageCount={paged.pageCount}
            shown={`${paged.first}–${paged.last} of ${count}`}
            onPage={(next) => {
              library.setPage(next);
              document.getElementById("sound-library")?.scrollIntoView?.({ block: "start" });
            }}
          />
        ) : null}
        <p className="panel-note">
          <button type="button" className="panel-link" onClick={onOpenCredits}>
            comfig.app
          </button>{" "}
          sounds belong to their creators.
        </p>
      </div>
    </>
  );
}

function SoundRow({
  entry,
  name,
  note,
  slot,
  chosen,
  favorite,
  playing,
  canPlay,
  onPlay,
  onUse,
  onFavorite,
}: {
  entry: SoundLibraryEntry;
  /** Tells sounds of the same name apart. */
  name: string;
  note: string;
  slot: LibrarySlot<string>;
  chosen: boolean;
  favorite: boolean;
  playing: boolean;
  canPlay: boolean;
  onPlay: () => void;
  onUse: () => void;
  onFavorite: () => void;
}) {
  return (
    <li className="sound-row" data-testid={`sounds-row-${entry.id}`}>
      <PlayButton
        verb="Preview"
        clipName={name}
        playing={playing}
        disabled={!canPlay}
        onClick={onPlay}
      />
      <button
        type="button"
        className="panel-row"
        data-testid={`sounds-assign-${slot.id}-${entry.id}`}
        aria-label={`Use ${name} for ${slot.noun}`}
        aria-pressed={chosen}
        title={chosen ? undefined : `Use as ${slot.name}`}
        onClick={() => {
          if (!chosen) onUse();
        }}
      >
        <span className="panel-row-text">
          <b>{entry.label}</b>
          <small>{note}</small>
        </span>
      </button>
      <button
        type="button"
        className="sound-star"
        data-testid={`sounds-favorite-${entry.id}`}
        aria-pressed={favorite}
        aria-label={`Favorite ${name}`}
        title={favorite ? "Remove from favorites" : "Add to favorites"}
        onClick={onFavorite}
      >
        <Star size={15} weight={favorite ? "fill" : "regular"} aria-hidden="true" />
      </button>
    </li>
  );
}

function SoundPages({
  page,
  pageCount,
  shown,
  onPage,
}: {
  page: number;
  pageCount: number;
  shown: string;
  onPage: (page: number) => void;
}) {
  const [jump, setJump] = useState(String(page + 1));
  useEffect(() => setJump(String(page + 1)), [page]);
  const jumpPage = parseSoundPageJump(jump, pageCount);
  return (
    <nav aria-label="Sound library pages" data-testid="sounds-pagination" className="sound-pages">
      <button
        type="button"
        aria-label="Previous sound page"
        disabled={page === 0}
        onClick={() => onPage(page - 1)}
      >
        <ArrowLeft size={15} />
      </button>
      {soundPageLinks(page, pageCount).map((link) =>
        typeof link === "number" ? (
          <button
            key={link}
            type="button"
            className="tnum"
            aria-label={`Sound page ${link}`}
            aria-current={link === page + 1 ? "page" : undefined}
            onClick={() => onPage(link - 1)}
          >
            {link}
          </button>
        ) : (
          <span key={link} aria-hidden="true">
            …
          </span>
        ),
      )}
      <button
        type="button"
        aria-label="Next sound page"
        disabled={page >= pageCount - 1}
        onClick={() => onPage(page + 1)}
      >
        <ArrowRight size={15} />
      </button>
      {pageCount > 7 ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (jumpPage !== null) onPage(jumpPage);
          }}
        >
          <label htmlFor="sounds-page-jump">Page</label>
          <input
            id="sounds-page-jump"
            type="text"
            inputMode="numeric"
            pattern="[0-9]+"
            value={jump}
            aria-label={`Sound page number, 1 to ${pageCount}`}
            aria-invalid={jump !== "" && jumpPage === null ? true : undefined}
            className="panel-number tnum"
            onChange={(event) => setJump(event.target.value)}
          />
          <button
            type="submit"
            className="panel-link"
            disabled={jumpPage === null || jumpPage === page}
          >
            Go
          </button>
        </form>
      ) : null}
      <span className="tnum" aria-live="polite">
        {shown}
      </span>
    </nav>
  );
}
