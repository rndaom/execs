import { useEffect, useRef } from "react";
import { dialogOpen } from "../components/ui/Modal";

const TYPING =
  'textarea, select, [contenteditable]:not([contenteditable="false"]), input:not([type="checkbox"], [type="radio"], [type="range"], [type="button"])';

/**
 * Escape leaves the page that is open. A dialog, a menu, a text field or a key
 * being recorded takes the key first; those that act on it prevent its default.
 */
export function useLeaveOnEscape(open: boolean, leave: () => void) {
  const latest = useRef(leave);
  latest.current = leave;
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || dialogOpen()) return;
      if (event.target instanceof Element && event.target.closest(TYPING)) return;
      event.preventDefault();
      latest.current();
    };
    // Menus and pop-ups listen on the document, so they come first.
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
}
