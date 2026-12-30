import { X } from "@phosphor-icons/react";
import { type ComponentProps, type ReactNode, type RefObject, useEffect, useRef } from "react";
import { ChoiceList } from "./ChoiceList";
import type { Choice } from "./choices";

/** Finds an action by its name or key, or takes a command for a key of its own. */
export function ActionFinder<C extends Choice>({
  setting,
  onClose,
  ...list
}: Omit<
  ComponentProps<typeof ChoiceList<C>>,
  "label" | "className" | "showKeys" | "last" | "onLast"
> & {
  open: boolean;
  /** What a search from All settings looks for here. */
  setting?: string;
  onClose: () => void;
}) {
  const { open } = list;
  const box = useRef<HTMLDivElement | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) close.current();
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, [open]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape and leaving close the list.
    <div
      ref={box}
      className="action-finder"
      data-setting={setting}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Element && !event.currentTarget.contains(next)) onClose();
      }}
    >
      <ChoiceList
        {...list}
        label="Find an action"
        showKeys
        className="overlay menu-enter finder-choices"
      />
    </div>
  );
}

/** What waits for a key, in the place of the search. */
export function WaitingForKey({
  name,
  hint,
  box,
  tools,
  onStop,
}: {
  /** Has the keyboard instead of its button: a key that is still held must not press that. */
  box: RefObject<HTMLDivElement | null>;
  name: string;
  hint: string | null;
  /** More buttons before the one that cancels. */
  tools?: ReactNode;
  onStop: () => void;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a group with one button, not a set of fields.
    <div
      ref={box}
      role="group"
      tabIndex={-1}
      aria-label={name}
      data-testid="bind-waiting"
      className="waiting-key"
    >
      <b title={name}>{name}</b>
      <span role="status">{hint}</span>
      {tools}
      <button type="button" aria-label="Cancel" onClick={onStop}>
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
