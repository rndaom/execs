import { type ReactNode, type RefObject, useContext, useId, useLayoutEffect, useRef } from "react";
import { AutosaveActivity } from "../../hooks/useAutosave";

const FOCUSABLE =
  'summary, a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

type ModalEntry = {
  node: HTMLDivElement;
  scrim: HTMLDivElement | null;
  order: number;
  restoreTo: HTMLElement | null;
};

/**
 * Where a dialog sits when its caller does not place it: centred over the
 * scrim. Without this a dialog renders in page flow, below the scrim, where
 * clicks land on the scrim and dismiss it.
 */
const CENTERED =
  "fixed top-1/2 left-1/2 max-h-[calc(100dvh-2rem)] w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto sm:p-6";

const stacks = new WeakMap<Document, ModalEntry[]>();
let nextOrder = 0;

/**
 * A pane's scroll area is its own stacking layer beneath the app header, so a
 * dialog opened inside it would leave the header undimmed and lose the top of
 * a tall sheet under it. While any dialog is open the body is marked and the
 * pane layer rises above the header (see `index.css`).
 */
function markOpenDialogs(doc: Document, stack: ModalEntry[]) {
  if (!doc.body) return;
  if (stack.length > 0) doc.body.dataset.modalOpen = "true";
  else delete doc.body.dataset.modalOpen;
}

function updateStack(stack: ModalEntry[]) {
  const doc = stack[0]?.node.ownerDocument;
  if (doc) markOpenDialogs(doc, stack);
  stack.forEach((entry, index) => {
    const top = index === stack.length - 1;
    // Scrims follow the stack, regardless of JSX order.
    entry.node.style.zIndex = String(51 + index * 2);
    entry.node.toggleAttribute("inert", !top);
    entry.node.setAttribute("aria-modal", String(top));
    if (entry.scrim) {
      entry.scrim.style.zIndex = String(50 + index * 2);
      entry.scrim.toggleAttribute("inert", !top);
    }
  });
}

/** Whether a dialog has the keyboard, so nothing behind it may take it. */
export function dialogOpen(): boolean {
  return document.querySelector('[aria-modal="true"]') !== null;
}

function focusFirst(node: HTMLElement, preferred?: HTMLElement | null) {
  if (
    preferred &&
    node.contains(preferred) &&
    preferred.matches(FOCUSABLE) &&
    !preferred.matches(":disabled") &&
    !preferred.closest("[hidden], [inert]")
  ) {
    preferred.focus();
    return;
  }
  const first = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE)).find(
    (element) => !element.closest("[hidden], [inert]"),
  );
  (first ?? node).focus();
}

/**
 * A real modal: focus trap, focus restore on close, Escape to dismiss, and
 * Enter on the default action. Every prompt and lightbox renders through it.
 */
export function Modal({
  open,
  title,
  description,
  hideTitle = false,
  role = "dialog",
  scrim = true,
  stayOnTop = false,
  testId,
  className = "",
  children,
  onClose,
  onDefaultAction,
  initialFocusRef,
}: {
  open: boolean;
  title: ReactNode;
  description?: ReactNode;
  /** Keep the title and description for assistive technology only, when the
   * body draws its own heading. */
  hideTitle?: boolean;
  role?: "dialog" | "alertdialog";
  /** Dim the page behind the sheet. Off for corner prompts. */
  scrim?: boolean;
  /** A pending exit decision takes precedence over dialogs opened by a download. */
  stayOnTop?: boolean;
  testId?: string;
  className?: string;
  children?: ReactNode;
  onClose: () => void;
  /** Fired on Enter when focus is not already on a button or a text field. */
  onDefaultAction?: () => void;
  /** A safe initial action can be focused without changing the visual order. */
  initialFocusRef?: RefObject<HTMLElement | null>;
}) {
  const active = useContext(AutosaveActivity);
  const ref = useRef<HTMLDivElement | null>(null);
  const scrimRef = useRef<HTMLDivElement | null>(null);
  const order = useRef<number | null>(null);
  const callbacks = useRef({ onClose, onDefaultAction });
  callbacks.current = { onClose, onDefaultAction };
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = description ? `${baseId}-description` : undefined;

  useLayoutEffect(() => {
    if (!open) {
      order.current = null;
      return;
    }
    // A loading/hidden pane can resume beneath an exit guard. Its still-open
    // modal keeps its original position instead of jumping back to the top.
    if (order.current === null) order.current = nextOrder++;
    if (!active) return;
    const node = ref.current;
    if (!node) return;
    const doc = node.ownerDocument;
    const stack = stacks.get(doc) ?? [];
    stacks.set(doc, stack);
    const entry: ModalEntry = {
      node,
      scrim: scrim ? scrimRef.current : null,
      order: stayOnTop ? Number.MAX_SAFE_INTEGER : order.current,
      restoreTo: doc.activeElement instanceof HTMLElement ? doc.activeElement : null,
    };
    stack.push(entry);
    stack.sort((a, b) => a.order - b.order);
    updateStack(stack);
    if (stack.at(-1) === entry) focusFirst(node, initialFocusRef?.current);

    function onKeyDown(event: KeyboardEvent) {
      if (stack.at(-1) !== entry) return;
      const container = entry.node;
      // Closing the top dialog must not deliver the same key to the next one.
      // Keys the dialog leaves alone still reach the controls inside it.
      function consume() {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      if (event.key === "Escape") {
        consume();
        callbacks.current.onClose();
        return;
      }
      if (event.key === "Enter") {
        const active = doc.activeElement;
        const interactive =
          active instanceof HTMLButtonElement ||
          active instanceof HTMLTextAreaElement ||
          active instanceof HTMLAnchorElement ||
          (active instanceof HTMLInputElement && active.type !== "checkbox");
        if (!interactive && callbacks.current.onDefaultAction) {
          consume();
          callbacks.current.onDefaultAction();
        }
        return;
      }
      if (event.key !== "Tab") {
        return;
      }
      const focusable = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (element) => element.offsetParent !== null || element === doc.activeElement,
      );
      if (focusable.length === 0) {
        consume();
        container.focus();
        return;
      }
      const start = focusable[0];
      const end = focusable[focusable.length - 1];
      if (!container.contains(doc.activeElement) || doc.activeElement === container) {
        consume();
        (event.shiftKey ? end : start).focus();
      } else if (!event.shiftKey && doc.activeElement === end) {
        consume();
        start.focus();
      } else if (event.shiftKey && doc.activeElement === start) {
        consume();
        end.focus();
      }
    }

    doc.addEventListener("keydown", onKeyDown, true);
    return () => {
      doc.removeEventListener("keydown", onKeyDown, true);
      const wasTop = stack.at(-1) === entry;
      stack.splice(stack.indexOf(entry), 1);
      markOpenDialogs(doc, stack);
      // If a lower dialog disappears, preserve its opener for eventual restore
      // without stealing focus from the dialog the user is answering now.
      for (const remaining of stack) {
        if (remaining.restoreTo && node.contains(remaining.restoreTo)) {
          remaining.restoreTo = entry.restoreTo;
        }
      }
      updateStack(stack);
      if (!wasTop) return;
      const top = stack.at(-1);
      const restore = entry.restoreTo;
      if (
        restore?.isConnected &&
        !restore.closest("[inert], [hidden]") &&
        (!top || top.node.contains(restore))
      ) {
        restore.focus();
      } else if (top) {
        focusFirst(top.node);
      }
    };
  }, [open, active, scrim, stayOnTop, initialFocusRef]);

  if (!open || !active) {
    return null;
  }

  return (
    <>
      {/* A scrim only for centred sheets; corner prompts (alertdialog) stay
          over the live page so the user can see what they are answering. */}
      {scrim ? (
        <div
          ref={scrimRef}
          className="scrim"
          aria-hidden="true"
          onClick={() => {
            const node = ref.current;
            if (node && stacks.get(node.ownerDocument)?.at(-1)?.node === node) {
              callbacks.current.onClose();
            }
          }}
        />
      ) : null}
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: `role` is dynamic (dialog | alertdialog); aria-modal is valid for both. */}
      <div
        ref={ref}
        data-testid={testId}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        className={`overlay overlay-enter p-4 text-left ${/(^|\s)fixed(\s|$)/.test(className) ? "" : CENTERED} ${className}`
          .replace(/\s+/g, " ")
          .trim()}
      >
        <p id={titleId} className={hideTitle ? "sr-only" : "t-section"}>
          {title}
        </p>
        {description ? (
          <p id={descriptionId} className={hideTitle ? "sr-only" : "t-meta mt-1"}>
            {description}
          </p>
        ) : null}
        {children}
      </div>
    </>
  );
}
