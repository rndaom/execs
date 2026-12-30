import { CaretDown, CaretUp } from "@phosphor-icons/react";
import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useRef,
} from "react";
import { bindKeyLabel } from "../lib/binds-ui";
import {
  bindName,
  bindWord,
  type DrawnKey,
  isMainBind,
  KEYBOARD,
  keyBeside,
  MOUSE,
  type Way,
} from "./keys";

/** Esc always opens TF2's menu, so nothing here may take it. */
export const isFixedKey = (key: string) => key === "escape";

/** The keyboard and mouse with what each key does. */
export function Board({
  binds,
  titles,
  others,
  cursor,
  selected,
  lit,
  among,
  disabled,
  onCursor,
  onKey,
}: {
  binds: Readonly<Record<string, string>>;
  /** Where the bind of a key comes from. */
  titles: (key: string) => string | undefined;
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
  onKey: (key: string) => void;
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
    const command = binds[key];
    const name = command === undefined ? "not bound" : bindName(command);
    return (
      <button
        key={key}
        type="button"
        data-key={key}
        data-testid={`bind-key-${key}`}
        data-setting={command === undefined ? undefined : name}
        data-bound={command !== undefined}
        data-main={command !== undefined && isMainBind(command)}
        data-lit={lit.has(key)}
        data-dim={among !== null && !among.has(key)}
        className="board-key"
        style={{ "--width": width, "--after": after } as CSSProperties}
        tabIndex={key === cursor ? 0 : -1}
        aria-label={`${bindKeyLabel(key)}, ${name}`}
        aria-haspopup={isFixedKey(key) ? undefined : "dialog"}
        aria-expanded={isFixedKey(key) ? undefined : key === selected}
        aria-disabled={isFixedKey(key) || undefined}
        title={titles(key)}
        disabled={disabled}
        onFocus={() => onCursor(key)}
        onClick={() => {
          if (!isFixedKey(key)) onKey(key);
        }}
      >
        <small>
          <span>{cap}</span>
          {icon}
        </small>
        {command === undefined ? null : (
          <b data-long={/^[a-z]{8,}!?$/i.test(bindWord(command))}>{bindWord(command)}</b>
        )}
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
