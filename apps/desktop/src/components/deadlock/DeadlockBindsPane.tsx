import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BindRow, type RowBinding } from "../../binds/BindRow";
import { CustomBinds } from "../../binds/CustomBinds";
import { type KeyModifier, useKeyRecorder } from "../../binds/useKeyRecorder";
import type { ConfigDraft } from "../../deadlock-scene/panel/host";
import { bindKeyLabel, UNBINDABLE_KEY_NOTICE_MS } from "../../lib/binds-ui";
import type { DeadlockBindsConfig, DeadlockProfileDetail } from "../../lib/bridge";
import {
  cloneDeadlockActionBind,
  cloneDeadlockBindsConfig,
  countManagedDeadlockBinds,
  DEADLOCK_ALT_CAST_OPTIONS,
  DEADLOCK_BIND_ACTIONS,
  DEADLOCK_BIND_GROUPS,
  DEADLOCK_QUICK_CAST_OPTIONS,
  DEADLOCK_QUICK_CAST_SLOTS,
  type DeadlockBindActionDef,
  type DeadlockBindsDraft,
  effectiveActionBind,
  effectiveAltCast,
  effectiveQuickCast,
  emptyDeadlockBindsConfig,
  findDeadlockActionConflicts,
  findDeadlockKeyActions,
  formatDeadlockKeyChord,
  hasQuickCastPressAndHoldConflict,
  searchDeadlockBindActions,
  toDeadlockKeyName,
  validateDeadlockConsoleCommand,
} from "../../lib/deadlock-binds-ui";
import { Page, PageColumns } from "../../scene/panel/Page";
import {
  PanelFind,
  PanelGroup,
  PanelItem,
  PanelPick,
  PanelRows,
  PanelSetting,
} from "../../scene/panel/Panel";
import { useKept } from "../../scene/panel/useKept";

const TABS = [
  { id: "yours", label: "Your binds" },
  ...DEADLOCK_BIND_GROUPS.map(({ id, title }) => ({ id, label: title })),
  { id: "casting", label: "Casting" },
  { id: "custom", label: "Custom" },
];
/** Your binds always has these, and everything else the profile changed. */
const BASICS: readonly string[] = [
  "MoveForward",
  "MoveBackwards",
  "MoveLeft",
  "MoveRight",
  "Mantle",
  "Roll",
  "Crouch",
  "Attack",
  "ADS",
  "Reload",
  "AbilityMelee",
  "HeldItem",
  "AltCast",
  "Interact",
  "Ability1",
  "Ability2",
  "Ability3",
  "Ability4",
  "Item1",
  "Item2",
  "Item3",
  "Item4",
  "OpenHeroSheet",
  "PurchaseQuickbuy",
];
/** A longer category runs on into the next column. */
const LONG_GROUP = 12;

type Slot = "primary" | "secondary";

/** What a recorded key is for. */
type Target = {
  /** The row it was asked in. */
  row: string;
  /** What it takes the place of: one of an action's two keys, or the key of a command. */
  replaces: string | null;
} & (
  | { kind: "action"; action: DeadlockBindActionDef; slot: Slot }
  | { kind: "command"; command: string }
);

const isSet = (key: string | undefined): key is string => Boolean(key && key !== "NONE");
const pickOptions = (options: readonly { id: string; label: string }[]) =>
  options.map(({ id, label }) => ({ id: Number(id), label }));
const QUICK_CASTS = pickOptions(DEADLOCK_QUICK_CAST_OPTIONS);
const ALT_CASTS = pickOptions(DEADLOCK_ALT_CAST_OPTIONS);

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
  const [groupId, setGroupId] = useState("yours");
  const [query, setQuery] = useState("");
  const [recording, setRecording] = useState<Target | null>(null);
  const [recorderNotice, setRecorderNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<{
    target: Target;
    key: string;
    modifier?: KeyModifier;
    usedBy: string[];
    /** A key runs one command, so another one gives way. */
    replaces: boolean;
  } | null>(null);
  const [keyNotice, setKeyNotice] = useState<{ row: string; text: string } | null>(null);
  const [command, setCommand] = useState("");
  const validation = useMemo(() => validateDeadlockConsoleCommand(command), [command]);
  const canRecord = active && !busy;
  const searching = query.trim().length > 0;
  const activeGroup = searching ? "yours" : groupId;

  // biome-ignore lint/correctness/useExhaustiveDependencies: another profile's keys are not the ones asked about.
  useEffect(() => {
    cancel();
    setKeyNotice(null);
    setCommand("");
  }, [detail.id]);
  useEffect(() => {
    if (!canRecord) setRecording(null);
  }, [canRecord]);
  useEffect(() => {
    if (recorderNotice === null) return;
    const timer = window.setTimeout(() => setRecorderNotice(null), UNBINDABLE_KEY_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [recorderNotice]);

  // The key that had the focus may be gone once another one takes its place.
  const focusRow = useRef<string | null>(null);
  useLayoutEffect(() => {
    const row = focusRow.current;
    focusRow.current = null;
    if (row === null || (document.activeElement && document.activeElement !== document.body))
      return;
    document.getElementById(`bind-record-${row}`)?.focus({ preventScroll: true });
  });

  function cancel() {
    setRecording(null);
    setRecorderNotice(null);
    setPending(null);
  }

  function change(name: string, edit: (next: DeadlockBindsDraft) => void) {
    const next = cloneDeadlockBindsConfig(draft);
    edit(next);
    replace(next, name);
  }

  function setKey(action: DeadlockBindActionDef, slot: Slot, key: string, modifier?: string) {
    const bind = cloneDeadlockActionBind(effectiveActionBind(action, draft, live));
    if (slot === "primary") {
      bind.key = key;
      bind.modifier = modifier;
    } else {
      bind.key2 = key;
      bind.modifier2 = modifier;
    }
    change(action.label, (next) => {
      next.actions[action.id] = cloneDeadlockActionBind(bind);
    });
  }

  function assign(target: Target, key: string, modifier?: KeyModifier) {
    if (target.kind === "action") {
      focusRow.current = target.row;
      setKey(target.action, target.slot, key, modifier);
      return;
    }
    focusRow.current = `command-${key}`;
    change("custom command", (next) => {
      if (target.replaces !== null) delete next.consoleBinds[target.replaces];
      next.consoleBinds[key] = target.command;
    });
    if (target.command === command.trim()) setCommand("");
  }

  /** What the key does already, by name. */
  function usersOf(target: Target, key: string, modifier?: KeyModifier): string[] {
    if (target.kind === "action")
      return findDeadlockActionConflicts(target.action.id, key, modifier, draft, live).map(
        ({ label }) => label,
      );
    const users = findDeadlockKeyActions(key, draft, live).map(({ label }) => label);
    const other = runs(key, target.command);
    return other ? [...users, other] : users;
  }

  /** Another command the key runs. */
  function runs(key: string, command: string): string | undefined {
    const now = draft.consoleBinds[key] ?? live.consoleBinds[key];
    return now && now !== command ? now : undefined;
  }

  useKeyRecorder({
    on: recording !== null && canRecord,
    chords: recording?.kind === "action",
    onKey(source, modifier) {
      if (!recording) return true;
      if (source === null) {
        setRecorderNotice("That key cannot be bound in Deadlock.");
        return false;
      }
      cancel();
      focusRow.current = recording.row;
      if (source === "escape") return true;
      const key = toDeadlockKeyName(source);
      const usedBy = usersOf(recording, key, modifier);
      const replaces = recording.kind === "command" && runs(key, recording.command) !== undefined;
      if (usedBy.length > 0) setPending({ target: recording, key, modifier, usedBy, replaces });
      else assign(recording, key, modifier);
      return true;
    },
    onStop() {
      setRecording(null);
      setRecorderNotice(null);
    },
    onFail() {
      if (recording)
        setKeyNotice({ row: recording.row, text: "Mouse capture could not start. Try again." });
      setRecording(null);
    },
  });

  function record(target: Target) {
    if (!canRecord) return;
    cancel();
    setKeyNotice(null);
    setRecording(
      recording?.row === target.row && recording.replaces === target.replaces ? null : target,
    );
  }

  /** What every row shows of the recording and of the question it can lead to. */
  function rowState(id: string) {
    const listening = recording?.row === id;
    const asked = pending?.target.row === id ? pending : null;
    const label = asked ? formatDeadlockKeyChord(asked.key, asked.modifier) : "";
    return {
      id,
      listening,
      replaces: listening ? recording.replaces : null,
      notice: listening ? recorderNotice : null,
      canRecord,
      keyNotice: keyNotice?.row === id ? keyNotice.text : null,
      conflict: asked
        ? {
            key: asked.key,
            command: "",
            label,
            taken: `${label} is bound to ${asked.usedBy.join(", ")}.`,
            words: asked.replaces
              ? undefined
              : {
                  assign: asked.usedBy.length === 1 ? "Use for both" : "Use anyway",
                  keep: "Cancel",
                },
            onAssign: () => {
              setPending(null);
              assign(asked.target, asked.key, asked.modifier);
            },
            onKeep: () => {
              focusRow.current = id;
              setPending(null);
            },
          }
        : null,
    };
  }

  function keysOf(action: DeadlockBindActionDef): RowBinding[] {
    const bind = effectiveActionBind(action, draft, live);
    const owned = draft.actions[action.id] !== undefined;
    const slots: [Slot, string | undefined, string | undefined][] = [
      ["primary", bind.key, bind.modifier],
      ["secondary", bind.key2, bind.modifier2],
    ];
    return slots.flatMap(([slot, key, modifier]) =>
      isSet(key)
        ? [
            {
              key: slot,
              label: formatDeadlockKeyChord(key, modifier),
              title: owned ? "Set in execs" : "Set in Deadlock",
              source: null,
              owned,
            },
          ]
        : [],
    );
  }

  function actionRow(action: DeadlockBindActionDef) {
    const keys = keysOf(action);
    const free: Slot = keys.some(({ key }) => key === "primary") ? "secondary" : "primary";
    return (
      <BindRow
        key={action.id}
        {...rowState(action.id)}
        label={action.label}
        keys={keys}
        full={keys.length > 1}
        onRecord={(replaces) =>
          record({
            kind: "action",
            row: action.id,
            action,
            slot: replaces === null ? free : (replaces as Slot),
            replaces,
          })
        }
        onRemove={({ key }) => {
          cancel();
          focusRow.current = action.id;
          setKey(action, key as Slot, "NONE");
        }}
        onReset={
          draft.actions[action.id]
            ? () => {
                cancel();
                focusRow.current = action.id;
                change(action.label, (next) => {
                  delete next.actions[action.id];
                });
              }
            : undefined
        }
      />
    );
  }

  const term = query.trim().toLowerCase();
  const found = searching
    ? searchDeadlockBindActions(query, (action) => keysOf(action).map(({ label }) => label ?? ""))
    : null;
  const single = activeGroup !== "yours";
  // A row that loses its key stays until the page is left, to give it another.
  const own = useKept(
    `${detail.id} ${active}`,
    DEADLOCK_BIND_ACTIONS.map(({ id }) => id).filter(
      (id) => draft.actions[id] !== undefined || BASICS.includes(id),
    ),
  );
  const groups = DEADLOCK_BIND_GROUPS.filter(({ id }) => !single || activeGroup === id)
    .map((group) => ({
      ...group,
      actions: (found ?? searchDeadlockBindActions("")).filter(
        (action) => action.group === group.id && (single || searching || own.has(action.id)),
      ),
    }))
    .filter(({ actions }) => actions.length > 0);

  const showCasting =
    activeGroup === "casting" || (searching && /quick|cast|alt|ability|item/.test(term));
  const casting = { draft, live, blocked: busy ? "Something else is being saved" : null };

  const customAsked = /custom|console|command|bind/.test(term);
  const saved = detail.binds.consoleBinds ?? {};
  const commands = [
    ...new Set([
      ...Object.keys(draft.consoleBinds),
      // One that was just removed is still in the game's file until that is saved.
      ...Object.keys(live.consoleBinds).filter((key) => saved[key] === undefined),
    ]),
  ]
    .sort()
    .map((key) => ({
      key,
      command: draft.consoleBinds[key] ?? live.consoleBinds[key],
      owned: draft.consoleBinds[key] !== undefined,
    }))
    .filter(
      (entry) =>
        entry.command &&
        (!searching ||
          customAsked ||
          `${entry.key} ${bindKeyLabel(entry.key.toLowerCase())} ${entry.command}`
            .toLowerCase()
            .includes(term)),
    );
  const showCustom =
    activeGroup === "custom" || (activeGroup === "yours" && (customAsked || commands.length > 0));

  const managed = countManagedDeadlockBinds(draft);
  const columns = [
    ...groups.map((group) => (
      <PanelGroup key={group.id} title={single ? undefined : group.title}>
        <PanelRows>{group.actions.map(actionRow)}</PanelRows>
      </PanelGroup>
    )),
    ...(showCasting
      ? [
          <QuickCast key="quick" {...casting} onChange={change} />,
          <AlternateCast key="alternate" {...casting} onChange={change} />,
        ]
      : []),
  ];

  return (
    <Page
      title="Binds"
      testId="deadlock-binds-pane"
      actions={
        managed > 0 ? (
          <button
            type="button"
            data-bind-navigation
            data-testid="deadlock-binds-reset-all"
            className="panel-link"
            disabled={busy}
            onClick={() => {
              cancel();
              replace(emptyDeadlockBindsConfig(), "all binds");
            }}
          >
            Reset all ({managed})
          </button>
        ) : null
      }
      tabs={TABS}
      tab={activeGroup}
      onTab={(id) => {
        cancel();
        setQuery("");
        setGroupId(id);
      }}
      find={
        <PanelFind
          placeholder="Search actions or keys"
          term={query}
          onTerm={(next) => {
            cancel();
            setQuery(next);
          }}
        />
      }
    >
      {status.keybindsFileFound || status.userKeysFound || status.remoteUserKeysFound ? null : (
        <p className="panel-note text-warn">
          Launch Deadlock once so Steam creates its keybind files before profile overrides can write
          there.
        </p>
      )}
      {searching && columns.length === 0 && !showCustom ? (
        <p data-testid="deadlock-binds-empty" className="panel-note">
          Nothing found for "{query.trim()}".
        </p>
      ) : null}
      {columns.length > 0 ? (
        <PageColumns flow={!single || (groups[0]?.actions.length ?? 0) > LONG_GROUP}>
          {columns}
        </PageColumns>
      ) : null}
      {showCustom ? (
        <CustomBinds
          titled={!single}
          command={command}
          placeholder="toggleconsole; say_team mid boss"
          validation={validation}
          onCommand={(next) => {
            cancel();
            setCommand(next);
          }}
          recorder={
            <BindRow
              {...rowState("command")}
              label="Key for this command"
              keys={[]}
              canRecord={canRecord && !validation.problem}
              onRecord={() =>
                record({ kind: "command", row: "command", command: command.trim(), replaces: null })
              }
              onRemove={() => {}}
            />
          }
        >
          {commands.map((entry) => {
            const id = `command-${entry.key}`;
            const label = bindKeyLabel(entry.key.toLowerCase());
            return entry.owned ? (
              <BindRow
                key={entry.key}
                {...rowState(id)}
                label={entry.command}
                keys={[{ key: entry.key, label, title: "Set in execs", source: null, owned: true }]}
                full
                onRecord={(replaces) =>
                  record({ kind: "command", row: id, command: entry.command, replaces })
                }
                onRemove={({ key }) => {
                  cancel();
                  change("custom command", (next) => {
                    delete next.consoleBinds[key];
                  });
                }}
              />
            ) : (
              <PanelItem
                key={entry.key}
                testId={`bind-row-${id}`}
                name={entry.command}
                note="Set in Deadlock"
                end={
                  <span className="bind-cap">
                    <span className="bind-change">{label}</span>
                  </span>
                }
              />
            );
          })}
        </CustomBinds>
      ) : null}
    </Page>
  );
}

type CastingProps = {
  draft: DeadlockBindsDraft;
  live: DeadlockBindsDraft;
  blocked: string | null;
  onChange: (name: string, edit: (next: DeadlockBindsDraft) => void) => void;
};

function QuickCast({ draft, live, blocked, onChange }: CastingProps) {
  return (
    <PanelGroup title="Quick cast">
      <div data-bind-navigation>
        {DEADLOCK_QUICK_CAST_SLOTS.map(({ field, label }) => (
          <PanelSetting
            key={field}
            changed={draft[field] !== undefined}
            back={`Reset ${label} quick cast`}
            blocked={blocked}
            onBack={() =>
              onChange(`${label} quick cast`, (next) => {
                delete next[field];
              })
            }
          >
            <PanelPick
              title
              label={label}
              options={QUICK_CASTS}
              value={effectiveQuickCast(field, draft, live)}
              disabled={blocked !== null}
              onPick={(mode) =>
                onChange(`${label} quick cast`, (next) => {
                  next[field] = mode;
                })
              }
            />
          </PanelSetting>
        ))}
      </div>
    </PanelGroup>
  );
}

function AlternateCast({ draft, live, blocked, onChange }: CastingProps) {
  return (
    <PanelGroup title="Alternate cast">
      <div data-bind-navigation>
        <PanelSetting
          changed={draft.altCastMode !== undefined}
          back="Reset alternate cast"
          blocked={blocked}
          onBack={() =>
            onChange("alternate cast", (next) => {
              delete next.altCastMode;
            })
          }
        >
          <PanelPick
            label="Alternate cast"
            options={ALT_CASTS}
            value={effectiveAltCast(draft, live)}
            disabled={blocked !== null}
            onPick={(mode) =>
              onChange("alternate cast", (next) => {
                next.altCastMode = mode;
              })
            }
          />
        </PanelSetting>
        {hasQuickCastPressAndHoldConflict(draft, live) ? (
          <p role="status" className="panel-note text-warn">
            Press & hold conflicts with Quick, which casts on release.
          </p>
        ) : null}
      </div>
    </PanelGroup>
  );
}
