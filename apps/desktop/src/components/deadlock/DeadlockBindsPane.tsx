import { ArrowCounterClockwise } from "@phosphor-icons/react";
import { useCallback, useMemo, useRef } from "react";
import { BoardPage } from "../../binds/BoardPage";
import { KeyTaken } from "../../binds/KeyMenu";
import { useBoard } from "../../binds/useBoard";
import type { KeyModifier } from "../../binds/useKeyRecorder";
import type { ConfigDraft } from "../../deadlock-scene/panel/host";
import { recorderOutcomeForKey } from "../../lib/binds-ui";
import type { DeadlockBindsConfig, DeadlockProfileDetail } from "../../lib/bridge";
import {
  cloneDeadlockBindsConfig,
  countManagedDeadlockBinds,
  DEADLOCK_BIND_ACTIONS,
  type DeadlockBindActionDef,
  type DeadlockBindsDraft,
  emptyDeadlockBindsConfig,
  findDeadlockActionConflicts,
  findDeadlockKeyActions,
  formatDeadlockKeyChord,
  toDeadlockKeyName,
  validateDeadlockConsoleCommand,
} from "../../lib/deadlock-binds-ui";
import {
  clearDeadlockUse,
  type DeadlockChoice,
  type DeadlockSlot,
  type DeadlockUse,
  deadlockElsewhere,
  deadlockFace,
  deadlockKeyId,
  deadlockKeysOf,
  deadlockKeyTitle,
  deadlockKeyUses,
  deadlockUseName,
  findDeadlockChoices,
  freeDeadlockSlot,
  setDeadlockSlot,
} from "../../lib/deadlock-board";
import { PageMenu } from "../../scene/panel/PageMenu";
import { ContextMenuItem } from "../ui/ContextMenu";
import { DeadlockCasting } from "./DeadlockCasting";
import { DeadlockKeyMenu } from "./DeadlockKeyMenu";

/** What a key is picked for. */
type DeadlockTarget = {
  name: string;
  from: string | null;
  /** What gives way to it: itself on its old key, or something else on the new one. */
  leaves: DeadlockUse | null;
} & (
  | {
      kind: "action";
      action: DeadlockBindActionDef;
      /** Which of its two keys; without one, the free one. */
      slot: DeadlockSlot | null;
    }
  | { kind: "command"; command: string }
);

const NO_USES: readonly DeadlockUse[] = [];
const REFUSED = "That key cannot be bound in Deadlock.";
/** Only shown: execs binds the left one of these, and Deadlock's files can't hold a backslash. */
const FIXED: Readonly<Record<string, string>> = {
  escape: "Esc always opens Deadlock's menu",
  rshift: "execs binds the left Shift",
  rctrl: "execs binds the left Ctrl",
  ralt: "execs binds the left Alt",
  "\\": REFUSED,
};
const MENU = { name: "Menu", words: ["Menu"], main: false };

export function DeadlockBindsPane({
  detail,
  draft: { draft: config, replace },
  active,
  busy,
}: {
  detail: DeadlockProfileDetail;
  draft: ConfigDraft<DeadlockBindsConfig>;
  active: boolean;
  /** Something else is being done; this page's own saves don't count. */
  busy: boolean;
}) {
  const { bindsStatus: status } = detail;
  const draft = useMemo(() => cloneDeadlockBindsConfig(config), [config]);
  const live = useMemo(() => cloneDeadlockBindsConfig(status.live), [status.live]);
  const uses = useMemo(
    () => deadlockKeyUses(draft, live, detail.binds.consoleBinds ?? {}),
    [draft, live, detail.binds.consoleBinds],
  );
  const elsewhere = useMemo(() => deadlockElsewhere(draft, live), [draft, live]);
  const usesOn = (key: string) => uses.get(key) ?? NO_USES;
  const isFixed = (key: string) => FIXED[key] !== undefined && !uses.has(key);
  const canRecord = active && !busy;
  const place = `${detail.id} ${active}`;
  /** What was looked for; the menu of its key starts with it. */
  const wanted = useRef<string | null>(null);

  function change(name: string, edit: (next: DeadlockBindsDraft) => void) {
    const next = cloneDeadlockBindsConfig(draft);
    edit(next);
    replace(next, name);
  }

  /** Another command the key runs. */
  function runs(key: string, command: string): string | undefined {
    const now = usesOn(deadlockKeyId(key)).find((use) => use.kind === "command");
    return now?.kind === "command" && now.command !== command ? now.command : undefined;
  }

  const board = useBoard<DeadlockTarget>({
    place,
    canRecord,
    chords: ({ kind }) => kind === "action",
    outcomeOf(key) {
      const outcome = recorderOutcomeForKey(key === "\\" ? null : key);
      return outcome.kind === "unbindable" ? { ...outcome, message: REFUSED } : outcome;
    },
    onTake(target, pressed, modifier) {
      const name = toDeadlockKeyName(pressed);
      const key = deadlockKeyId(name);
      const again =
        target.kind === "action" &&
        !target.slot &&
        usesOn(key).some(
          (use) =>
            use.kind === "action" &&
            use.action.id === target.action.id &&
            use.modifier === modifier,
        );
      if (again) board.focus(key);
      else if (usersOf(target, name, modifier).length > 0) board.ask({ target, key, modifier });
      else assign(target, key, modifier);
    },
  });

  /** What the key does already, by name. */
  function usersOf(target: DeadlockTarget, key: string, modifier?: KeyModifier): string[] {
    if (target.kind === "action")
      return findDeadlockActionConflicts(target.action.id, key, modifier, draft, live).map(
        ({ label }) => label,
      );
    const users = findDeadlockKeyActions(key, draft, live).map(({ label }) => label);
    const other = runs(key, target.command);
    return other ? [...users, other] : users;
  }

  function assign(target: DeadlockTarget, key: string, modifier?: string) {
    const name = toDeadlockKeyName(key);
    board.focus(key);
    change(target.kind === "action" ? target.name : "custom command", (next) => {
      if (target.leaves) clearDeadlockUse(next, live, target.leaves);
      if (target.kind === "command") next.consoleBinds[name] = target.command;
      else {
        const slot = target.slot ?? freeDeadlockSlot(target.action, next, live);
        if (slot) setDeadlockSlot(next, live, target.action, slot, name, modifier);
      }
    });
  }

  const targetOf = (choice: DeadlockChoice, leaves: DeadlockUse | null = null): DeadlockTarget =>
    choice.kind === "action"
      ? {
          kind: "action",
          name: choice.label,
          action: choice.action,
          slot: null,
          from: null,
          leaves,
        }
      : { kind: "command", name: choice.command, command: choice.command, from: null, leaves };

  /** Something was chosen in the menu of a key, which says what the key does. */
  function pick(key: string, choice: DeadlockChoice, instead: DeadlockUse | null) {
    const target = targetOf(choice, instead);
    const modifier = instead?.modifier;
    board.settle();
    board.focus(key);
    if (choice.kind === "action") {
      const there = usesOn(key).find(
        (use) =>
          use.kind === "action" && use.action.id === choice.action.id && use.modifier === modifier,
      );
      if (there) {
        if (instead && there.id !== instead.id)
          change(deadlockUseName(instead), (next) => clearDeadlockUse(next, live, instead));
        return;
      }
      if (freeDeadlockSlot(choice.action, draft, live)) assign(target, key, modifier);
      else board.ask({ target, key, modifier: modifier as KeyModifier | undefined });
      return;
    }
    const command = usesOn(key).find(({ kind }) => kind === "command");
    if (command?.kind === "command" && command.command === choice.command && command.owned) return;
    // The key runs one command, so another one that isn't chosen gives way too.
    if (command && command.id !== instead?.id && runs(command.key, choice.command))
      board.ask({ target, key });
    else assign(target, key);
  }

  function menu(key: string) {
    const its = usesOn(key);
    return (
      <DeadlockKeyMenu
        key={key}
        keyName={key}
        uses={its}
        all={uses}
        want={wanted.current}
        title={deadlockKeyTitle(its, elsewhere.get(key))}
        disabled={!canRecord}
        onShown={() => {
          wanted.current = null;
        }}
        onPick={(choice, instead) => pick(key, choice, instead)}
        canAdd={(use) =>
          use.kind === "command" || freeDeadlockSlot(use.action, draft, live) !== null
        }
        onAdd={(use) =>
          board.record(
            use.kind === "action"
              ? {
                  kind: "action",
                  name: use.action.label,
                  action: use.action,
                  slot: null,
                  from: null,
                  leaves: null,
                }
              : {
                  kind: "command",
                  name: use.command,
                  command: use.command,
                  from: null,
                  leaves: null,
                },
          )
        }
        onMove={(use) =>
          board.record(
            use.kind === "action"
              ? {
                  kind: "action",
                  name: use.action.label,
                  action: use.action,
                  slot: use.slot,
                  from: key,
                  leaves: use,
                }
              : {
                  kind: "command",
                  name: use.command,
                  command: use.command,
                  from: key,
                  leaves: use,
                },
          )
        }
        onRemove={(use) => {
          board.settle();
          board.focus(key);
          change(use.kind === "action" ? use.action.label : "custom command", (next) =>
            clearDeadlockUse(next, live, use),
          );
        }}
        onReset={(use) => {
          board.settle();
          board.focus(key);
          reset(use.action);
        }}
        onClose={board.close}
      />
    );
  }

  function reset(action: DeadlockBindActionDef) {
    change(action.label, (next) => {
      delete next.actions[action.id];
    });
  }

  function question() {
    if (!board.taken) return null;
    const { target, key, modifier } = board.taken;
    const use = (slot?: DeadlockSlot) => () => {
      board.settle();
      assign(target.kind === "action" && slot ? { ...target, slot } : target, key, modifier);
    };
    const title = deadlockKeyTitle(usesOn(key));
    // It was chosen on the key itself, and has two others already.
    if (target.kind === "action" && !target.slot && !freeDeadlockSlot(target.action, draft, live))
      return (
        <KeyTaken
          keyName={key}
          name={target.name}
          source={title}
          answers={deadlockKeysOf(target.action, draft, live).map((other) => ({
            label: `Instead of ${formatDeadlockKeyChord(other.key, other.modifier)}`,
            onPick: use(other.slot),
          }))}
          onClose={(back) => {
            board.settle();
            if (back) board.focus(key);
          }}
        />
      );
    const name = toDeadlockKeyName(key);
    const users = usersOf(target, name, modifier);
    const replaces = target.kind === "command" && runs(name, target.command) !== undefined;
    return (
      <KeyTaken
        keyName={key}
        name={users.join(", ")}
        source={title}
        answers={[
          {
            label: replaces
              ? `Use for ${target.name}`
              : users.length === 1
                ? "Use for both"
                : "Use anyway",
            onPick: use(),
          },
          { label: "Keep", onPick: () => board.record(target) },
        ]}
        onClose={(back) => (back ? board.stopRecording() : board.record(target))}
      />
    );
  }

  const choices = useCallback(
    (term: string) => {
      const typed = validateDeadlockConsoleCommand(term);
      return { typed, groups: findDeadlockChoices(term, uses, typed, { byKey: true }) };
    },
    [uses],
  );
  const { recording } = board;
  // An action without a key can't be taken back on one.
  const lost =
    recording?.kind === "action" &&
    draft.actions[recording.action.id] &&
    deadlockKeysOf(recording.action, draft, live).length === 0
      ? recording.action
      : null;

  const managed = countManagedDeadlockBinds(draft);
  return (
    <BoardPage
      board={board}
      testId="deadlock-binds-pane"
      place={place}
      bound={[...uses.keys()]}
      faces={(key) => deadlockFace(uses.get(key)) ?? (key === "escape" ? MENU : undefined)}
      titles={(key) =>
        isFixed(key) ? FIXED[key] : deadlockKeyTitle(usesOn(key), elsewhere.get(key))
      }
      fixed={isFixed}
      choices={choices}
      whereIs={(name) => {
        if (name === "Custom commands") return { keys: [], term: "" };
        const action = DEADLOCK_BIND_ACTIONS.find(({ label }) => label === name);
        return action
          ? {
              keys: deadlockKeysOf(action, draft, live).map(({ key }) => deadlockKeyId(key)),
              term: name,
            }
          : null;
      }}
      onFound={(name) => {
        wanted.current = name;
      }}
      onRecord={(choice) => board.record(targetOf(choice))}
      waitingTools={
        lost ? (
          <button
            type="button"
            aria-label="Back to Deadlock's own"
            title="Back to Deadlock's own"
            onClick={() => {
              board.stopRecording();
              reset(lost);
            }}
          >
            <ArrowCounterClockwise size={16} aria-hidden="true" />
          </button>
        ) : null
      }
      more={
        managed > 0 ? (
          <PageMenu>
            {(close) => (
              <ContextMenuItem
                data-testid="deadlock-binds-reset-all"
                disabled={busy}
                onSelect={() => {
                  close();
                  board.settle();
                  board.say(null);
                  replace(emptyDeadlockBindsConfig(), "all binds");
                }}
              >
                Reset all ({managed})
              </ContextMenuItem>
            )}
          </PageMenu>
        ) : null
      }
      above={
        status.keybindsFileFound || status.userKeysFound || status.remoteUserKeysFound ? null : (
          <p className="panel-note text-warn">
            Launch Deadlock once so Steam creates its keybind files before profile overrides can
            write there.
          </p>
        )
      }
      below={
        <DeadlockCasting
          draft={draft}
          live={live}
          blocked={busy ? "Something else is being saved" : null}
          onChange={change}
        />
      }
      menu={menu}
      question={question}
    />
  );
}
