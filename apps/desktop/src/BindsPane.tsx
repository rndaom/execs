import { type CfgFile, parseCommands } from "@execs/cfglint";
import { useCallback, useContext, useMemo } from "react";
import { BoardPage } from "./binds/BoardPage";
import { type BindChoice, findChoices } from "./binds/choices";
import { KeyMenu, KeyTaken } from "./binds/KeyMenu";
import { bindName, bindWord, isMainBind } from "./binds/keys";
import { useBoard } from "./binds/useBoard";
import { CopySettingsMenu, type CopySettingsSource } from "./components/CopySettings";
import { useAppStatus } from "./hooks/useAppStatus";
import { AutosaveActivity } from "./hooks/useAutosave";
import { draftRecordKey } from "./hooks/useSeededDraft";
import { useSetting } from "./hooks/useSetting";
import {
  applyCustomBind,
  applyRecordedBind,
  autoexecFilePath,
  BIND_ACTIONS,
  BIND_RULES,
  type BindActionId,
  type BindSourceMap,
  type BindsLayer,
  bindActionById,
  bindActionForCommand,
  bindKeyLabel,
  bindParts,
  bindsFilePath,
  bindText,
  canonicalBindKey,
  clearManagedKey,
  ensureAutoexecExecLine,
  normalizeBindCommand,
  recorderOutcomeForKey,
  removeOwnedCustomBind,
  removeOwnedManagedBind,
  TF2_KEY_NAMES,
  validateCustomBind,
} from "./lib/binds-ui";
import { mapsFromFiles } from "./lib/cfg-state";
import { copySettingsBlocked } from "./lib/settings-ui";

/** What a key is picked for. */
type BindTarget = {
  name: string;
  actionId: BindActionId | "custom";
  command: string;
  /** The key it takes the place of; without one it is a key more. */
  from: string | null;
};

const LAST = [
  { id: "move", label: "Move to another key" },
  { id: "also", label: "Add another key" },
  { id: "nothing", label: "Nothing" },
];
/** Esc always opens TF2's menu, so nothing here may take it. */
const isFixedKey = (key: string) => key === "escape";
const sameCommand = (a: string, b: string) => normalizeBindCommand(a) === normalizeBindCommand(b);

export type BindsPaneProps = {
  /** The profile this draft belongs to; a switch must never reuse it. */
  profileId: string | null;
  layer: BindsLayer;
  effectiveBinds: Record<string, string>;
  bindSources?: BindSourceMap;
  startupFiles?: CfgFile[];
  startupInventory?: readonly { path: string }[];
  hudProjection?: { hudRoots?: readonly string[]; selectedHudRoot?: string | null };
  managedText: string;
  /** Blocks capture for other operations, excluding this pane's own save. */
  blocked?: boolean;
  /** Saves the text `take` returns when the write begins, if any; false when that failed. */
  onSave: (take: () => string | null) => Promise<unknown>;
  /** Copy the saved binds to other profiles; offered only when provided. */
  copySettings?: CopySettingsSource;
};

export function BindsPane({
  profileId,
  layer,
  effectiveBinds,
  bindSources = {},
  startupFiles,
  startupInventory,
  hudProjection,
  managedText,
  blocked,
  onSave,
  copySettings,
}: BindsPaneProps) {
  const active = useContext(AutosaveActivity);
  const { running, busy } = useAppStatus();
  const path = bindsFilePath(layer);
  const {
    value: draft,
    change: setDraft,
    unsaved,
  } = useSetting({
    record: draftRecordKey(profileId, "binds"),
    seed: managedText,
    split: bindParts,
    join: bindText,
    rules: BIND_RULES,
    locked: running,
    save: (take) => onSave(() => take()?.next ?? null),
    name: () => "bind",
    tab: "binds",
  });
  const change = useCallback(
    (text: string, actionId: string) =>
      setDraft(text, bindActionById(actionId)?.label ?? "custom command"),
    [setDraft],
  );

  // The draft changes immediately, even while its previous save is in flight.
  // SettingsHost still blocks profile operations and incomplete loads.
  const canRecord = active && !(blocked ?? busy);
  // What TF2 would bind at startup if the managed file held `text`.
  const previewFor = useCallback(
    (text: string) => {
      if (startupFiles) {
        const found = startupFiles.some((file) => file.path === path);
        const revised = startupFiles.map((file) => (file.path === path ? { ...file, text } : file));
        if (!found) revised.push({ path, text });
        const autoexecPath = autoexecFilePath(layer);
        const autoexec = revised.find((file) => file.path === autoexecPath);
        const autoexecText = ensureAutoexecExecLine(autoexec?.text ?? "", "execs_binds", layer);
        if (autoexec) {
          const index = revised.indexOf(autoexec);
          revised[index] = { ...autoexec, text: autoexecText };
        } else revised.push({ path: autoexecPath, text: autoexecText });
        const inferred = mapsFromFiles(revised, layer, startupInventory ?? revised, hudProjection);
        if (inferred.complete) return { binds: inferred.binds, sources: inferred.bindSources };
      }
      // The standalone preview uses the supplied startup map and replays this
      // file. The app supplies all files above so removed keys can reveal an
      // earlier config.cfg assignment accurately.
      const binds = { ...effectiveBinds };
      const sources = { ...bindSources };
      for (const command of parseCommands(managedText, path)) {
        if (command.name === "bind" && command.args[0]) {
          delete binds[command.args[0].toLowerCase()];
          delete sources[command.args[0].toLowerCase()];
        }
      }
      for (const command of parseCommands(text, path)) {
        const key = command.args[0]?.toLowerCase();
        if (command.name === "bind" && key && command.args.length >= 2) {
          binds[key] = command.args.slice(1).join(" ");
          sources[key] = { file: path, line: command.line };
        } else if (command.name === "unbind" && key) {
          delete binds[key];
          delete sources[key];
        }
      }
      return { binds, sources };
    },
    [
      startupFiles,
      startupInventory,
      hudProjection,
      path,
      layer,
      effectiveBinds,
      bindSources,
      managedText,
    ],
  );
  const preview = useMemo(() => previewFor(draft), [previewFor, draft]);

  const binds = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(preview.binds).map(([key, command]) => [canonicalBindKey(key), command]),
      ),
    [preview],
  );
  const originOf = (key: string) => {
    const source = preview.sources[key];
    if (binds[key] === undefined) return undefined;
    if (!source) return "Set in a startup cfg";
    const line = `${source.file}, line ${source.line}`;
    return source.file === path ? `Added in execs (${line})` : `Set in ${line}`;
  };

  const place = `${profileId} ${path} ${active}`;
  const board = useBoard<BindTarget>({
    place,
    canRecord,
    outcomeOf: recorderOutcomeForKey,
    onTake(target, key) {
      if (target.actionId === "custom") {
        const { problem } = validateCustomBind(target.command, key);
        if (problem) {
          board.focus(null);
          board.say(problem);
          return;
        }
      }
      if (binds[key] && !sameCommand(binds[key], target.command)) board.ask({ target, key });
      else assign(target, key);
    },
  });
  const targetOf = (
    { actionId, command }: Pick<BindChoice, "actionId" | "command">,
    from: string | null = null,
  ): BindTarget => ({ name: bindName(command), actionId, command, from });

  /**
   * `text` with `key` off the action, or null when a later cfg binds it again.
   * Deleting the pane's own line is enough only when nothing earlier binds the
   * key; otherwise an `unbind` keeps an inherited binding from coming back.
   */
  function freeKey(text: string, actionId: string, key: string, keepOwnCommand: boolean) {
    const known = bindActionById(actionId);
    const rest = known
      ? removeOwnedManagedBind(text, known.id, key)
      : removeOwnedCustomBind(text, key);
    const left = previewFor(rest).binds[key];
    if (left === undefined || (keepOwnCommand && !bindActionForCommand(left))) return rest;
    const cleared = clearManagedKey(text, key);
    return previewFor(cleared).binds[key] === undefined ? cleared : null;
  }
  function boundLater(text: string, key: string) {
    const origin = previewFor(text).sources[key];
    board.say(
      `${bindKeyLabel(key)} is bound again later by ${
        origin ? `${origin.file}, line ${origin.line}` : "another startup CFG"
      }. Change it in Files.`,
    );
  }

  /** Gives the key to the target and frees the one it takes the place of, as one change. */
  function assign({ actionId, command, from }: BindTarget, key: string) {
    const custom = actionId === "custom";
    const set = custom
      ? applyCustomBind(draft, key, command)
      : applyRecordedBind(draft, actionId, key);
    board.focus(key);
    const after = previewFor(set);
    const origin = after.sources[key];
    if (origin && origin.file !== path && !sameCommand(after.binds[key], command)) {
      boundLater(set, key);
      return;
    }
    let next = set;
    if (from && from !== key) {
      const freed = freeKey(set, actionId, from, !custom);
      if (freed === null) boundLater(clearManagedKey(set, from), from);
      else next = freed;
    }
    if (next !== draft) change(next, actionId);
  }

  /** Leaves a key without anything to do. */
  function removeKey(key: string) {
    const actionId = bindActionForCommand(binds[key])?.id ?? "custom";
    board.focus(key);
    const next = freeKey(draft, actionId, key, false);
    if (next === null) boundLater(clearManagedKey(draft, key), key);
    else change(next, actionId);
  }

  const finderChoices = useCallback(
    (term: string) => {
      const typed = validateCustomBind(term);
      return { groups: findChoices(term, binds, typed, { byKey: true }), typed };
    },
    [binds],
  );
  const { selected } = board;
  const keyChoices = useCallback(
    (term: string) => {
      const typed = validateCustomBind(term, selected ?? undefined);
      const groups = findChoices(term, binds, typed);
      // execs writes a command only to a key that TF2 has a name for.
      return {
        typed,
        groups:
          selected === null || TF2_KEY_NAMES.has(selected)
            ? groups
            : groups
                .map((group) => ({
                  ...group,
                  choices: group.choices.filter(({ actionId }) => actionId !== "custom"),
                }))
                .filter(({ choices }) => choices.length > 0),
      };
    },
    [binds, selected],
  );

  function menu(key: string) {
    const command = binds[key];
    const action = command === undefined ? undefined : bindActionForCommand(command);
    const own = command !== undefined && !action && !validateCustomBind(command, key).problem;
    return (
      <KeyMenu
        key={key}
        keyName={key}
        name={command === undefined ? "Not bound" : bindName(command)}
        source={originOf(key)}
        command={own ? command : undefined}
        current={
          command === undefined ? null : (action?.id ?? `command:${normalizeBindCommand(command)}`)
        }
        choices={keyChoices}
        last={command === undefined ? undefined : LAST}
        disabled={!canRecord}
        onPick={(choice) => {
          board.settle();
          if (command !== undefined && sameCommand(command, choice.command)) board.focus(key);
          else assign(targetOf(choice), key);
        }}
        onLast={(id) => {
          if (id !== "nothing") {
            const from = id === "move" ? key : null;
            board.record(targetOf({ actionId: action?.id ?? "custom", command }, from));
            return;
          }
          board.settle();
          removeKey(key);
        }}
        onClose={board.close}
      />
    );
  }

  function question() {
    if (!board.taken) return null;
    const { target, key } = board.taken;
    return (
      <KeyTaken
        keyName={key}
        name={bindName(binds[key])}
        source={originOf(key)}
        answers={[
          {
            label: `Use for ${target.name}`,
            onPick: () => {
              board.settle();
              assign(target, key);
            },
          },
          { label: "Keep", onPick: () => board.record(target) },
        ]}
        onClose={(back) => (back ? board.stopRecording() : board.record(target))}
      />
    );
  }

  return (
    <BoardPage
      board={board}
      testId="settings-binds"
      place={place}
      bound={Object.keys(binds)}
      faces={(key) =>
        binds[key] === undefined
          ? undefined
          : {
              name: bindName(binds[key]),
              words: [bindWord(binds[key])],
              main: isMainBind(binds[key]),
            }
      }
      titles={(key) =>
        isFixedKey(key)
          ? "Esc always opens TF2's menu"
          : binds[key] && `${bindName(binds[key])}\n${originOf(key)}`
      }
      fixed={isFixedKey}
      choices={finderChoices}
      whereIs={(name) => {
        const command = BIND_ACTIONS.find(({ label }) => label === name)?.command;
        return command === undefined
          ? null
          : {
              keys: Object.keys(binds).filter((key) => sameCommand(binds[key], command)),
              term: name,
            };
      }}
      more={
        copySettings ? (
          <CopySettingsMenu
            scope="binds"
            source={copySettings}
            blockedReason={copySettingsBlocked(running, busy, unsaved)}
          />
        ) : null
      }
      menu={menu}
      question={question}
      onRecord={(choice) => board.record(targetOf(choice))}
    />
  );
}
