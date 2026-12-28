import { ArrowUUpLeft } from "@phosphor-icons/react";
import { useContext, useEffect } from "react";
import { createPortal } from "react-dom";
import { useActiveGame } from "../components/GameContext";
import { useAppStatus } from "../hooks/useAppStatus";
import { UndoContext } from "./useSceneUndo";

/** Where Ctrl+Z belongs to the text that is typed. */
const TEXT = [
  'input:not([type="range"]):not([type="color"]):not([type="checkbox"]):not([type="radio"])',
  "textarea",
  '[contenteditable="true"]',
].join();

/** Takes back the newest change, from the header or with Ctrl+Z. */
export function UndoButton() {
  const { running } = useAppStatus();
  const game = useActiveGame() === "deadlock" ? "Deadlock" : "TF2";
  const { label, undo } = useContext(UndoContext);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "z" || !(event.ctrlKey || event.metaKey) || event.shiftKey)
        return;
      if (event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.(TEXT)) return;
      event.preventDefault();
      if (!running && !event.repeat) void undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [running, undo]);
  const header = document.querySelector("[data-header-action]");
  if (!header || !label) return null;
  return createPortal(
    <button
      type="button"
      data-testid="scene-undo"
      className="btn btn-quiet scene-undo"
      title={running ? `Close ${game} to change this.` : "Ctrl+Z"}
      disabled={running}
      onClick={() => void undo()}
    >
      <ArrowUUpLeft size={16} aria-hidden="true" />
      <span>Undo {label}</span>
    </button>,
    header,
  );
}
