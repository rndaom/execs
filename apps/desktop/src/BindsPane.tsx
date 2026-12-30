import { type CfgFile, parseCommands } from "@execs/cfglint";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ActionFinder, WaitingForKey } from "./binds/ActionFinder";
import { Board, isFixedKey } from "./binds/Board";
import { type Choice, findChoices } from "./binds/choices";
import { KeyMenu, KeyTaken } from "./binds/KeyMenu";
import { bindName, drawnKey, keysOffTheDrawing } from "./binds/keys";
import { useKeyRecorder } from "./binds/useKeyRecorder";
import { CopySettings, type CopySettingsSource } from "./components/CopySettings";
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
  UNBINDABLE_KEY_NOTICE_MS,
  validateCustomBind,
} from "./lib/binds-ui";
import { mapsFromFiles } from "./lib/cfg-state";
import { copySettingsBlocked } from "./lib/settings-ui";
import { useFoundSetting } from "./scene/panel/found";
import { Page } from "./scene/panel/Page";
import { useKept } from "./scene/panel/useKept";
import "./binds/keyboard.css";

/** What a key is picked for. */
type Target = {
  actionId: BindActionId | "custom";
  command: string;
  /** The key it takes the place of; without one it is a key more. */
  replaces: string | null;
};
/** The search and the strip that waits for a key; anything else is a key. */
const FINDER = "finder";
const WAITING = "waiting";
const CLOSED = { open: false, term: "" };
const NO_KEYS: readonly string[] = [];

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
  const [recording, setRecording] = useState<Target | null>(null);
  const [recorderNotice, setRecorderNotice] = useState<string | null>(null);
  /** A key picked for something that already does something else. */
  const [taken, setTaken] = useState<{ target: Target; key: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** The key whose menu is open. */
  const [selected, setSelected] = useState<string | null>(null);
  const [cursor, setCursor] = useState("w");
  const [find, setFind] = useState(CLOSED);
  const [hovered, setHovered] = useState<Choice | null>(null);
  /** The keys of the action that was found last. */
  const [shown, setShown] = useState(NO_KEYS);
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: another profile or layer, or leaving the page, ends what was begun.
  useEffect(() => {
    settle();
    setNotice(null);
  }, [profileId, path, active]);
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

  const keys = useRef<HTMLDivElement | null>(null);
  const finder = useRef<HTMLInputElement | null>(null);
  const waiting = useRef<HTMLDivElement | null>(null);
  /** Where the keyboard goes once what has it is gone. */
  const focusNext = useRef<string | null>(null);
  useLayoutEffect(() => {
    const next = focusNext.current;
    if (next === null) return;
    focusNext.current = null;
    const goal =
      next === FINDER
        ? finder.current
        : next === WAITING
          ? waiting.current
          : drawnKey(keys.current, next);
    goal?.focus({ preventScroll: true });
  });

  /** Ends whatever waits for the player. */
  function settle() {
    setRecording(null);
    setRecorderNotice(null);
    setTaken(null);
    setSelected(null);
    setFind(CLOSED);
    setShown(NO_KEYS);
  }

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
    setNotice(
      `${bindKeyLabel(key)} is bound again later by ${
        origin ? `${origin.file}, line ${origin.line}` : "another startup CFG"
      }. Change it in Files.`,
    );
  }

  /** Gives the key to the target and frees the one it takes the place of, as one change. */
  function assign({ actionId, command, replaces }: Target, key: string) {
    const custom = actionId === "custom";
    const set = custom
      ? applyCustomBind(draft, key, command)
      : applyRecordedBind(draft, actionId, key);
    focusNext.current = key;
    const after = previewFor(set);
    const origin = after.sources[key];
    if (
      origin &&
      origin.file !== path &&
      normalizeBindCommand(after.binds[key]) !== normalizeBindCommand(command)
    ) {
      boundLater(set, key);
      return;
    }
    let next = set;
    if (replaces && replaces !== key) {
      const freed = freeKey(set, actionId, replaces, !custom);
      if (freed === null) boundLater(clearManagedKey(set, replaces), replaces);
      else next = freed;
    }
    if (next !== draft) change(next, actionId);
  }

  /** Leaves a key without anything to do. */
  function removeKey(key: string) {
    const actionId = bindActionForCommand(binds[key])?.id ?? "custom";
    focusNext.current = key;
    const next = freeKey(draft, actionId, key, false);
    if (next === null) boundLater(clearManagedKey(draft, key), key);
    else change(next, actionId);
  }

  /** Waits for a key for the target. */
  function record(target: Target) {
    settle();
    setNotice(null);
    if (!canRecord) return;
    focusNext.current = WAITING;
    setRecording(target);
  }
  function stopRecording() {
    const target = recording ?? taken?.target;
    settle();
    if (target) focusNext.current = target.replaces ?? FINDER;
  }

  /** The key that was pressed or clicked while one was waited for. */
  function take(target: Target, key: string) {
    settle();
    if (target.actionId === "custom") {
      const { problem } = validateCustomBind(target.command, key);
      if (problem) {
        focusNext.current = FINDER;
        setNotice(problem);
        return;
      }
    }
    const current = binds[key];
    if (current && normalizeBindCommand(current) !== normalizeBindCommand(target.command))
      setTaken({ target, key });
    else assign(target, key);
  }

  useKeyRecorder({
    on: recording !== null && canRecord,
    chords: false,
    leftClick: false,
    onKey(key) {
      if (!recording) return true;
      const outcome = recorderOutcomeForKey(key);
      if (outcome.kind === "unbindable") {
        // Keep listening: it must not wait on without a word because the key
        // is outside TF2's table.
        setRecorderNotice(outcome.message);
        return false;
      }
      if (outcome.kind === "cancel") stopRecording();
      else take(recording, outcome.key);
      return true;
    },
    onStop: settle,
    onFail() {
      stopRecording();
      setNotice("Mouse capture could not start. Try again.");
    },
  });

  useEffect(() => {
    if (!canRecord) {
      setRecording(null);
      setTaken(null);
    }
  }, [canRecord]);

  // The notice is transient: it explains one rejected key, then gets out of the
  // way so the strip reads true again.
  useEffect(() => {
    if (recorderNotice === null) {
      return;
    }
    const timer = window.setTimeout(() => setRecorderNotice(null), UNBINDABLE_KEY_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [recorderNotice]);

  // An action chosen in All settings: its key gets the keyboard, or the search
  // for it when it has none.
  const found = useFoundSetting("Binds");
  const foundCommand = BIND_ACTIONS.find(({ label }) => label === found?.name)?.command;
  const foundKeys = foundCommand
    ? Object.keys(binds).filter((key) => normalizeBindCommand(binds[key]) === foundCommand)
    : NO_KEYS;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only another action is shown again.
  useEffect(() => {
    if (!found || !foundCommand) return;
    settle();
    if (foundKeys.length > 0) setShown(foundKeys);
    else setFind({ open: true, term: found.name });
  }, [found]);

  const typed = useMemo(() => validateCustomBind(find.term), [find.term]);
  const groups = useMemo(
    () => (find.open ? findChoices(find.term, binds, typed, { byKey: true }) : []),
    [find, binds, typed],
  );
  const searching = find.open && find.term.trim().length > 0;
  const target = recording ?? taken?.target ?? null;
  const lit = recording
    ? recording.replaces
      ? [recording.replaces]
      : NO_KEYS
    : find.open
      ? (hovered?.keys ?? NO_KEYS)
      : shown;
  // A key without a place on the drawing stays until the page is left, to give
  // it something else to do.
  const others = useKept(
    `${profileId} ${active}`,
    keysOffTheDrawing(Object.keys(binds)).map(({ key }) => key),
  );

  function onKey(key: string) {
    if (recording) {
      take(recording, key);
      return;
    }
    const again = selected === key;
    settle();
    setNotice(null);
    if (!again) setSelected(key);
  }

  return (
    <Page
      title="Binds"
      testId="settings-binds"
      actions={
        <>
          {target ? (
            <WaitingForKey
              box={waiting}
              name={bindName(target.command)}
              hint={recording ? (recorderNotice ?? "Press or click a key") : null}
              onStop={stopRecording}
            />
          ) : (
            <ActionFinder
              input={finder}
              term={find.term}
              open={find.open}
              groups={groups}
              typed={typed}
              disabled={!canRecord}
              onTerm={(term) => setFind({ open: true, term })}
              onOpen={() => {
                if (find.open) return;
                settle();
                setFind({ open: true, term: "" });
              }}
              onClose={() => setFind(CLOSED)}
              onActive={setHovered}
              onPick={({ actionId, command, keys: its }) => {
                if (its.length === 0) {
                  record({ actionId, command, replaces: null });
                  return;
                }
                settle();
                setShown(its);
                focusNext.current = its[0];
              }}
            />
          )}
          {copySettings ? (
            <CopySettings
              scope="binds"
              source={copySettings}
              blockedReason={copySettingsBlocked(running, busy, unsaved)}
              inMenu
            />
          ) : null}
        </>
      }
    >
      <div ref={keys} className="binds" data-waiting={recording !== null}>
        <Board
          binds={binds}
          titles={(key) =>
            isFixedKey(key)
              ? "Esc always opens TF2's menu"
              : binds[key] && `${bindName(binds[key])}\n${originOf(key)}`
          }
          others={keysOffTheDrawing(others)}
          cursor={foundKeys[0] ?? cursor}
          selected={selected ?? taken?.key ?? null}
          lit={new Set(lit)}
          among={
            searching
              ? new Set(groups.flatMap(({ choices }) => choices.flatMap((c) => c.keys)))
              : null
          }
          disabled={!canRecord}
          onCursor={(key) => {
            setCursor(key);
            if (!shown.includes(key)) setShown(NO_KEYS);
          }}
          onKey={onKey}
        />
        {selected ? (
          <KeyMenu
            key={selected}
            keyName={selected}
            command={binds[selected]}
            source={originOf(selected)}
            binds={binds}
            disabled={!canRecord}
            onPick={({ actionId, command }) => {
              const key = selected;
              settle();
              const now = binds[key];
              if (now !== undefined && normalizeBindCommand(now) === normalizeBindCommand(command))
                focusNext.current = key;
              else assign({ actionId, command, replaces: null }, key);
            }}
            onMove={() =>
              record({
                actionId: bindActionForCommand(binds[selected])?.id ?? "custom",
                command: binds[selected],
                replaces: selected,
              })
            }
            onRemove={() => {
              settle();
              removeKey(selected);
            }}
            onClose={(back) => {
              setSelected(null);
              if (back) focusNext.current = selected;
            }}
          />
        ) : null}
        {taken ? (
          <KeyTaken
            keyName={taken.key}
            command={binds[taken.key]}
            source={originOf(taken.key)}
            wanted={bindName(taken.target.command)}
            onUse={() => {
              settle();
              assign(taken.target, taken.key);
            }}
            onKeep={() => record(taken.target)}
            onClose={(back) => (back ? stopRecording() : record(taken.target))}
          />
        ) : null}
      </div>
      {notice ? (
        <p role="status" data-testid="bind-notice" className="panel-note text-warn">
          {notice}
        </p>
      ) : null}
    </Page>
  );
}
