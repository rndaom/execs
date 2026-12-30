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
import {
  bindActionForCommand,
  bindKeyLabel,
  normalizeBindCommand,
  TF2_KEY_NAMES,
  validateCustomBind,
} from "../lib/binds-ui";
import { ChoiceList } from "./ChoiceList";
import { type Choice, findChoices } from "./choices";
import { bindName, drawnKey } from "./keys";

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
  edit,
  takesKeyboard = false,
  onClose,
  children,
}: {
  anchor: string;
  /** What the key does. */
  name: string;
  title?: string;
  edit?: ReactNode;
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
  useEffect(() => {
    const inside = (target: EventTarget | null) =>
      target instanceof Element &&
      (menu.current?.contains(target) ||
        target.closest<HTMLElement>("[data-key]")?.dataset.key === anchor);
    const onDown = (event: PointerEvent) => {
      if (!inside(event.target)) close.current(false);
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, [anchor]);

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
        if (next instanceof Element && !event.currentTarget.contains(next)) onClose(false);
      }}
    >
      <header>
        <kbd>{bindKeyLabel(anchor)}</kbd>
        <b title={title ? `${name}\n${title}` : name}>{name}</b>
        {edit}
        <button type="button" aria-label="Close" onClick={() => onClose(true)}>
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      {children}
    </div>
  );
}

const LAST: readonly Choice[] = [
  { id: "move", actionId: "custom", label: "Move to another key", command: "", keys: [] },
  { id: "nothing", actionId: "custom", label: "Nothing", command: "", keys: [] },
];

/** What a key does, and everything it could do instead. */
export function KeyMenu({
  keyName,
  command,
  source,
  binds,
  disabled,
  onPick,
  onMove,
  onRemove,
  onClose,
}: {
  keyName: string;
  /** What it runs now. */
  command: string | undefined;
  source?: string;
  binds: Readonly<Record<string, string>>;
  disabled: boolean;
  onPick: (choice: Choice) => void;
  onMove: () => void;
  onRemove: () => void;
  onClose: (back: boolean) => void;
}) {
  const [term, setTerm] = useState("");
  const input = useRef<HTMLInputElement | null>(null);
  const typed = useMemo(() => validateCustomBind(term, keyName), [term, keyName]);
  const groups = useMemo(() => {
    const found = findChoices(term, binds, typed);
    // execs writes a command only to a key that TF2 has a name for.
    return TF2_KEY_NAMES.has(keyName)
      ? found
      : found
          .map((group) => ({
            ...group,
            choices: group.choices.filter(({ actionId }) => actionId !== "custom"),
          }))
          .filter(({ choices }) => choices.length > 0);
  }, [term, binds, typed, keyName]);
  const action = command === undefined ? undefined : bindActionForCommand(command);
  const own = command !== undefined && !action && !validateCustomBind(command, keyName).problem;
  useEffect(() => input.current?.focus({ preventScroll: true }), []);

  return (
    <KeySheet
      anchor={keyName}
      name={command === undefined ? "Not bound" : bindName(command)}
      title={source}
      edit={
        own ? (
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
        ) : null
      }
      onClose={onClose}
    >
      <ChoiceList
        input={input}
        label="Action or command"
        term={term}
        onTerm={setTerm}
        groups={groups}
        current={
          command === undefined ? null : (action?.id ?? `command:${normalizeBindCommand(command)}`)
        }
        typed={typed}
        disabled={disabled}
        className="key-choices"
        last={command === undefined ? undefined : LAST}
        onPick={(choice) => {
          if (choice.id === "move") onMove();
          else if (choice.id === "nothing") onRemove();
          else onPick(choice);
        }}
      />
    </KeySheet>
  );
}

/** A key picked for something new that already does something else. */
export function KeyTaken({
  keyName,
  command,
  source,
  wanted,
  onUse,
  onKeep,
  onClose,
}: {
  keyName: string;
  command: string;
  source?: string;
  /** What it was picked for. */
  wanted: string;
  onUse: () => void;
  onKeep: () => void;
  onClose: (back: boolean) => void;
}) {
  return (
    <KeySheet
      anchor={keyName}
      name={bindName(command)}
      title={source}
      takesKeyboard
      onClose={onClose}
    >
      <div data-testid="bind-taken" className="key-taken">
        <button type="button" className="btn btn-primary" onClick={onUse}>
          Use for {wanted}
        </button>
        <button type="button" className="btn btn-ghost" onClick={onKeep}>
          Keep
        </button>
      </div>
    </KeySheet>
  );
}
