import { Check, MagnifyingGlass } from "@phosphor-icons/react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Choice, ChoiceGroup, TypedCommand } from "./choices";

/** A choice that is always there, below the others. */
export type LastChoice = Pick<Choice, "id" | "label">;

/** A search field and the list below it; the keyboard stays in the field. */
export function ChoiceList<C extends Choice>({
  input,
  label,
  term,
  onTerm,
  groups,
  current = null,
  typed,
  open = true,
  showKeys = false,
  disabled,
  className,
  last,
  onOpen,
  onActive,
  onPick,
  onLast,
}: {
  input: RefObject<HTMLInputElement | null>;
  /** What the field is for, also shown in it while it is empty. */
  label: string;
  term: string;
  onTerm: (term: string) => void;
  groups: readonly ChoiceGroup<C>[];
  /** The choice that is in use. */
  current?: string | null;
  typed: TypedCommand;
  open?: boolean;
  showKeys?: boolean;
  disabled: boolean;
  className: string;
  /** Choices that stay in sight below the list. */
  last?: readonly LastChoice[];
  onOpen?: () => void;
  onActive?: (choice: C | null) => void;
  onPick: (choice: C) => void;
  onLast?: (id: string) => void;
}) {
  const id = useId();
  const list = useRef<HTMLDivElement | null>(null);
  const found = groups.flatMap(({ choices }) => choices);
  const all: readonly LastChoice[] = [...found, ...(last ?? [])];
  const [moved, setMoved] = useState<{ term: string; id: string } | null>(null);
  // The closest name is the one Enter takes, but never a command nobody knows.
  const first = term.trim()
    ? found.find((choice) => !choice.typed || typed.findings.length === 0)?.id
    : current;
  const wanted = moved?.term === term ? moved.id : first;
  const active = open ? (all.find((choice) => choice.id === wanted) ?? null) : null;
  const pick = (id: string) => {
    const choice = found.find((entry) => entry.id === id);
    if (disabled) return;
    if (choice) onPick(choice);
    else onLast?.(id);
  };
  const activeId = active?.id ?? null;
  const reported = useRef(onActive);
  reported.current = onActive;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the choice is new with every render, its id is not.
  useEffect(
    () => reported.current?.(found.find((choice) => choice.id === activeId) ?? null),
    [activeId],
  );

  // Without `scrollIntoView`, which would scroll the page along.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another search starts at its first result.
  useLayoutEffect(() => {
    const box = list.current;
    const row = box?.querySelector<HTMLElement>('[data-active="true"]');
    if (!box) return;
    if (!row) {
      box.scrollTop = 0;
      return;
    }
    const space = moved?.term === term ? 8 : box.clientHeight / 2;
    if (row.offsetTop < box.scrollTop) box.scrollTop = row.offsetTop - space;
    else if (row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight)
      box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight + space;
  }, [activeId, term, open]);

  function onKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (active && !event.repeat) pick(active.id);
      return;
    }
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    if (!open) {
      onOpen?.();
      return;
    }
    if (all.length === 0) return;
    const at = all.findIndex((choice) => choice.id === activeId);
    const next = at < 0 ? (step > 0 ? 0 : all.length - 1) : (at + step + all.length) % all.length;
    setMoved({ term, id: all[next].id });
  }

  const option = (choice: LastChoice, extra?: ReactNode) => (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the field has the keyboard and moves through these.
    <div
      key={choice.id}
      id={`${id}-${choice.id}`}
      role="option"
      tabIndex={-1}
      aria-selected={choice.id === current}
      data-active={choice.id === activeId}
      data-testid={`bind-choice-${choice.id}`}
      className="choice"
      // The field keeps the keyboard.
      onMouseDown={(event) => event.preventDefault()}
      onMouseMove={() => {
        if (choice.id !== activeId) setMoved({ term, id: choice.id });
      }}
      onClick={() => pick(choice.id)}
    >
      <span title={choice.label}>{choice.label}</span>
      {extra}
      {choice.id === current ? <Check size={14} weight="bold" aria-hidden="true" /> : null}
    </div>
  );
  const row = (choice: C) =>
    option(
      choice,
      choice.typed ? (
        <small>Command</small>
      ) : showKeys && choice.names.length > 0 ? (
        <small>{choice.names.join(", ")}</small>
      ) : null,
    );
  // A command that can't be bound, or one with something to say about it.
  const typedShown = found.some(
    (choice) => choice.typed && (found.length === 1 || choice.id === activeId),
  );
  const problem = term.trim() && found.length === 0 ? typed.problem : null;
  const notes = typedShown
    ? typed.findings.filter((finding) => finding.tier !== "block").slice(0, 2)
    : [];

  return (
    <>
      <label className="choice-find">
        <MagnifyingGlass size={16} aria-hidden="true" />
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={active ? `${id}-${active.id}` : undefined}
          aria-describedby={open ? `${id}-note` : undefined}
          aria-invalid={problem !== null}
          autoComplete="off"
          spellCheck={false}
          maxLength={1024}
          placeholder={label}
          value={term}
          onChange={(event) => onTerm(event.target.value)}
          onClick={onOpen}
          onKeyDown={onKeyDown}
        />
      </label>
      {open ? (
        <div className={className}>
          <div id={`${id}-list`} role="listbox" aria-label={label} aria-disabled={disabled}>
            <div ref={list} className="choice-scroll">
              {groups.map(({ title, choices }) =>
                title ? (
                  // biome-ignore lint/a11y/useSemanticElements: a group of options, not of fields.
                  <div key={title} role="group" aria-label={title}>
                    <p aria-hidden="true" className="choice-title">
                      {title}
                    </p>
                    {choices.map(row)}
                  </div>
                ) : (
                  choices.map(row)
                ),
              )}
              <div id={`${id}-note`} aria-live="polite">
                {problem ? (
                  <p className="choice-note text-warn">{problem}</p>
                ) : (
                  notes.map((finding) => (
                    <p key={`${finding.ruleId}-${finding.from}`} className="choice-note">
                      {finding.message}
                    </p>
                  ))
                )}
              </div>
            </div>
            {last && last.length > 0 ? (
              <div className="choice-last">{last.map((choice) => option(choice))}</div>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}
