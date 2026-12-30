import { CaretDown, CaretUp } from "@phosphor-icons/react";
import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useRef,
} from "react";
import { bindKeyLabel } from "../lib/binds-ui";
import { type DrawnKey, KEYBOARD, keyBeside, MOUSE, type Way } from "./keys";
import { type KeyModifier, modifierHeld } from "./useKeyRecorder";

/** What a key has written on it. */
export type KeyFace = {
  /** Everything it does, in full. */
  name: string;
  /** Each thing it does by itself, in as few letters as a key has room for. */
  words: readonly string[];
  /** What it does together with another key. */
  held?: { key: string; word: string };
  /** Whether it moves, fights or changes weapon. */
  main: boolean;
};

const words = (text: string) => ({
  "data-long": /^[a-z]{8,}!?$/i.test(text),
  children: text,
});

/** What it does, in the order that counts: a wide key has room for all of it. */
function Does({ face: { words: all, held }, wide }: { face: KeyFace; wide: boolean }) {
  if (all.length === 0 && held)
    return (
      <b data-lines>
        <i>{held.key}</i>
        <span {...words(held.word)} />
      </b>
    );
  if (all.length === 1) return <b {...words(all[0])} />;
  if (wide)
    return (
      <b data-lines>
        <span>
          {all[0]}
          <i>, {all.slice(1).join(", ")}</i>
        </span>
      </b>
    );
  const line = (text: string) => ({ "data-long": text.length > 8, children: text });
  return (
    <b data-lines>
      <span {...line(all[0])} />
      <i {...line(all.length === 2 ? all[1] : `+${all.length - 1}`)} />
    </b>
  );
}

/** The keyboard and mouse with what each key does. */
export function Board({
  faces,
  titles,
  settings,
  fixed,
  others,
  cursor,
  selected,
  lit,
  among,
  disabled,
  onCursor,
  onKey,
}: {
  /** Nothing for a key that is free. */
  faces: (key: string) => KeyFace | undefined;
  /** Where the bind of a key comes from. */
  titles: (key: string) => string | undefined;
  /** What a search from All settings calls it. */
  settings: (key: string) => string | undefined;
  /** Whether a key is only shown. */
  fixed: (key: string) => boolean;
  /** Keys that aren't on the drawing. */
  others: readonly DrawnKey[];
  /** The key that Tab goes to. */
  cursor: string;
  /** The key whose menu is open. */
  selected: string | null;
  /** Keys to point out. */
  lit: ReadonlySet<string>;
  /** Keys that stay clear while the others step back. */
  among: ReadonlySet<string> | null;
  disabled: boolean;
  onCursor: (key: string) => void;
  onKey: (key: string, modifier?: KeyModifier) => void;
}) {
  const board = useRef<HTMLDivElement | null>(null);

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    // The Enter that closed a key's menu must not open it again while it is held.
    if (event.repeat && event.key === "Enter") event.preventDefault();
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const keys = [...(board.current?.querySelectorAll<HTMLButtonElement>("[data-key]") ?? [])];
    const from = keys.indexOf(document.activeElement as HTMLButtonElement);
    if (from < 0) return;
    let to = -1;
    if (event.key === "Home") to = 0;
    else if (event.key === "End") to = keys.length - 1;
    else if (/^Arrow/.test(event.key))
      to = keyBeside(
        keys.map((key) => key.getBoundingClientRect()),
        from,
        event.key as Way,
      );
    else return;
    event.preventDefault();
    keys[to]?.focus();
  }

  const draw = ({ key, cap, width = 1, after }: DrawnKey, icon?: ReactNode) => {
    const face = faces(key);
    const held = face && face.words.length > 0 ? face.held : undefined;
    return (
      <button
        key={key}
        type="button"
        data-key={key}
        data-testid={`bind-key-${key}`}
        data-setting={settings(key)}
        data-bound={face !== undefined}
        data-main={face?.main ?? false}
        data-lit={lit.has(key)}
        data-dim={among !== null && !among.has(key)}
        className="board-key"
        style={{ "--width": width, "--after": after } as CSSProperties}
        tabIndex={key === cursor ? 0 : -1}
        aria-label={`${bindKeyLabel(key)}, ${face?.name ?? "not bound"}`}
        aria-haspopup={fixed(key) ? undefined : "dialog"}
        aria-expanded={fixed(key) ? undefined : key === selected}
        aria-disabled={fixed(key) || undefined}
        title={titles(key)}
        disabled={disabled}
        onFocus={() => onCursor(key)}
        onClick={(event) => {
          if (!fixed(key)) onKey(key, modifierHeld(event, key));
        }}
      >
        <small>
          <span>{cap}</span>
          {icon}
          {held ? <i>{held.key}</i> : null}
        </small>
        {held && (width >= 2 || face?.words.length === 1) ? <em>{held.word}</em> : null}
        {face ? <Does face={face} wide={width >= 2} /> : null}
      </button>
    );
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the arrows move between the keys inside.
    <div ref={board} className="board" onKeyDown={onKeyDown}>
      {/* biome-ignore lint/a11y/useSemanticElements: a drawing of keys, not a set of fields. */}
      <div role="group" aria-label="Keyboard" className="board-keys">
        {KEYBOARD.map((row) => (
          <div key={row[0].key}>{row.map((key) => draw(key))}</div>
        ))}
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: as above. */}
      <div role="group" aria-label="Mouse" className="board-mouse">
        {MOUSE.map((key) =>
          draw(
            key,
            key.key === "mwheelup" ? (
              <CaretUp size={11} weight="bold" aria-hidden="true" />
            ) : key.key === "mwheeldown" ? (
              <CaretDown size={11} weight="bold" aria-hidden="true" />
            ) : null,
          ),
        )}
      </div>
      {others.length > 0 ? (
        // biome-ignore lint/a11y/useSemanticElements: as above.
        <div role="group" aria-label="Other keys" className="board-others">
          {others.map((key) => draw(key))}
        </div>
      ) : null}
    </div>
  );
}
