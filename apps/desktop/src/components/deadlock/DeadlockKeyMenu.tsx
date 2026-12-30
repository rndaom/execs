import { Plus } from "@phosphor-icons/react";
import { useCallback, useEffect, useState } from "react";
import { KeyMenu } from "../../binds/KeyMenu";
import { validateDeadlockConsoleCommand } from "../../lib/deadlock-binds-ui";
import {
  type DeadlockChoice,
  type DeadlockUse,
  deadlockUseName,
  deadlockUseWord,
  findDeadlockChoices,
  withHeld,
} from "../../lib/deadlock-board";

const MOVE = { id: "move", label: "Move to another key" };
const ALSO = { id: "also", label: "Add another key" };
const NOTHING = { id: "nothing", label: "Nothing" };
const RESET = { id: "reset", label: "Back to Deadlock's own" };

/** The menu of a key that can do several things: one of them is changed at a time. */
export function DeadlockKeyMenu({
  keyName,
  uses,
  all,
  want,
  title,
  disabled,
  onShown,
  onPick,
  canAdd,
  onMove,
  onAdd,
  onRemove,
  onReset,
  onClose,
}: {
  keyName: string;
  uses: readonly DeadlockUse[];
  /** What every key does. */
  all: ReadonlyMap<string, readonly DeadlockUse[]>;
  /** The one that was looked for. */
  want: string | null;
  title?: string;
  disabled: boolean;
  onShown: () => void;
  /** `instead` gives way to the choice; without it the key does both. */
  onPick: (choice: DeadlockChoice, instead: DeadlockUse | null) => void;
  /** Whether it can have one more key. */
  canAdd: (use: DeadlockUse) => boolean;
  onMove: (use: DeadlockUse) => void;
  onAdd: (use: DeadlockUse) => void;
  onRemove: (use: DeadlockUse) => void;
  onReset: (use: DeadlockUse & { kind: "action" }) => void;
  onClose: (back: boolean) => void;
}) {
  const [chosen, setChosen] = useState(uses.find((use) => deadlockUseName(use) === want)?.id);
  const [adding, setAdding] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when it opens.
  useEffect(onShown, []);
  const use = adding ? null : (uses.find(({ id }) => id === chosen) ?? uses[0] ?? null);
  // A command runs on a key by itself.
  const commands = !use?.modifier;
  const choices = useCallback(
    (term: string) => {
      const typed = commands
        ? validateDeadlockConsoleCommand(term)
        : { problem: null, findings: [] };
      return { typed, groups: findDeadlockChoices(term, all, typed, { commands }) };
    },
    [all, commands],
  );
  // What Deadlock itself runs on a key can only be changed there.
  const fixed = use?.kind === "command" && !use.owned;
  return (
    <KeyMenu
      keyName={keyName}
      name={use ? withHeld(use, deadlockUseName(use)) : adding ? "Add an action" : "Not bound"}
      source={title}
      command={use?.kind === "command" ? use.command : undefined}
      current={
        use === null
          ? null
          : use.kind === "action"
            ? use.action.id
            : `command:${use.command.trim()}`
      }
      choices={choices}
      last={
        use === null || fixed
          ? undefined
          : [
              MOVE,
              ...(canAdd(use) ? [ALSO] : []),
              NOTHING,
              ...(use.kind === "action" && use.owned ? [RESET] : []),
            ]
      }
      disabled={disabled}
      tools={
        uses.length > 0 ? (
          <button
            type="button"
            aria-label="Add an action"
            title="Add an action"
            aria-pressed={adding}
            onClick={() => setAdding(!adding)}
          >
            <Plus size={16} aria-hidden="true" />
          </button>
        ) : null
      }
      onPick={(choice) => onPick(choice, use)}
      onLast={(id) => {
        if (!use) return;
        if (id === MOVE.id) onMove(use);
        else if (id === ALSO.id) onAdd(use);
        else if (id === NOTHING.id) onRemove(use);
        else if (use.kind === "action") onReset(use);
      }}
      onClose={onClose}
    >
      {uses.length > 1 ? (
        // biome-ignore lint/a11y/useSemanticElements: a line of buttons, not a set of fields.
        <div role="group" aria-label="On this key" className="key-uses">
          {uses.map((entry) => (
            <button
              key={entry.id}
              type="button"
              aria-pressed={entry === use}
              aria-label={withHeld(entry, deadlockUseName(entry))}
              title={withHeld(entry, deadlockUseName(entry))}
              onClick={() => {
                setAdding(false);
                setChosen(entry.id);
              }}
            >
              {withHeld(entry, deadlockUseWord(entry))}
            </button>
          ))}
        </div>
      ) : null}
    </KeyMenu>
  );
}
