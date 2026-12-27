import type { ReactNode } from "react";
import type { PanelHost } from "./panel/host";
import { nextStepId, UndoContext, useSceneUndo } from "./useSceneUndo";

/** The app's Undo around what a test draws. */
export class TestUndo {
  #undo: ReturnType<typeof useSceneUndo> | null = null;
  /** Why steps went without being taken back. */
  readonly gone: string[] = [];

  readonly Provider = ({
    profileId = "main",
    children,
  }: {
    profileId?: string | null;
    children: ReactNode;
  }) => {
    this.#undo = useSceneUndo(profileId, (label, reason) => this.gone.push(`${label}: ${reason}`));
    return <UndoContext.Provider value={this.#undo}>{children}</UndoContext.Provider>;
  };

  /** What the button offers. */
  get label() {
    return this.#undo?.label ?? null;
  }
  press = async () => this.#undo?.undo();
  add: PanelHost["undo"] = (step) => this.#undo?.add({ ...step, id: nextStepId() });
}
