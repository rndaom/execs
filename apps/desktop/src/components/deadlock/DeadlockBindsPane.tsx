import { ArrowCounterClockwise, MagnifyingGlass, Plus, X } from "@phosphor-icons/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSeededDraft } from "../../hooks/useSeededDraft";
import {
  createBindMouseReleaseGuard,
  setNativeBindMouseCapture,
} from "../../lib/bind-mouse-capture";
import {
  bindKeyLabel,
  sourceKeyFromKeyboardEvent,
  sourceKeyFromMouseButton,
  sourceKeyFromWheelDelta,
} from "../../lib/binds-ui";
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
  type DeadlockQuickCastField,
  deadlockBindsConfigsEqual,
  effectiveActionBind,
  effectiveAltCast,
  effectiveQuickCast,
  emptyDeadlockBindsConfig,
  findDeadlockActionConflicts,
  findDeadlockKeyActions,
  formatDeadlockKeyChord,
  hasQuickCastPressAndHoldConflict,
  modifierFromKeyboardEvent,
  searchDeadlockBindActions,
  serializeDeadlockBindsConfig,
  toDeadlockKeyName,
  validateDeadlockConsoleCommand,
} from "../../lib/deadlock-binds-ui";
import { Alert } from "../ui/Alert";
import { ApplyBar } from "../ui/ApplyBar";
import { ClassTabs } from "../ui/ClassTabs";
import { PaneHeader } from "../ui/PaneHeader";
import { PaneSection } from "../ui/PaneSection";
import { Segmented } from "../ui/Segmented";

type RecordTarget =
  { kind: "action"; actionId: string; slot: "primary" | "secondary" } | { kind: "console" };

type PendingConflict = {
  actionId: string;
  slot: "primary" | "secondary";
  key: string;
  modifier?: string;
  conflicts: DeadlockBindActionDef[];
};

type PendingConsoleConflict = { key: string; command: string; usedBy: string[] };

const MODIFIER_ONLY_KEYS = new Set(["SHIFT", "CTRL", "ALT"]);

const FILTER_TABS = [
  { id: "all", label: "All" },
  { id: "casting", label: "Casting" },
  ...DEADLOCK_BIND_GROUPS.map((g) => ({ id: g.id, label: g.title })),
  { id: "custom", label: "Custom" },
] as const;

export function DeadlockBindsPane({
  detail,
  active,
  running,
  busy,
  onSaveBinds,
  onDirtyChange,
}: {
  detail: DeadlockProfileDetail;
  active: boolean;
  running: boolean;
  busy: boolean;
  onSaveBinds: (config: DeadlockBindsConfig) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const saved = useMemo(() => cloneDeadlockBindsConfig(detail.binds), [detail.binds]);
  const live = useMemo(
    () => cloneDeadlockBindsConfig(detail.bindsStatus.live),
    [detail.bindsStatus.live],
  );
  const [draft, setDraft] = useSeededDraft(saved, serializeDeadlockBindsConfig, detail.id);
  const [saving, setSaving] = useState(false);
  const [groupId, setGroupId] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [recording, setRecording] = useState<RecordTarget | null>(null);
  const [recorderNotice, setRecorderNotice] = useState<string | null>(null);
  const [pendingConflict, setPendingConflict] = useState<PendingConflict | null>(null);
  const [consoleConflict, setConsoleConflict] = useState<PendingConsoleConflict | null>(null);
  const [customCommand, setCustomCommand] = useState("");
  const mouseReleaseGuard = useRef<ReturnType<typeof createBindMouseReleaseGuard> | null>(null);

  useEffect(() => {
    void detail.id;
    setRecording(null);
    setRecorderNotice(null);
    setPendingConflict(null);
    setConsoleConflict(null);
  }, [detail.id]);

  useEffect(() => {
    const guard = createBindMouseReleaseGuard(window);
    mouseReleaseGuard.current = guard;
    return () => {
      guard.dispose();
      mouseReleaseGuard.current = null;
    };
  }, []);

  const dirty = useMemo(() => !deadlockBindsConfigsEqual(draft, saved), [draft, saved]);
  const managedCount = useMemo(() => countManagedDeadlockBinds(draft), [draft]);
  const locked = running || busy || saving;
  const canRecord = active && !locked;

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    return () => {
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);

  const customValidation = useMemo(
    () => validateDeadlockConsoleCommand(customCommand),
    [customCommand],
  );

  const commitActionSlot = useCallback(
    (actionId: string, slot: "primary" | "secondary", key: string, modifier?: string) => {
      const def = DEADLOCK_BIND_ACTIONS.find((a) => a.id === actionId);
      if (!def) return;
      setDraft((curr) => {
        const next = cloneDeadlockBindsConfig(curr);
        const base = cloneDeadlockActionBind(effectiveActionBind(def, curr, live));
        if (slot === "primary") {
          base.key = key;
          if (key === "NONE" || !modifier) {
            delete base.modifier;
          } else {
            base.modifier = modifier;
          }
        } else if (key === "NONE") {
          delete base.key2;
          delete base.modifier2;
        } else {
          base.key2 = key;
          if (!modifier) {
            delete base.modifier2;
          } else {
            base.modifier2 = modifier;
          }
        }
        next.actions[actionId] = base;
        return next;
      });
    },
    [live, setDraft],
  );

  const commitConsoleBind = useCallback(
    (key: string, command: string) => {
      const trimmed = command.trim();
      if (!trimmed) return;
      setDraft((curr) => {
        const next = cloneDeadlockBindsConfig(curr);
        next.consoleBinds[key] = trimmed;
        return next;
      });
      setCustomCommand("");
    },
    [setDraft],
  );

  useEffect(() => {
    if (!recording || !canRecord) return;

    let armed = false;
    const armTimer = window.setTimeout(() => {
      armed = true;
    }, 0);
    let cancelled = false;
    let finished = false;
    let heldSoloModifier: string | null = null;

    void setNativeBindMouseCapture(true).catch(() => {
      if (!cancelled) {
        setRecorderNotice("Mouse capture could not start.");
        setRecording(null);
      }
    });

    function finish(rawSourceKey: string | null, modifier?: string) {
      if (finished || !recording) return;
      if (!rawSourceKey) {
        setRecorderNotice("That key cannot be bound in Deadlock.");
        return;
      }
      const lower = rawSourceKey.toLowerCase();
      if (lower === "escape") {
        finished = true;
        setRecording(null);
        setRecorderNotice(null);
        return;
      }

      const key = toDeadlockKeyName(lower);
      finished = true;
      setRecording(null);
      setRecorderNotice(null);

      if (recording.kind === "console") {
        if (customValidation.problem) return;
        const command = customCommand.trim();
        const boundCommand = draft.consoleBinds[key] ?? live.consoleBinds[key];
        const usedBy = findDeadlockKeyActions(key, draft, live).map((a) => a.label);
        if (boundCommand && boundCommand !== command) usedBy.push(boundCommand);
        if (usedBy.length > 0) {
          setConsoleConflict({ key, command, usedBy });
          return;
        }
        commitConsoleBind(key, command);
        return;
      }

      const conflicts = findDeadlockActionConflicts(recording.actionId, key, modifier, draft, live);
      if (conflicts.length > 0) {
        setPendingConflict({
          actionId: recording.actionId,
          slot: recording.slot,
          key,
          modifier,
          conflicts,
        });
        return;
      }
      commitActionSlot(recording.actionId, recording.slot, key, modifier);
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.repeat) return;
      event.preventDefault();
      event.stopPropagation();
      const source = sourceKeyFromKeyboardEvent(event);
      if (!source) {
        finish(null);
        return;
      }
      const dlKey = toDeadlockKeyName(source);
      // Allow holding Alt/Shift/Ctrl for a chord; bind solo modifier on keyup.
      if (recording?.kind === "action" && MODIFIER_ONLY_KEYS.has(dlKey)) {
        heldSoloModifier = dlKey;
        return;
      }
      heldSoloModifier = null;
      const mod =
        recording?.kind === "action" ? modifierFromKeyboardEvent(event, dlKey) : undefined;
      finish(source, mod);
    }

    function onKeyUp(event: KeyboardEvent) {
      if (!heldSoloModifier || finished) return;
      const source = sourceKeyFromKeyboardEvent(event);
      if (source && toDeadlockKeyName(source) === heldSoloModifier) {
        event.preventDefault();
        event.stopPropagation();
        const solo = heldSoloModifier;
        heldSoloModifier = null;
        finish(solo.toLowerCase());
      }
    }

    function onMouseDown(event: MouseEvent) {
      if (!armed) return;
      event.preventDefault();
      event.stopPropagation();
      mouseReleaseGuard.current?.capture(event.button);
      const source = sourceKeyFromMouseButton(event.button);
      const dlKey = source ? toDeadlockKeyName(source) : "";
      const mod =
        recording?.kind === "action" && source
          ? modifierFromKeyboardEvent(event, dlKey)
          : undefined;
      finish(source, mod);
    }

    function onWheel(event: WheelEvent) {
      if (!armed) return;
      const source = sourceKeyFromWheelDelta(event.deltaY);
      if (!source) return;
      event.preventDefault();
      event.stopPropagation();
      const mod =
        recording?.kind === "action"
          ? modifierFromKeyboardEvent(event, toDeadlockKeyName(source))
          : undefined;
      finish(source, mod);
    }

    function onContextMenu(event: MouseEvent) {
      event.preventDefault();
    }

    function onBlur() {
      if (finished) return;
      finished = true;
      setRecording(null);
      setRecorderNotice(null);
    }

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("wheel", onWheel, { capture: true, passive: false });
    window.addEventListener("contextmenu", onContextMenu, true);
    window.addEventListener("blur", onBlur);

    return () => {
      cancelled = true;
      window.clearTimeout(armTimer);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("wheel", onWheel, true);
      window.removeEventListener("contextmenu", onContextMenu, true);
      window.removeEventListener("blur", onBlur);
      void setNativeBindMouseCapture(false).catch(() => {});
    };
  }, [
    recording,
    canRecord,
    customCommand,
    customValidation.problem,
    draft,
    live,
    commitActionSlot,
    commitConsoleBind,
  ]);

  function resetAction(actionId: string) {
    setDraft((curr) => {
      const next = cloneDeadlockBindsConfig(curr);
      delete next.actions[actionId];
      return next;
    });
  }

  function setQuickCast(field: DeadlockQuickCastField, value: number) {
    setDraft((curr) => ({ ...cloneDeadlockBindsConfig(curr), [field]: value }));
  }

  function resetQuickCast(field: DeadlockQuickCastField) {
    setDraft((curr) => {
      const next = cloneDeadlockBindsConfig(curr);
      delete next[field];
      return next;
    });
  }

  function setAltCast(value: number) {
    setDraft((curr) => ({ ...cloneDeadlockBindsConfig(curr), altCastMode: value }));
  }

  function resetAltCast() {
    setDraft((curr) => {
      const next = cloneDeadlockBindsConfig(curr);
      delete next.altCastMode;
      return next;
    });
  }

  function removeConsoleBind(key: string) {
    setDraft((curr) => {
      const next = cloneDeadlockBindsConfig(curr);
      delete next.consoleBinds[key];
      return next;
    });
  }

  async function handleSave() {
    setSaving(true);
    try {
      await onSaveBinds(cloneDeadlockBindsConfig(draft));
    } finally {
      setSaving(false);
    }
  }

  function handleDiscard() {
    setDraft(cloneDeadlockBindsConfig(saved));
    setRecording(null);
    setPendingConflict(null);
    setConsoleConflict(null);
  }

  const searching = query.trim().length > 0;
  const activeGroup = searching ? "all" : groupId;
  const filteredActions = useMemo(() => searchDeadlockBindActions(query), [query]);

  const visibleGroups = useMemo(() => {
    return DEADLOCK_BIND_GROUPS.filter((g) => activeGroup === "all" || activeGroup === g.id)
      .map((g) => ({
        ...g,
        actions: filteredActions.filter((a) => a.group === g.id),
      }))
      .filter((g) => g.actions.length > 0);
  }, [activeGroup, filteredActions]);

  const showCasting =
    activeGroup === "casting" ||
    (activeGroup === "all" && (!searching || /quick|cast|alt|ability|item/i.test(query.trim())));
  const showCustom =
    activeGroup === "custom" ||
    (activeGroup === "all" &&
      (!searching ||
        /custom|console|bind/i.test(query.trim()) ||
        Object.entries(draft.consoleBinds).some(
          ([k, cmd]) =>
            k.toLowerCase().includes(query.trim().toLowerCase()) ||
            cmd.toLowerCase().includes(query.trim().toLowerCase()),
        )));

  const pressHoldWarning = hasQuickCastPressAndHoldConflict(draft, live);
  const noFilesFound =
    !detail.bindsStatus.keybindsFileFound &&
    !detail.bindsStatus.userKeysFound &&
    !detail.bindsStatus.remoteUserKeysFound;

  const mergedConsoleEntries = useMemo(() => {
    const keys = new Set([
      ...Object.keys(live.consoleBinds ?? {}),
      ...Object.keys(draft.consoleBinds ?? {}),
    ]);
    return [...keys]
      .sort()
      .map((key) => ({
        key,
        command: draft.consoleBinds[key] ?? live.consoleBinds[key] ?? "",
        managed: draft.consoleBinds[key] !== undefined,
      }))
      .filter((entry) => entry.command.length > 0);
  }, [draft.consoleBinds, live.consoleBinds]);

  const recorderStatus =
    recorderNotice ??
    (recording?.kind === "console"
      ? "Press a key (Esc cancels)"
      : "Press key or chord (Esc cancels)");

  return (
    <section data-testid="deadlock-binds-pane" aria-hidden={!active} className="min-w-0 text-left">
      <PaneHeader
        title="Binds"
        actions={
          managedCount > 0 ? (
            <button
              type="button"
              data-testid="deadlock-binds-reset-all"
              disabled={locked}
              onClick={() => {
                setDraft(emptyDeadlockBindsConfig());
                setPendingConflict(null);
                setConsoleConflict(null);
              }}
              className="btn btn-ghost"
            >
              Reset all ({managedCount})
            </button>
          ) : undefined
        }
      />

      <p role="status" className="sr-only">
        {recording ? recorderStatus : ""}
      </p>
      {!recording && recorderNotice ? (
        <Alert tone="warn" className="mb-4">
          {recorderNotice}
        </Alert>
      ) : null}

      {noFilesFound ? (
        <div className="mb-4">
          <Alert tone="warn">
            Launch Deadlock once so Steam creates its keybind files before profile overrides can
            write there.
          </Alert>
        </div>
      ) : null}

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <ClassTabs
          label="Bind categories"
          idPrefix="deadlock-binds-group"
          tabs={FILTER_TABS.map((t) => ({ id: t.id, label: t.label }))}
          selected={activeGroup}
          onSelect={(next) => {
            setQuery("");
            setGroupId(next);
          }}
        />
        <div className="relative w-full sm:w-56">
          <MagnifyingGlass
            size={14}
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-muted"
          />
          <input
            type="search"
            data-testid="deadlock-binds-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search binds…"
            aria-label="Search Deadlock binds"
            className="field w-full py-2 pr-3 pl-8 text-[13px] text-ink placeholder:text-ink-faint focus:outline-none"
          />
        </div>
      </div>

      {showCasting ? (
        <PaneSection
          id="deadlock-binds-casting"
          title="Quick cast & alternate cast"
          as="fieldset"
          first
        >
          {pressHoldWarning ? (
            <div className="mt-2">
              <Alert tone="warn">
                Press &amp; hold alternate cast conflicts with Quick cast (cast on release) in
                Deadlock.
              </Alert>
            </div>
          ) : null}
          <div className="mt-1">
            {DEADLOCK_QUICK_CAST_SLOTS.map((slot) => {
              const overridden = draft[slot.field] !== undefined;
              return (
                <div key={slot.field} className="perf-row">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-center gap-2">
                      <span className="t-row">{slot.label}</span>
                      {overridden ? (
                        <span
                          className="inline-block h-1.5 w-1.5 rounded-full bg-brand"
                          title="Managed by this profile"
                          aria-hidden="true"
                        />
                      ) : null}
                    </div>
                    <div className="flex items-center gap-2">
                      {overridden ? (
                        <button
                          type="button"
                          disabled={locked}
                          onClick={() => resetQuickCast(slot.field)}
                          className="btn btn-quiet px-2 py-1 text-[12px]"
                          aria-label={`Reset ${slot.label} quick cast`}
                        >
                          <ArrowCounterClockwise size={13} aria-hidden="true" />
                        </button>
                      ) : null}
                      <Segmented
                        label={`${slot.label} casting mode`}
                        size="sm"
                        testIdPrefix={`deadlock-bind-qc-${slot.field}`}
                        value={String(effectiveQuickCast(slot.field, draft, live))}
                        disabled={locked}
                        options={DEADLOCK_QUICK_CAST_OPTIONS.map((o) => ({
                          id: o.id,
                          label: o.label,
                        }))}
                        onChange={(next) => setQuickCast(slot.field, Number(next))}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
            <div className="perf-row">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-2">
                  <span className="t-row">Alternate cast mode</span>
                  {draft.altCastMode !== undefined ? (
                    <span
                      className="inline-block h-1.5 w-1.5 rounded-full bg-brand"
                      title="Managed by this profile"
                      aria-hidden="true"
                    />
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  {draft.altCastMode !== undefined ? (
                    <button
                      type="button"
                      disabled={locked}
                      onClick={resetAltCast}
                      className="btn btn-quiet px-2 py-1 text-[12px]"
                      aria-label="Reset Alternate cast mode"
                    >
                      <ArrowCounterClockwise size={13} aria-hidden="true" />
                    </button>
                  ) : null}
                  <Segmented
                    label="Alternate cast mode"
                    size="sm"
                    testIdPrefix="deadlock-bind-altcast"
                    value={String(effectiveAltCast(draft, live))}
                    disabled={locked}
                    options={DEADLOCK_ALT_CAST_OPTIONS.map((o) => ({
                      id: o.id,
                      label: o.label,
                    }))}
                    onChange={(next) => setAltCast(Number(next))}
                  />
                </div>
              </div>
            </div>
          </div>
        </PaneSection>
      ) : null}

      {visibleGroups.map((group, idx) => (
        <PaneSection
          key={group.id}
          id={`deadlock-binds-${group.id}`}
          title={group.title}
          first={!showCasting && idx === 0}
        >
          <ul className="mt-1">
            {group.actions.map((action) => {
              const effective = effectiveActionBind(action, draft, live);
              const overridden = draft.actions[action.id] !== undefined;
              const listeningPrimary =
                recording?.kind === "action" &&
                recording.actionId === action.id &&
                recording.slot === "primary";
              const listeningSecondary =
                recording?.kind === "action" &&
                recording.actionId === action.id &&
                recording.slot === "secondary";
              const conflict = pendingConflict?.actionId === action.id ? pendingConflict : null;
              const hasPrimary = effective.key !== "NONE";
              const hasSecondary = Boolean(effective.key2 && effective.key2 !== "NONE");

              return (
                <li
                  key={action.id}
                  data-testid={`deadlock-bind-row-${action.id}`}
                  className="group border-b border-edge last:border-b-0"
                >
                  <div
                    className={`flex min-h-12 flex-wrap items-center justify-between gap-3 rounded-md px-2 py-1.5 transition-colors duration-150 ${
                      listeningPrimary || listeningSecondary
                        ? "bg-brand/5 ring-1 ring-brand"
                        : "hover:bg-panel"
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="t-row truncate">{action.label}</span>
                      {overridden ? (
                        <span
                          className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-brand"
                          title="Managed by this profile"
                          aria-hidden="true"
                        />
                      ) : null}
                      {listeningPrimary || listeningSecondary ? (
                        <span className="t-meta shrink-0">{recorderStatus}</span>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-1.5">
                      {overridden ? (
                        <button
                          type="button"
                          data-testid={`deadlock-bind-reset-${action.id}`}
                          disabled={locked}
                          onClick={() => resetAction(action.id)}
                          className="btn btn-quiet px-1.5 py-1 text-[12px]"
                          title={`Keep Deadlock's own bind for ${action.label}`}
                          aria-label={`Reset ${action.label}`}
                        >
                          <ArrowCounterClockwise size={13} aria-hidden="true" />
                        </button>
                      ) : null}

                      {/* Primary key cap / recorder */}
                      <div className="relative inline-flex items-center">
                        <button
                          type="button"
                          data-testid={`deadlock-bind-primary-${action.id}`}
                          disabled={!canRecord}
                          aria-label={`${action.label} key: ${
                            listeningPrimary
                              ? "Press a key"
                              : formatDeadlockKeyChord(effective.key, effective.modifier)
                          }`}
                          onClick={() => {
                            setPendingConflict(null);
                            setConsoleConflict(null);
                            setRecorderNotice(null);
                            setRecording(
                              listeningPrimary
                                ? null
                                : { kind: "action", actionId: action.id, slot: "primary" },
                            );
                          }}
                          className={`inline-flex h-7 min-w-10 items-center justify-center rounded border px-2 text-xs font-medium transition-colors ${
                            listeningPrimary
                              ? "border-brand bg-brand/10 text-ink"
                              : hasPrimary
                                ? "border-edge-strong bg-panel-raised text-ink shadow-[inset_0_-1px_0_rgb(0_0_0/0.35)] hover:border-brand/60"
                                : "border-dashed border-edge-strong text-ink-faint hover:text-ink"
                          }`}
                        >
                          {listeningPrimary
                            ? "Press a key"
                            : formatDeadlockKeyChord(effective.key, effective.modifier)}
                        </button>
                        {hasPrimary && !listeningPrimary ? (
                          <button
                            type="button"
                            data-testid={`deadlock-bind-clear-primary-${action.id}`}
                            disabled={locked}
                            aria-label={`Unbind ${action.label}`}
                            onClick={() => commitActionSlot(action.id, "primary", "NONE")}
                            className="absolute -top-1.5 -right-1.5 flex size-4 items-center justify-center rounded-full border border-edge-strong bg-panel text-ink-muted opacity-0 transition-opacity group-hover:opacity-100 hover:text-ink focus-visible:opacity-100 disabled:hidden"
                          >
                            <X size={9} weight="bold" aria-hidden="true" />
                          </button>
                        ) : null}
                      </div>

                      {/* Secondary key cap / add button */}
                      <div className="relative inline-flex items-center">
                        <button
                          type="button"
                          data-testid={`deadlock-bind-secondary-${action.id}`}
                          disabled={!canRecord}
                          aria-label={
                            listeningSecondary
                              ? `${action.label} secondary key: Press a key`
                              : hasSecondary
                                ? `${action.label} secondary key: ${formatDeadlockKeyChord(effective.key2 ?? "NONE", effective.modifier2)}`
                                : `Add secondary key for ${action.label}`
                          }
                          onClick={() => {
                            setPendingConflict(null);
                            setConsoleConflict(null);
                            setRecorderNotice(null);
                            setRecording(
                              listeningSecondary
                                ? null
                                : { kind: "action", actionId: action.id, slot: "secondary" },
                            );
                          }}
                          className={`inline-flex h-7 items-center justify-center gap-1 rounded border px-2 text-xs font-medium transition-colors ${
                            listeningSecondary
                              ? "border-brand bg-brand/10 text-ink"
                              : hasSecondary
                                ? "border-edge-strong bg-panel-raised text-ink shadow-[inset_0_-1px_0_rgb(0_0_0/0.35)] hover:border-brand/60"
                                : "border-dashed border-edge-strong text-ink-muted opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-ink"
                          }`}
                          title={hasSecondary ? "Change secondary key" : "Add secondary key"}
                        >
                          {listeningSecondary ? (
                            "Press a key"
                          ) : hasSecondary ? (
                            formatDeadlockKeyChord(effective.key2 ?? "NONE", effective.modifier2)
                          ) : (
                            <>
                              <Plus size={11} aria-hidden="true" /> Alt
                            </>
                          )}
                        </button>
                        {hasSecondary && !listeningSecondary ? (
                          <button
                            type="button"
                            data-testid={`deadlock-bind-clear-secondary-${action.id}`}
                            disabled={locked}
                            aria-label={`Remove secondary key for ${action.label}`}
                            onClick={() => commitActionSlot(action.id, "secondary", "NONE")}
                            className="absolute -top-1.5 -right-1.5 flex size-4 items-center justify-center rounded-full border border-edge-strong bg-panel text-ink-muted opacity-0 transition-opacity group-hover:opacity-100 hover:text-ink focus-visible:opacity-100 disabled:hidden"
                          >
                            <X size={9} weight="bold" aria-hidden="true" />
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  {conflict ? (
                    <div
                      data-testid={`deadlock-bind-conflict-${action.id}`}
                      className="px-2 pt-1.5 pb-3"
                    >
                      <p className="t-meta">
                        <span className="font-medium text-ink">
                          {formatDeadlockKeyChord(conflict.key, conflict.modifier)}
                        </span>{" "}
                        is already bound to {conflict.conflicts.map((c) => c.label).join(", ")}.
                      </p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <button
                          type="button"
                          data-testid={`deadlock-bind-conflict-use-${action.id}`}
                          className="btn btn-primary"
                          onClick={() => {
                            commitActionSlot(
                              conflict.actionId,
                              conflict.slot,
                              conflict.key,
                              conflict.modifier,
                            );
                            setPendingConflict(null);
                          }}
                        >
                          Use for {action.label}
                        </button>
                        <button
                          type="button"
                          className="btn btn-quiet"
                          onClick={() => setPendingConflict(null)}
                        >
                          Keep current
                        </button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </PaneSection>
      ))}

      {showCustom ? (
        <PaneSection
          id="deadlock-binds-custom"
          title="Custom console binds"
          first={!showCasting && visibleGroups.length === 0}
        >
          <p className="t-meta mt-1">
            Written to <code>user_keys_0_slot0.vcfg</code> and Steam Cloud{" "}
            <code>remote/user_keys.vcfg</code>.
          </p>
          <div className="mt-3 flex flex-wrap items-start gap-2">
            <div className="min-w-0 flex-1">
              <input
                type="text"
                data-testid="deadlock-bind-custom-command"
                value={customCommand}
                disabled={locked}
                maxLength={512}
                placeholder="disconnect, toggleconsole, say_team mid boss…"
                aria-label="Custom console command"
                onChange={(e) => setCustomCommand(e.target.value)}
                className="field w-full px-3 py-2 font-mono text-[13px] text-ink placeholder:text-ink-faint focus:outline-none"
              />
              {customCommand && customValidation.problem ? (
                <p className="t-meta mt-1 text-warn">{customValidation.problem}</p>
              ) : null}
              {recording?.kind === "console" ? (
                <p className="t-meta mt-1">{recorderStatus}</p>
              ) : null}
            </div>
            <button
              type="button"
              data-testid="deadlock-bind-custom-record"
              disabled={!canRecord || customValidation.problem !== null}
              onClick={() => {
                setPendingConflict(null);
                setConsoleConflict(null);
                setRecorderNotice(null);
                setRecording(recording?.kind === "console" ? null : { kind: "console" });
              }}
              className={`btn ${recording?.kind === "console" ? "btn-primary" : "btn-ghost"}`}
            >
              {recording?.kind === "console" ? "Press a key…" : "Bind key"}
            </button>
          </div>

          {consoleConflict ? (
            <div data-testid="deadlock-bind-custom-conflict" className="mt-3">
              <p className="t-meta">
                <span className="font-medium text-ink">
                  {formatDeadlockKeyChord(consoleConflict.key)}
                </span>{" "}
                is already bound to {consoleConflict.usedBy.join(", ")}.
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  data-testid="deadlock-bind-custom-conflict-use"
                  disabled={locked}
                  className="btn btn-primary"
                  onClick={() => {
                    commitConsoleBind(consoleConflict.key, consoleConflict.command);
                    setConsoleConflict(null);
                  }}
                >
                  Bind anyway
                </button>
                <button
                  type="button"
                  className="btn btn-quiet"
                  onClick={() => setConsoleConflict(null)}
                >
                  Keep current
                </button>
              </div>
            </div>
          ) : null}

          {mergedConsoleEntries.length > 0 ? (
            <ul className="mt-3">
              {mergedConsoleEntries.map((entry) => (
                <li
                  key={entry.key}
                  data-testid={`deadlock-console-bind-${entry.key}`}
                  className="flex min-h-11 items-center justify-between gap-3 border-b border-edge px-2 py-1.5 last:border-b-0"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <code className="t-row truncate font-mono text-[13px]">{entry.command}</code>
                    {entry.managed ? (
                      <span
                        className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-brand"
                        title="Managed by this profile"
                        aria-hidden="true"
                      />
                    ) : (
                      <span className="badge">Live</span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="inline-flex h-7 min-w-8 items-center justify-center rounded border border-edge-strong bg-panel-raised px-2 text-xs font-medium text-ink">
                      {bindKeyLabel(entry.key.toLowerCase())}
                    </span>
                    {entry.managed ? (
                      <button
                        type="button"
                        data-testid={`deadlock-console-bind-remove-${entry.key}`}
                        disabled={locked}
                        aria-label={`Remove console bind ${entry.key}`}
                        onClick={() => removeConsoleBind(entry.key)}
                        className="btn btn-quiet px-1.5 py-1 text-[12px]"
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
        </PaneSection>
      ) : null}

      {dirty ? (
        <ApplyBar
          status={
            managedCount === 0
              ? "Restore Deadlock's own keybinds"
              : `${managedCount} ${managedCount === 1 ? "binding" : "bindings"} managed by this profile`
          }
          actionLabel={saving ? "Saving…" : "Apply"}
          lockedLabel="Close Deadlock to apply"
          running={running}
          locked={locked}
          dirty={dirty}
          testId="deadlock-binds-apply"
          extra={
            <button
              type="button"
              data-testid="deadlock-binds-discard"
              disabled={busy || saving}
              onClick={handleDiscard}
              className="btn btn-ghost"
            >
              Discard
            </button>
          }
          onApply={handleSave}
        />
      ) : null}
    </section>
  );
}
