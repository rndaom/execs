import { Check, Clock, WarningCircle, X } from "@phosphor-icons/react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  deferredMessageForGame,
  failureMessage,
  TOAST_SAVING_DELAY_MS,
  type ToastEvent,
  toastDismissible,
  toastInitial,
  toastLingerMs,
  toastStep,
} from "../../lib/toast-ui";
import { useActiveGame } from "../GameContext";
import { Loading } from "./Spinner";

export type ToastApi = {
  /**
   * A write started: arms the delayed "Saving…" pill. `label` replaces that
   * word while this source runs, for work that is not a plain save.
   */
  startSave: (source?: string, label?: string) => void;
  /** A write landed. `message` names what happened when it was not a save. */
  finishSave: (message?: string, source?: string) => void;
  /** A write failed; `prefix` carries the verb ("Could not apply"). */
  failSave: (reason: unknown, prefix?: string, source?: string, active?: boolean) => void;
  /** A picker was cancelled; balance only this operation's in-flight count. */
  cancelSave: (source?: string) => void;
  /** TF2 is running and a dirty draft is waiting for it to close. */
  deferDraft: (source?: string) => void;
  /** This draft no longer owes any work. Other deferred drafts stay visible. */
  resolveDraft: (source: string) => void;
  /** Explicitly discarding a failed draft resolves its feedback only. */
  clearSource: (source: string) => void;
  /** A quiet autosave landed: no message, only the execs dot acknowledges it. */
  noteQuietSave: () => void;
  dismiss: () => void;
};

/**
 * Panes rendered outside the provider (the static-markup tests, a preview of
 * one pane on its own) must not crash on a missing context, and they have no
 * toast to show either — so the fallback is a no-op, not a throw.
 */
const NO_TOAST: ToastApi = {
  startSave: () => undefined,
  finishSave: () => undefined,
  failSave: () => undefined,
  cancelSave: () => undefined,
  deferDraft: () => undefined,
  resolveDraft: () => undefined,
  clearSource: () => undefined,
  noteQuietSave: () => undefined,
  dismiss: () => undefined,
};

const ToastContext = createContext<ToastApi>(NO_TOAST);

export function useToast(): ToastApi {
  return useContext(ToastContext);
}

type SlotRegistry = {
  status: (element: HTMLElement | null) => void;
  alert: (element: HTMLElement | null) => void;
};

/** What saving is doing right now, for the header's execs dot. */
export type SaveActivity = { kind: "saving" | "saved" | null; saved: number };

const SaveActivityContext = createContext<SaveActivity>({ kind: null, saved: 0 });

/** The execs dot breathes while a change saves and pops once when it lands. */
export function useSaveActivity(): SaveActivity {
  return useContext(SaveActivityContext);
}

const SlotContext = createContext<SlotRegistry>({
  status: () => undefined,
  alert: () => undefined,
});

/**
 * Where quiet save progress appears: a spot in the app header, visible however
 * far the pane is scrolled. Without it the provider falls back to its own
 * fixed position.
 */
export function SaveStatusSlot({ className = "" }: { className?: string }) {
  const { status } = useContext(SlotContext);
  return (
    <span
      ref={status}
      role="status"
      aria-live="polite"
      className={`save-status-slot ${className}`}
    />
  );
}

/** Where a failed save stays until it succeeds or is dismissed: under the header. */
export function SaveAlertSlot() {
  const { alert } = useContext(SlotContext);
  return <div ref={alert} aria-live="assertive" className="save-alert-slot" />;
}

/**
 * The app's one save-feedback surface: a single toast at the bottom of the
 * content area. Saving is automatic everywhere it can be, so this is where the
 * user finds out it happened — the rules live in `lib/toast-ui`, the timers
 * live here.
 */
export function ToastProvider({ children }: { children?: ReactNode }) {
  const activeGame = useActiveGame();
  const activeGameRef = useRef(activeGame);
  activeGameRef.current = activeGame;
  const [feedback, setFeedback] = useState(toastInitial);
  const [statusSlot, setStatusSlot] = useState<HTMLElement | null>(null);
  const [alertSlot, setAlertSlot] = useState<HTMLElement | null>(null);
  const slots = useMemo<SlotRegistry>(() => ({ status: setStatusSlot, alert: setAlertSlot }), []);
  const [savedCount, setSavedCount] = useState(0);
  const toast = feedback.toast;
  const [inFlight, setInFlight] = useState<Record<string, number>>({});
  /** The same without waiting for the next render. */
  const running = useRef(inFlight);
  const [labels, setLabels] = useState<Record<string, string>>({});

  const send = useCallback((event: ToastEvent) => {
    setFeedback((current) => toastStep(current, event));
  }, []);

  const changeInFlight = useCallback((source: string | undefined, delta: number) => {
    const key = source ?? "default";
    const { current } = running;
    const next = { ...current, [key]: Math.max(0, (current[key] ?? 0) + delta) };
    if (next[key] === 0) delete next[key];
    running.current = next;
    setInFlight(next);
  }, []);

  const setLabel = useCallback((source: string | undefined, label: string | undefined) => {
    setLabels((current) => {
      const key = source ?? "default";
      if (current[key] === label) return current;
      const next = { ...current };
      if (label) next[key] = label;
      else delete next[key];
      return next;
    });
  }, []);

  // Stable: `useAutosave` keys its own effects off this object, so a new
  // identity every render would look like a fresh edit.
  const api = useMemo<ToastApi>(
    () => ({
      startSave: (source, label) => {
        setLabel(source, label);
        changeInFlight(source, 1);
      },
      finishSave: (message, source) => {
        changeInFlight(source, -1);
        send({ type: "done", message, source });
      },
      failSave: (reason, prefix, source, active = true) => {
        if (active) changeInFlight(source, -1);
        send({ type: "fail", message: failureMessage(reason, prefix), source });
      },
      cancelSave: (source) => changeInFlight(source, -1),
      deferDraft: (source) =>
        send({ type: "defer", source, message: deferredMessageForGame(activeGameRef.current) }),
      resolveDraft: (source) => send({ type: "resolve-draft", source }),
      clearSource: (source) => send({ type: "clear-source", source }),
      noteQuietSave: () => setSavedCount((count) => count + 1),
      dismiss: () => send({ type: "hide" }),
    }),
    [send, changeInFlight, setLabel],
  );

  // Quick saves — the common case — never flash a pill.
  const activeSaves = Object.values(inFlight).reduce((total, count) => total + count, 0);
  // A named operation still running outranks a plain save; the most recent wins.
  const activeLabel = Object.entries(labels)
    .filter(([source]) => (inFlight[source] ?? 0) > 0)
    .at(-1)?.[1];
  useEffect(() => {
    if (activeSaves === 0) {
      send({ type: "cancel" });
      return;
    }
    const timer = window.setTimeout(() => {
      // A save that ended just now has told its result, which would be replaced.
      if (Object.keys(running.current).length > 0) send({ type: "slow", message: activeLabel });
    }, TOAST_SAVING_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [activeSaves, activeLabel, send]);

  // Every completion is a fresh toast object, so each one counts once.
  useEffect(() => {
    if (toast?.kind === "saved") setSavedCount((count) => count + 1);
  }, [toast]);
  const activity = useMemo<SaveActivity>(
    () => ({
      kind: toast?.kind === "saving" || toast?.kind === "saved" ? toast.kind : null,
      saved: savedCount,
    }),
    [toast, savedCount],
  );

  // Reading a failure (pointer over it, or keyboard focus inside it) holds it;
  // leaving starts its full reading time again.
  const [held, setHeld] = useState(false);
  const linger = toastLingerMs(toast);
  useEffect(() => {
    if (linger === null || toast === null || held) {
      return;
    }
    // Every completion creates a fresh toast, even with identical copy. The
    // captured identity also makes an obsolete timer unable to hide a retry.
    const timer = window.setTimeout(() => send({ type: "hide", expected: toast }), linger);
    return () => window.clearTimeout(timer);
  }, [linger, toast, send, held]);
  // A new failure starts unheld, even if the pointer rested on the last one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each toast identity resets the hold.
  useEffect(() => setHeld(false), [toast]);

  const dismissible = toastDismissible(toast);
  useEffect(() => {
    if (!dismissible) {
      return;
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented && toast) {
        send({ type: "hide", expected: toast });
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dismissible, send, toast]);

  const message = toast ? (
    dismissible ? (
      <section
        aria-label="Error"
        className={
          alertSlot ? "save-alert enter-fade" : "save-alert save-alert-floating enter-fade"
        }
        onMouseEnter={() => setHeld(true)}
        onMouseLeave={() => setHeld(false)}
        onFocus={() => setHeld(true)}
        onBlur={() => setHeld(false)}
      >
        <WarningCircle size={16} aria-hidden="true" className="shrink-0 text-error" />
        <span
          data-testid="toast"
          data-kind={toast.kind}
          data-source={toast.source}
          className="min-w-0 flex-1"
        >
          {toast.message}
        </span>
        <button
          type="button"
          data-testid="toast-dismiss"
          aria-label={`Dismiss: ${toast.message}`}
          title="Dismiss"
          onClick={() => send({ type: "hide", expected: toast })}
          className="save-alert-dismiss"
        >
          <X size={16} weight="bold" aria-hidden="true" />
        </button>
      </section>
    ) : (
      <span
        data-testid="toast"
        data-kind={toast.kind}
        data-source={toast.source}
        className={
          statusSlot ? "save-status enter-fade" : "save-status save-status-floating enter-fade"
        }
      >
        {toast.kind === "saving" ? (
          <Loading size={12}>{toast.message}</Loading>
        ) : (
          <>
            {toast.kind === "deferred" ? (
              <Clock size={13} aria-hidden="true" className="shrink-0 text-warn" />
            ) : (
              <Check size={13} weight="bold" aria-hidden="true" className="shrink-0 text-ok" />
            )}
            <span className="truncate">{toast.message}</span>
          </>
        )}
      </span>
    )
  ) : null;
  const slot = toast ? (dismissible ? alertSlot : statusSlot) : null;

  return (
    <ToastContext.Provider value={api}>
      <SaveActivityContext.Provider value={activity}>
        <SlotContext.Provider value={slots}>{children}</SlotContext.Provider>
      </SaveActivityContext.Provider>
      {slot && message ? createPortal(message, slot) : null}
      {/* Without a header (onboarding, single-pane tests) the message keeps
          its own quiet spot over the content column. */}
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 bottom-12 z-50 flex justify-center px-4"
      >
        {slot ? null : message}
      </div>
    </ToastContext.Provider>
  );
}
