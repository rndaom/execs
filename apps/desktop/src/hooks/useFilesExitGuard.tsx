import { useRef, useState, useSyncExternalStore } from "react";
import { Modal } from "../components/ui/Modal";
import type { DirtyFileDraft, FilesDraftStore } from "../lib/files-drafts";
import { saveFileDrafts } from "../lib/files-exit";
import type { GameId } from "../lib/game";
import { createSettingsDraftStore, type SettingsDraftStore } from "../lib/settings-drafts";
import { SETTINGS_TAB_LABELS, type SettingsTab } from "../lib/settings-ui";
import { useNativeCloseGuard } from "./useNativeCloseGuard";

export function useFilesExitGuard(
  store: FilesDraftStore,
  gameRunning: boolean,
  busy = false,
  suppliedSettings?: SettingsDraftStore,
  onOpenPane?: (tab: SettingsTab) => void,
  game: GameId = "tf2",
  maintenance: string | null = null,
) {
  const running = gameRunning || maintenance !== null;
  const [localSettings] = useState(createSettingsDraftStore);
  const settings = suppliedSettings ?? localSettings;
  const settingsDrafts = useSyncExternalStore(settings.subscribe, settings.getSnapshot);
  const operationBusy = busy || settings.isWriting();
  const latest = useRef({ running, busy });
  latest.current = { running, busy };
  const saver = useRef<((draft: DirtyFileDraft) => Promise<boolean>) | null>(null);
  const action = useRef<(() => void | Promise<void>) | null>(null);
  const cancelled = useRef<(() => void) | undefined>(undefined);
  const saving = useRef(false);
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  function request(next: () => void | Promise<void>, native = false, onCancel?: () => void) {
    if (action.current || saving.current) {
      onCancel?.();
      return;
    }
    const current = latest.current;
    const pendingSettings = settings.getSnapshot();
    if (
      store.dirty().length === 0 &&
      pendingSettings.length === 0 &&
      !current.busy &&
      !settings.isWriting()
    ) {
      void Promise.resolve()
        .then(next)
        .catch((err) => {
          setError(err instanceof Error ? err.message : String(err));
        });
      return;
    }
    action.current = next;
    cancelled.current = onCancel;
    setError(null);
    setOpen(true);
    // Native close saves ordinary unlocked autosaves immediately. Files retain
    // their explicit Save / Discard / Cancel decision.
    if (
      native &&
      store.dirty().length === 0 &&
      !current.running &&
      !current.busy &&
      pendingSettings.length > 0 &&
      pendingSettings.every((entry) => entry.save && !entry.save.locked)
    ) {
      void finish(true, true);
    }
  }
  function cancel() {
    if (saving.current) return;
    action.current = null;
    setOpen(false);
    cancelled.current?.();
    cancelled.current = undefined;
  }
  async function finish(save: boolean, awaitSettings = false) {
    if (saving.current || latest.current.busy || (settings.isWriting() && !awaitSettings)) return;
    saving.current = true;
    setWorking(true);
    setError(null);
    try {
      if (save && settings.getSnapshot().length > 0) {
        if (latest.current.running || !(await settings.flush())) {
          setError(
            "Settings drafts kept. Retry the save, open the responsible pane, or discard the edits.",
          );
          return;
        }
      }
      if (save && store.dirty().length > 0) {
        if (
          latest.current.running ||
          !saver.current ||
          !(await saveFileDrafts(
            store,
            (draft) => saver.current?.(draft) ?? Promise.resolve(false),
          ))
        ) {
          setError(
            `Drafts kept. Close ${gameLabel} and resolve any save errors before continuing.`,
          );
          return;
        }
      } else if (!save) {
        if (!settings.discard()) {
          setError("Wait for settings writes to finish before discarding drafts.");
          return;
        }
        store.discardAll();
      }
      if (
        store.dirty().length > 0 ||
        settings.getSnapshot().length > 0 ||
        latest.current.busy ||
        settings.isWriting()
      ) {
        setError("Changes are still pending. Review them before continuing.");
        return;
      }
      const next = action.current;
      await next?.();
      action.current = null;
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      saving.current = false;
      setWorking(false);
    }
  }
  const closeGuard = useNativeCloseGuard(
    store,
    (next) => request(next, true),
    operationBusy,
    settings,
  );
  const gameLabel = game === "deadlock" ? "Deadlock" : "TF2";
  const drafts = store.dirty();
  const hasSettings = settingsDrafts.length > 0;
  const hasDrafts = drafts.length > 0 || hasSettings;
  const hasExplicitDrafts = settingsDrafts.some((entry) => !entry.save);
  const paneGroups: {
    key: string;
    label: string;
    entries: typeof settingsDrafts;
    open?: () => void;
  }[] = [];
  for (const entry of settingsDrafts) {
    const label = entry.label ?? SETTINGS_TAB_LABELS[entry.tab];
    const key = `${entry.game ?? "tf2"}:${label}`;
    const existing = paneGroups.find((group) => group.key === key);
    if (existing) {
      existing.entries = [...existing.entries, entry];
    } else {
      paneGroups.push({
        key,
        label,
        entries: [entry],
        open: entry.onOpen ?? (onOpenPane ? () => onOpenPane(entry.tab) : undefined),
      });
    }
  }
  return {
    saver,
    request,
    ready: closeGuard.ready,
    error: closeGuard.error ?? (!open ? error : null),
    modal: (
      <Modal
        open={open}
        title={
          hasSettings
            ? "Resolve pending changes?"
            : hasDrafts
              ? "Save Files drafts?"
              : "Finish current operation?"
        }
        description={
          hasExplicitDrafts
            ? "Apply changes from their panes, or discard them before continuing."
            : hasDrafts
              ? "Save your edits before continuing, or explicitly discard them."
              : "Continue once the current operation has finished."
        }
        onClose={cancel}
        initialFocusRef={cancelButton}
        testId="files-exit-guard"
        className="fixed top-1/2 left-1/2 z-50 max-h-[calc(100vh-2rem)] w-[min(38rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto"
      >
        <ul className="t-meta mt-3 space-y-2 text-ink-muted [overflow-wrap:anywhere]">
          {drafts.map((draft) => (
            <li key={JSON.stringify([draft.profile, draft.path])}>{draft.path}</li>
          ))}
          {paneGroups.map((group) => {
            const { entries, label, open: openGroup } = group;
            const status = entries.some((entry) => entry.save?.saving)
              ? "Saving…"
              : entries.some((entry) => entry.save?.failed)
                ? "Save failed — draft kept"
                : entries.some((entry) => !entry.save)
                  ? "Apply from this pane"
                  : entries.some((entry) => entry.save?.locked)
                    ? `Waiting for ${gameLabel} or settings to unlock`
                    : "Unsaved changes";
            return (
              <li key={group.key} className="mt-3 flex flex-wrap items-center gap-2">
                <span>
                  {label}: {status}
                </span>
                {openGroup ? (
                  <button
                    type="button"
                    className={`btn ${entries.some((entry) => !entry.save) ? "btn-primary" : "btn-ghost"}`}
                    disabled={working}
                    onClick={() => {
                      cancel();
                      openGroup();
                    }}
                  >
                    Open {label}
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
        {error ? (
          <p role="alert" className="t-body mt-3">
            {error}
          </p>
        ) : null}
        {operationBusy && !working ? (
          <p className="t-body mt-3">Wait for the current operation to finish before continuing.</p>
        ) : null}
        {running && hasDrafts ? (
          <p className="t-body mt-3">
            {maintenance ?? `Close ${gameLabel} to save. Your drafts are kept.`}
          </p>
        ) : null}
        <div className="mt-5 flex flex-wrap justify-end gap-3">
          {!hasExplicitDrafts ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={working || (running && hasDrafts) || operationBusy}
              onClick={() => void finish(true)}
            >
              {working ? "Continuing…" : hasDrafts ? "Save and continue" : "Continue"}
            </button>
          ) : null}
          {hasDrafts ? (
            <button
              type="button"
              className="btn btn-ghost"
              disabled={working || operationBusy}
              onClick={() => void finish(false)}
            >
              Discard and continue
            </button>
          ) : null}
          <button
            ref={cancelButton}
            type="button"
            className="btn btn-ghost"
            disabled={working}
            onClick={cancel}
          >
            Cancel
          </button>
        </div>
      </Modal>
    ),
  };
}
