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
import { BindRow, type RowBinding } from "./binds/BindRow";
import { CustomBinds } from "./binds/CustomBinds";
import { CopySettings, type CopySettingsSource } from "./components/CopySettings";
import { useAppStatus } from "./hooks/useAppStatus";
import { AutosaveActivity } from "./hooks/useAutosave";
import { draftRecordKey } from "./hooks/useSeededDraft";
import { useSetting } from "./hooks/useSetting";
import { createBindMouseReleaseGuard, setNativeBindMouseCapture } from "./lib/bind-mouse-capture";
import {
  actionBindings,
  applyCustomBind,
  applyRecordedBind,
  autoexecFilePath,
  BIND_GROUPS,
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
  clearManagedKey,
  ensureAutoexecExecLine,
  normalizeBindCommand,
  ownedCustomBinds,
  recorderOutcomeForKey,
  removeOwnedCustomBind,
  removeOwnedManagedBind,
  searchBindActions,
  sourceKeyFromKeyboardEvent,
  sourceKeyFromMouseButton,
  sourceKeyFromWheelDelta,
  UNBINDABLE_KEY_NOTICE_MS,
  validateCustomBind,
} from "./lib/binds-ui";
import { mapsFromFiles } from "./lib/cfg-state";
import { copySettingsBlocked } from "./lib/settings-ui";
import { Page, PageColumns } from "./scene/panel/Page";
import { PanelFind, PanelGroup, PanelRows } from "./scene/panel/Panel";
import { useKept } from "./scene/panel/useKept";

const TABS = [
  { id: "yours", label: "Your binds" },
  ...BIND_GROUPS.map(({ id, title }) => ({ id, label: title })),
  { id: "custom", label: "Custom" },
];
/** Your binds always has these, and everything else that has a key. */
const BASICS: readonly BindActionId[] = [
  "forward",
  "back",
  "moveleft",
  "moveright",
  "jump",
  "duck",
  "attack",
  "attack2",
  "reload",
  "slot1",
  "slot2",
  "slot3",
  "lastinv",
  "voice",
  "medic",
];
/** A longer category runs on into the next column. */
const LONG_GROUP = 12;

/** What a recorded key is for. */
type Target = {
  /** The row it was asked in. */
  row: string;
  actionId: BindActionId | "custom";
  command: string;
  /** The key it takes the place of; without one it is a key more. */
  replaces: string | null;
};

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
  const mouseReleaseGuard = useRef<ReturnType<typeof createBindMouseReleaseGuard> | null>(null);
  const [pendingKey, setPendingKey] = useState<{
    target: Target;
    key: string;
    command: string;
    source: string;
  } | null>(null);
  const [keyNotice, setKeyNotice] = useState<{ row: string; text: string } | null>(null);
  const [groupId, setGroupId] = useState("yours");
  const [query, setQuery] = useState("");
  const [customCommand, setCustomCommand] = useState("");
  const customValidation = useMemo(() => validateCustomBind(customCommand), [customCommand]);
  const searching = query.trim().length > 0;
  const activeGroupId = searching ? "yours" : groupId;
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
  useEffect(() => {
    const guard = createBindMouseReleaseGuard(window);
    mouseReleaseGuard.current = guard;
    return () => {
      guard.dispose();
      mouseReleaseGuard.current = null;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A profile or layer change invalidates an unfinished key review.
  useEffect(() => {
    setRecording(null);
    setRecorderNotice(null);
    setPendingKey(null);
    setKeyNotice(null);
    setCustomCommand("");
  }, [profileId, path]);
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

  // The key that had the focus may be gone once another one takes its place.
  const focusRow = useRef<string | null>(null);
  useLayoutEffect(() => {
    const row = focusRow.current;
    focusRow.current = null;
    if (row === null || (document.activeElement && document.activeElement !== document.body))
      return;
    document.getElementById(`bind-record-${row}`)?.focus({ preventScroll: true });
  });

  /**
   * `text` with `key` off the action, or null when a later cfg binds it again.
   * Deleting the pane's own line is enough only when nothing earlier binds the
   * key; otherwise an `unbind` keeps an inherited binding from coming back.
   */
  const freeKey = useCallback(
    (text: string, actionId: string, key: string, keepOwnCommand: boolean) => {
      const known = bindActionById(actionId);
      const rest = known
        ? removeOwnedManagedBind(text, known.id, key)
        : removeOwnedCustomBind(text, key);
      const left = previewFor(rest).binds[key];
      if (left === undefined || (keepOwnCommand && !bindActionForCommand(left))) return rest;
      const cleared = clearManagedKey(text, key);
      return previewFor(cleared).binds[key] === undefined ? cleared : null;
    },
    [previewFor],
  );
  const boundLater = useCallback(
    (row: string, text: string, key: string) => {
      const origin = previewFor(text).sources[key];
      setKeyNotice({
        row,
        text: `${bindKeyLabel(key)} is bound again later by ${
          origin ? `${origin.file}, line ${origin.line}` : "another startup CFG"
        }. Change it in Files.`,
      });
    },
    [previewFor],
  );

  /** Gives the key to the target and frees the one it takes the place of, as one change. */
  const assign = useCallback(
    ({ row, actionId, command, replaces }: Target, key: string) => {
      const custom = actionId === "custom";
      const set = custom
        ? applyCustomBind(draft, key, command)
        : applyRecordedBind(draft, actionId, key);
      let next = set;
      const shownIn = row.startsWith("custom-") ? `custom-${key}` : row;
      focusRow.current = shownIn;
      if (replaces && replaces !== key) {
        const freed = freeKey(set, actionId, replaces, !custom);
        if (freed === null) boundLater(shownIn, clearManagedKey(set, replaces), replaces);
        else next = freed;
      }
      if (next !== draft) change(next, actionId);
    },
    [draft, change, freeKey, boundLater],
  );

  useEffect(() => {
    if (recording === null || !canRecord) {
      return;
    }

    let armed = false;
    const armTimer = window.setTimeout(() => {
      armed = true;
    }, 0);
    let cancelled = false;
    void setNativeBindMouseCapture(true).catch(() => {
      if (!cancelled) {
        setKeyNotice({
          row: recording.row,
          text: "Mouse capture could not start. Try recording again.",
        });
        setRecording(null);
      }
    });

    let finished = false;
    function finish(key: string | null) {
      if (finished) return;
      const outcome = recorderOutcomeForKey(key);
      if (outcome.kind === "unbindable") {
        // Keep listening: the recorder must not sit open with no explanation
        // just because the key is outside TF2's table.
        setRecorderNotice(outcome.message);
        return;
      }
      finished = true;
      const target = recording;
      setRecording(null);
      if (outcome.kind === "cancel" || !target) return;
      focusRow.current = target.row;
      if (target.actionId === "custom") {
        const { problem } = validateCustomBind(target.command, outcome.key);
        if (problem) {
          setKeyNotice({ row: target.row, text: problem });
          return;
        }
      }
      const current = preview.binds[outcome.key];
      if (current && normalizeBindCommand(current) !== normalizeBindCommand(target.command)) {
        const origin = preview.sources[outcome.key];
        setPendingKey({
          target,
          key: outcome.key,
          command: current,
          source: origin ? `${origin.file}:${origin.line}` : "another startup CFG",
        });
        return;
      }
      assign(target, outcome.key);
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.repeat) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      finish(sourceKeyFromKeyboardEvent(event));
    }

    function onMouseDown(event: MouseEvent) {
      if (!armed) {
        return;
      }
      // The tabs and the search end capture; their click must not become mouse1.
      const navigation =
        event.button === 0 && event.target instanceof Element
          ? event.target.closest("[data-bind-navigation], .page-bar")
          : null;
      if (navigation) {
        // The recording row's own click stops it; clearing here would restart it.
        if (navigation.getAttribute("aria-pressed") === "true") return;
        setRecording(null);
        setRecorderNotice(null);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      mouseReleaseGuard.current?.capture(event.button);
      finish(sourceKeyFromMouseButton(event.button));
    }

    function onMouseUp(event: MouseEvent) {
      // Some hosts deliver the side-button release without a DOM press.
      if (!armed || event.defaultPrevented || event.button < 3) return;
      event.preventDefault();
      event.stopPropagation();
      mouseReleaseGuard.current?.capture(event.button);
      mouseReleaseGuard.current?.release(event);
      finish(sourceKeyFromMouseButton(event.button));
    }

    function onBlur() {
      setRecording(null);
      setRecorderNotice(null);
    }

    function onWheel(event: WheelEvent) {
      if (!armed || event.deltaY === 0) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      finish(sourceKeyFromWheelDelta(event.deltaY));
    }

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("mouseup", onMouseUp, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("wheel", onWheel, { capture: true, passive: false });
    return () => {
      cancelled = true;
      void setNativeBindMouseCapture(false).catch(() => {});
      window.clearTimeout(armTimer);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("mouseup", onMouseUp, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("wheel", onWheel, true);
    };
  }, [recording, canRecord, preview, assign]);

  useEffect(() => {
    if (!canRecord) {
      setRecording(null);
    }
  }, [canRecord]);

  // The notice is transient: it explains one rejected key, then gets out of the
  // way so the recorder line reads true again.
  useEffect(() => {
    if (recorderNotice === null) {
      return;
    }
    const timer = window.setTimeout(() => setRecorderNotice(null), UNBINDABLE_KEY_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [recorderNotice]);

  /** Starts listening for the target's key, or stops when its row already does. */
  function record(target: Target) {
    if (!canRecord) return;
    setRecorderNotice(null);
    setPendingKey(null);
    setKeyNotice(null);
    setRecording((current) => (current?.row === target.row ? null : target));
  }

  /** Remove one key from an action so it runs nothing. */
  function removeKey(row: string, actionId: string, key: string) {
    const next = freeKey(draft, actionId, key, false);
    if (next === null) {
      boundLater(row, clearManagedKey(draft, key), key);
      return;
    }
    setKeyNotice(null);
    focusRow.current = row;
    change(next, actionId);
  }

  function cancelCapture() {
    setRecording(null);
    setRecorderNotice(null);
    setPendingKey(null);
  }

  const bindingsFor = (id: BindActionId) =>
    actionBindings(preview.binds, preview.sources, draft, path, id);
  const customOwned = new Set(ownedCustomBinds(draft).map((bind) => bind.key));
  const customRows = Object.entries(preview.binds).filter(
    ([key, command]) =>
      (!bindActionForCommand(command) || customOwned.has(key)) &&
      (!searching ||
        `${key} ${bindKeyLabel(key)} ${command}`
          .toLowerCase()
          .includes(query.trim().toLowerCase())),
  );
  const showCustom =
    activeGroupId === "custom" || (activeGroupId === "yours" && customRows.length > 0);
  const matches = searching
    ? searchBindActions(query, (id) => bindingsFor(id).map((binding) => binding.key))
    : null;
  const single = activeGroupId !== "yours";
  // A row that loses its key stays until the page is left, to give it another.
  const bound = useKept(
    `${profileId} ${active}`,
    BIND_GROUPS.flatMap(({ ids }) => ids).filter((id) => bindingsFor(id).length > 0),
  );
  const shows = (id: BindActionId) =>
    matches ? matches.has(id) : single || BASICS.includes(id) || bound.has(id);
  const visibleGroups = BIND_GROUPS.filter((group) => !single || group.id === activeGroupId)
    .map((group) => ({ ...group, ids: group.ids.filter((id) => shows(id)) }))
    .filter((group) => group.ids.length > 0);

  const row = (
    id: string,
    actionId: BindActionId | "custom",
    label: string,
    command: string,
    keys: RowBinding[],
  ) => {
    const pending = pendingKey?.target.row === id ? pendingKey : null;
    const listening = recording?.row === id ? recording : null;
    return {
      id,
      label,
      keys,
      listening: listening !== null,
      replaces: listening?.replaces ?? null,
      notice: listening ? recorderNotice : null,
      canRecord,
      onRecord: (replaces: string | null) => record({ row: id, actionId, command, replaces }),
      onRemove: (binding: RowBinding) => removeKey(id, actionId, binding.key),
      keyNotice: keyNotice?.row === id ? keyNotice.text : null,
      conflict: pending
        ? {
            ...pending,
            onAssign: () => {
              setPendingKey(null);
              assign(pending.target, pending.key);
            },
            onKeep: () => {
              focusRow.current = id;
              setPendingKey(null);
            },
          }
        : null,
    };
  };
  const groups = visibleGroups.map((group) => (
    <PanelGroup key={group.id} title={single ? undefined : group.title}>
      <PanelRows>
        {group.ids.map((actionId) => {
          const action = bindActionById(actionId);
          return action ? (
            <BindRow
              key={actionId}
              {...row(actionId, actionId, action.label, action.command, bindingsFor(actionId))}
            />
          ) : null;
        })}
      </PanelRows>
    </PanelGroup>
  ));

  return (
    <Page
      title="Binds"
      testId="settings-binds"
      actions={
        copySettings ? (
          <CopySettings
            scope="binds"
            source={copySettings}
            blockedReason={copySettingsBlocked(running, busy, unsaved)}
          />
        ) : null
      }
      tabs={TABS}
      tab={activeGroupId}
      onTab={(id) => {
        cancelCapture();
        setQuery("");
        setGroupId(id);
      }}
      find={
        <PanelFind
          placeholder="Search actions or keys"
          term={query}
          onTerm={(term) => {
            cancelCapture();
            setQuery(term);
          }}
        />
      }
    >
      {searching && groups.length === 0 && !showCustom ? (
        <p data-testid="bind-search-empty" className="panel-note">
          Nothing found for "{query.trim()}".
        </p>
      ) : null}
      {groups.length > 0 ? (
        <PageColumns flow={!single || visibleGroups[0].ids.length > LONG_GROUP}>
          {groups}
        </PageColumns>
      ) : null}
      {showCustom ? (
        <CustomBinds
          titled={!single}
          command={customCommand}
          validation={customValidation}
          onCommand={(command) => {
            cancelCapture();
            setCustomCommand(command);
          }}
          recorder={
            <BindRow
              {...row("custom", "custom", "Key for this command", customCommand.trim(), [])}
              canRecord={canRecord && !customValidation.problem}
            />
          }
        >
          {customRows.map(([key, command]) => {
            const id = `custom-${key}`;
            const binding = {
              key,
              source: preview.sources[key] ?? null,
              owned: customOwned.has(key) && preview.sources[key]?.file === path,
            };
            const actions = row(id, "custom", command, command, [binding]);
            return (
              <BindRow
                key={key}
                {...actions}
                onRecord={(replaces) => {
                  // The field takes the command too, to change it there.
                  setCustomCommand(command);
                  if (!validateCustomBind(command).problem) actions.onRecord(replaces);
                }}
              />
            );
          })}
        </CustomBinds>
      ) : null}
    </Page>
  );
}
