import { PencilSimple, X } from "@phosphor-icons/react";
import {
  type FocusEvent as ReactFocusEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { bindKeyLabel } from "../lib/binds-ui";
import { ChoiceList, type LastChoice } from "./ChoiceList";
import type { Choice, Found } from "./choices";
import { drawnKey } from "./keys";

const GAP = 8;

/** Beside its key, inside the part of the page that is in sight. */
function usePlace(menu: RefObject<HTMLDivElement | null>, anchor: string) {
  useLayoutEffect(() => {
    const element = menu.current;
    const frame = element?.offsetParent;
    const key = drawnKey(frame, anchor);
    if (!element || !frame || !key) return;
    const place = () => {
      const at = key.getBoundingClientRect();
      const origin = frame.getBoundingClientRect();
      const page = (frame.closest(".settings-scroll") ?? document.body).getBoundingClientRect();
      const { offsetWidth: width, offsetHeight: height } = element;
      const right = at.right + GAP;
      const left = at.left - GAP - width;
      const x = right + width <= page.right - GAP || left < page.left + GAP ? right : left;
      const y = Math.max(page.top + GAP, Math.min(at.top, page.bottom - GAP - height));
      element.style.left = `${Math.min(x, page.right - GAP - width) - origin.left}px`;
      element.style.top = `${y - origin.top}px`;
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [menu, anchor]);
}

/** A small sheet on a key. A press elsewhere, Escape or moving on closes it. */
function KeySheet({
  anchor,
  name,
  title,
  tools,
  takesKeyboard = false,
  onClose,
  children,
}: {
  anchor: string;
  /** What the key does. */
  name: string;
  title?: string;
  tools?: ReactNode;
  /** The sheet itself has the keyboard, so a key that is still held presses nothing in it. */
  takesKeyboard?: boolean;
  /** With `back`, the keyboard returns to the key. */
  onClose: (back: boolean) => void;
  children: ReactNode;
}) {
  const menu = useRef<HTMLDivElement | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  usePlace(menu, anchor);

  useEffect(() => {
    if (takesKeyboard) menu.current?.focus({ preventScroll: true });
  }, [takesKeyboard]);
  /** The sheet or its key, which closes it by itself. */
  const inside = (target: Element) =>
    menu.current?.contains(target) ||
    target.closest<HTMLElement>("[data-key]")?.dataset.key === anchor;
  const isInside = useRef(inside);
  isInside.current = inside;
  useEffect(() => {
    const onDown = ({ target }: PointerEvent) => {
      if (!(target instanceof Element && isInside.current(target))) close.current(false);
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, []);

  return (
    <div
      ref={menu}
      role="dialog"
      tabIndex={-1}
      aria-label={`${bindKeyLabel(anchor)}, ${name}`}
      data-testid="bind-menu"
      className="overlay menu-enter key-menu"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose(true);
      }}
      onBlur={(event: ReactFocusEvent<HTMLDivElement>) => {
        const next = event.relatedTarget;
        if (next instanceof Element && !inside(next)) onClose(false);
      }}
    >
      <header>
        <kbd>{bindKeyLabel(anchor)}</kbd>
        <b title={title ? `${name}\n${title}` : name}>{name}</b>
        {tools}
        <button type="button" aria-label="Close" onClick={() => onClose(true)}>
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      {children}
    </div>
  );
}

/** What a key does, and everything it could do instead. */
export function KeyMenu<C extends Choice>({
  keyName,
  name,
  source,
  command,
  current,
  choices,
  last,
  disabled,
  tools,
  children,
  onPick,
  onLast,
  onClose,
}: {
  keyName: string;
  /** What it does now. */
  name: string;
  /** Where that is set. */
  source?: string;
  /** What it runs, when that can be written anew. */
  command?: string;
  /** The choice that is in use. */
  current: string | null;
  choices: (term: string) => Found<C>;
  /** What else can be done with it, below the choices. */
  last?: readonly LastChoice[];
  disabled: boolean;
  /** More buttons beside the name. */
  tools?: ReactNode;
  children?: ReactNode;
  onPick: (choice: C) => void;
  onLast: (id: string) => void;
  onClose: (back: boolean) => void;
}) {
  const [term, setTerm] = useState("");
  const input = useRef<HTMLInputElement | null>(null);
  const { groups, typed } = useMemo(() => choices(term), [choices, term]);
  // What was typed for one of the things a key does is not for another.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only another one of them starts anew.
  useEffect(() => {
    setTerm("");
    input.current?.focus({ preventScroll: true });
  }, [current, name]);

  return (
    <KeySheet
      anchor={keyName}
      name={name}
      title={source}
      tools={
        <>
          {command === undefined ? null : (
            <button
              type="button"
              aria-label="Edit command"
              title="Edit command"
              onClick={() => {
                setTerm(command);
                input.current?.focus({ preventScroll: true });
              }}
            >
              <PencilSimple size={16} aria-hidden="true" />
            </button>
          )}
          {tools}
        </>
      }
      onClose={onClose}
    >
      {children}
      <ChoiceList
        input={input}
        label="Action or command"
        term={term}
        onTerm={setTerm}
        groups={groups}
        current={current}
        typed={typed}
        disabled={disabled}
        className="key-choices"
        last={last}
        onPick={onPick}
        onLast={onLast}
      />
    </KeySheet>
  );
}

/** A key picked for something new that already does something else. */
export function KeyTaken({
  keyName,
  name,
  source,
  answers,
  onClose,
}: {
  keyName: string;
  /** What it does already. */
  name: string;
  source?: string;
  /** The first is what the key was picked for. */
  answers: readonly { label: string; onPick: () => void }[];
  onClose: (back: boolean) => void;
}) {
  return (
    <KeySheet anchor={keyName} name={name} title={source} takesKeyboard onClose={onClose}>
      <div data-testid="bind-taken" className="key-taken">
        {answers.map(({ label, onPick }, index) => (
          <button
            key={label}
            type="button"
            className={index === 0 ? "btn btn-primary" : "btn btn-ghost"}
            onClick={onPick}
          >
            {label}
          </button>
        ))}
      </div>
    </KeySheet>
  );
}
