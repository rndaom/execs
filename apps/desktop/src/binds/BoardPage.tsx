import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useFoundSetting } from "../scene/panel/found";
import { Page } from "../scene/panel/Page";
import { useKept } from "../scene/panel/useKept";
import { ActionFinder, WaitingForKey } from "./ActionFinder";
import { Board, type KeyFace } from "./Board";
import type { Choice, Found } from "./choices";
import { keysOffTheDrawing } from "./keys";
import type { BoardState, Target } from "./useBoard";
import "./keyboard.css";

const NO_KEYS: readonly string[] = [];

/** Binds as a keyboard and mouse, with a search for what they do. */
export function BoardPage<T extends Target, C extends Choice>({
  board,
  testId,
  place,
  bound,
  faces,
  titles,
  fixed,
  choices,
  whereIs,
  more,
  waitingTools,
  above,
  below,
  menu,
  question,
  onRecord,
  onFound,
}: {
  board: BoardState<T>;
  testId: string;
  /** The profile and page, whose keys stay in sight. */
  place: string;
  /** Every key that does something. */
  bound: readonly string[];
  faces: (key: string) => KeyFace | undefined;
  titles: (key: string) => string | undefined;
  fixed: (key: string) => boolean;
  choices: (term: string) => Found<C>;
  /** Where a setting chosen in All settings is; null when it is none of a key. */
  whereIs: (name: string) => { keys: readonly string[]; term: string } | null;
  /** The menu at the end of the title. */
  more?: ReactNode;
  waitingTools?: ReactNode;
  above?: ReactNode;
  /** Right below the keys. */
  below?: ReactNode;
  /** The menu of a key. */
  menu: (key: string) => ReactNode;
  /** What to ask about a key that is taken. */
  question: () => ReactNode;
  /** Waits for a key for something that has none. */
  onRecord: (choice: C) => void;
  /** Something is shown on its keys. */
  onFound?: (name: string) => void;
}) {
  const { refs, recording, taken, find, shown, selected, canRecord } = board;
  const [hovered, setHovered] = useState<C | null>(null);

  // An action chosen in All settings: its key gets the keyboard, or the search
  // for it when it has none.
  const found = useFoundSetting("Binds");
  const spot = found ? whereIs(found.name) : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only another action is shown again.
  useEffect(() => {
    if (!found || !spot) return;
    board.settle();
    if (spot.keys.length === 0) {
      board.search(spot.term);
      return;
    }
    board.show(spot.keys);
    onFound?.(found.name);
  }, [found]);

  const { groups, typed } = useMemo(() => choices(find.term), [choices, find.term]);
  const offered = find.open ? groups : [];
  const searching = find.open && find.term.trim().length > 0;
  const target = recording ?? taken?.target ?? null;
  const lit = recording
    ? recording.from
      ? [recording.from]
      : NO_KEYS
    : find.open
      ? (hovered?.keys ?? NO_KEYS)
      : shown;
  // A key without a place on the drawing stays until the page is left, to give
  // it something else to do.
  const others = useKept(
    place,
    keysOffTheDrawing(bound).map(({ key }) => key),
  );

  return (
    <Page
      title="Binds"
      testId={testId}
      actions={
        <>
          {target ? (
            <WaitingForKey
              box={refs.waiting}
              name={target.name}
              hint={recording ? (board.hint ?? "Press or click a key") : null}
              tools={recording ? waitingTools : null}
              onStop={board.stopRecording}
            />
          ) : (
            <ActionFinder
              input={refs.finder}
              setting={spot?.keys.length === 0 ? found?.name : find.term || undefined}
              term={find.term}
              open={find.open}
              groups={offered}
              typed={typed}
              disabled={!canRecord}
              onTerm={board.search}
              onOpen={() => {
                if (find.open) return;
                board.settle();
                board.search("");
              }}
              onClose={board.closeSearch}
              onActive={setHovered}
              onPick={(choice) => {
                if (choice.keys.length === 0) {
                  onRecord(choice);
                  return;
                }
                board.settle();
                board.show(choice.keys);
                board.focus(choice.keys[0]);
                onFound?.(choice.label);
              }}
            />
          )}
          {more}
        </>
      }
    >
      {above}
      <div ref={refs.keys} className="binds" data-waiting={recording !== null}>
        <Board
          faces={faces}
          titles={titles}
          settings={(key) => (spot?.keys.includes(key) ? found?.name : faces(key)?.name)}
          fixed={fixed}
          others={keysOffTheDrawing(others)}
          cursor={spot?.keys[0] ?? board.cursor}
          selected={selected ?? taken?.key ?? null}
          lit={new Set(lit)}
          among={
            searching
              ? new Set(offered.flatMap((group) => group.choices.flatMap(({ keys }) => keys)))
              : null
          }
          disabled={!canRecord}
          onCursor={board.reach}
          onKey={board.press}
        />
        {below}
        {selected ? menu(selected) : null}
        {taken ? question() : null}
      </div>
      {board.notice ? (
        <p role="status" data-testid="bind-notice" className="panel-note text-warn">
          {board.notice}
        </p>
      ) : null}
    </Page>
  );
}
