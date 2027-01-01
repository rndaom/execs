import { useRef, useState, useSyncExternalStore } from "react";
import { Modal } from "../components/ui/Modal";
import { invokeErrorMessage } from "../lib/bridge";
import type { DirtyFileDraft, FilesDraftStore } from "../lib/files-drafts";
import { saveFileDrafts } from "../lib/files-exit";
import type { GameId } from "../lib/game";
import {
  createSettingsDraftStore,
  type PendingDownloads,
  type SettingsDraftStore,
} from "../lib/settings-drafts";
import { SETTINGS_TAB_LABELS, type SettingsTab } from "../lib/settings-ui";
import { useNativeCloseGuard } from "./useNativeCloseGuard";

const NOT_SAVED =
  "Could not save. Your changes are kept. Try again, open their page, or discard them.";

/**
 * Every way out of a profile, a game or the window. Settings that still wait
 * are saved first; it asks only about what can't be saved by itself.
 */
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
  /** Settings are being saved without a question; closing the window may still take over. */
  const quiet = useRef(false);
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState<PendingDownloads | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  function request(next: () => void | Promise<void>, native = false, onCancel?: () => void) {
    const downloads = native && settings.pendingDownloads();
    if (downloads && !saving.current) {
      cancelled.current?.();
      action.current = next;
      cancelled.current = onCancel;
      setError(null);
      setClosing(downloads);
      setOpen(true);
      return;
    }
    if (quiet.current && native) {
      cancelled.current?.();
      action.current = next;
      cancelled.current = onCancel;
      return;
    }
    if (action.current || saving.current) {
      onCancel?.();
      return;
    }
    const current = latest.current;
    const pending = settings.getSnapshot();
    if (
      store.dirty().length === 0 &&
      pending.length === 0 &&
      !current.busy &&
      !settings.isWriting()
    ) {
      run(next);
      return;
    }
    action.current = next;
    cancelled.current = onCancel;
    setError(null);
    // Settings save themselves, so there is nothing to ask unless that is not possible.
    // Unsaved files wait for Save / Discard / Cancel, and nothing is saved before that.
    if (!current.busy && !current.running && store.dirty().length === 0 && savable(pending)) {
      // Another operation may take long: its message shows until it is done.
      if (settings.isWriting() && !pending.some(({ save }) => save?.saving)) setOpen(true);
      void saveAndGo();
    } else setOpen(true);
  }
  function run(next: () => void | Promise<void>) {
    void Promise.resolve()
      .then(next)
      .catch((err) => {
        setError(invokeErrorMessage(err));
      });
  }
  /** Everything that waits saves by itself and can be saved now. */
  function savable(pending: typeof settingsDrafts) {
    return pending.length > 0 && pending.every(({ save }) => save && !save.locked);
  }
  async function saveSettings(): Promise<boolean> {
    if (await settings.flush()) return true;
    // Once more for what was changed while it saved.
    const left = settings.getSnapshot();
    return savable(left) && !left.some(({ save }) => save?.failed) && settings.flush();
  }
  async function saveAndGo() {
    saving.current = true;
    quiet.current = true;
    setWorking(true);
    const saved = await saveSettings().catch(() => false);
    saving.current = false;
    quiet.current = false;
    setWorking(false);
    const next = action.current;
    if (saved && next && !latest.current.busy && !settings.isWriting()) {
      action.current = null;
      cancelled.current = undefined;
      setOpen(false);
      run(next);
      return;
    }
    if (!saved) setError(NOT_SAVED);
    setOpen(true);
  }
  function cancel() {
    if (saving.current) return;
    action.current = null;
    setOpen(false);
    setClosing(null);
    cancelled.current?.();
    cancelled.current = undefined;
  }
  async function stopAndClose() {
    const next = action.current;
    if (!closing || !next || saving.current) return;
    saving.current = true;
    setWorking(true);
    setError(null);
    try {
      await closing.stopAll();
    } catch (err) {
      setError(invokeErrorMessage(err));
      return;
    } finally {
      saving.current = false;
      setWorking(false);
    }
    // Run the usual draft and write checks again after the download has settled.
    const onCancel = cancelled.current;
    cancelled.current = undefined;
    action.current = null;
    setOpen(false);
    setClosing(null);
    request(next, true, onCancel);
  }
  async function finish(save: boolean) {
    if (saving.current || latest.current.busy || settings.isWriting()) return;
    saving.current = true;
    setWorking(true);
    setError(null);
    try {
      if (save && settings.getSnapshot().length > 0) {
        if (latest.current.running || !(await saveSettings())) {
          setError(NOT_SAVED);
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
      setError(invokeErrorMessage(err));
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
    modal: closing ? (
      <CloseDuringDownload
        downloads={closing}
        onStop={stopAndClose}
        onCancel={cancel}
        working={working}
        hasDrafts={hasDrafts}
        error={error}
      />
    ) : (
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

function CloseDuringDownload({
  downloads,
  onStop,
  onCancel,
  working,
  hasDrafts,
  error,
}: {
  downloads: PendingDownloads;
  onStop: () => Promise<void>;
  onCancel: () => void;
  working: boolean;
  hasDrafts: boolean;
  error: string | null;
}) {
  const rows = useSyncExternalStore(downloads.subscribe, downloads.snapshot);
  const keep = useRef<HTMLButtonElement>(null);
  const current = rows[0];
  const writing = current?.stage === "installing";
  const choosing = current?.stage === "choosing";
  const stop = choosing ? "Cancel install" : rows.length > 1 ? "Stop downloads" : "Stop download";
  const action = !current
    ? hasDrafts
      ? "Continue"
      : "Close"
    : writing
      ? hasDrafts
        ? "Finish install"
        : "Close after install"
      : hasDrafts
        ? stop
        : `${stop} and close`;
  return (
    <Modal
      stayOnTop
      open
      title={writing ? "Finish this install?" : "Close execs?"}
      description={
        writing ? (
          "The current install will finish before closing."
        ) : current ? (
          <span className="wrap-anywhere">{current.name}</span>
        ) : undefined
      }
      testId="files-exit-guard"
      initialFocusRef={keep}
      onClose={onCancel}
    >
      {rows.length > 1 ? (
        <p className="t-body mt-3">
          {rows.length - 1} queued {rows.length === 2 ? "download" : "downloads"} will be cancelled.
        </p>
      ) : null}
      {error ? (
        <p className="t-body mt-3" role="alert">
          {error}
        </p>
      ) : null}
      <div className="mt-5 flex justify-end gap-3">
        <button
          ref={keep}
          type="button"
          className="btn btn-ghost"
          disabled={working}
          onClick={onCancel}
        >
          {current && !writing && !choosing ? "Keep downloading" : "Keep open"}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={working}
          onClick={() => void onStop()}
        >
          {working ? (writing ? "Finishing…" : "Stopping…") : action}
        </button>
      </div>
    </Modal>
  );
}
