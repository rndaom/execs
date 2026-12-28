import type { ReactNode } from "react";
import type { Api } from "../../lib/api";
import type {
  DeadlockCrosshairConfig,
  DeadlockGameplayConfig,
  DeadlockHpBarConfig,
  DeadlockPerfConfig,
  DeadlockProfileDetail,
  DeadlockSceneLook,
  DeadlockSceneState,
} from "../../lib/bridge";
import type { DeadlockTab } from "../../lib/deadlock-ui";
import type { WriteText } from "../../scene/panel/host";
import type { UndoStep } from "../../scene/useSceneUndo";
import type { SceneMoment } from "../moments";
import type { Stage } from "../stage";
import type { useDeadlockMods } from "../useDeadlockMods";

/** Settings that show at once, save themselves a moment later and are steps of Undo. */
export type ConfigDraft<T> = {
  draft: T;
  unsaved: boolean;
  /** `name` is what Undo calls the change, where it can't be told from the values. */
  patch: (update: Partial<T>, name?: string) => void;
  /** Several values at once, such as a preset, as one change. */
  replace: (next: T, name: string) => void;
  /** Saves what is shown although nothing changed, to build a pack again. */
  again: () => Promise<boolean>;
};

/** What every page and panel gets. Nothing here writes on its own. */
export type DeadlockPageHost = {
  api: Api;
  detail: DeadlockProfileDetail;
  /** Heroes, mods and places, once they are read. */
  scene: DeadlockSceneState | null;
  /** A small picture of a hero, once it is read. */
  portraitOf: (hero: string) => string | undefined;
  /**
   * The one save queue. Resolves to false when it was not saved. After it
   * resolves to true, `detail` is what the profile holds now.
   */
  // biome-ignore lint/suspicious/noConfusingVoidType: an ordinary action returns nothing.
  write: (action: () => Promise<void | null>, text?: WriteText) => Promise<boolean>;
  undo: (step: Omit<UndoStep, "id">) => void;
  /** Why nothing can be changed right now, or null. The page's own saves are no reason. */
  blocked: string | null;
  hpBars: ConfigDraft<DeadlockHpBarConfig>;
  crosshair: ConfigDraft<DeadlockCrosshairConfig>;
  gameplay: ConfigDraft<DeadlockGameplayConfig>;
  performance: ConfigDraft<DeadlockPerfConfig>;
  mods: ReturnType<typeof useDeadlockMods>;
  onNavigate: (tab: DeadlockTab) => void;
};

/** What every panel gets from Home on top of that. */
export type DeadlockPanelHost = DeadlockPageHost & {
  /** The drawn scene once it is ready; panels also work without one. */
  stage: Stage | null;
  hero: string;
  onHero: (hero: string) => void;
  /** Draws the hero another way until null or the panel closes. */
  onTry: (look: DeadlockSceneLook | null) => void;
  /** Plays something once in Your view, such as a hit. */
  onPlay: (moment: SceneMoment) => void;
  onBack: () => void;
  /**
   * Puts something over the scene, beside the panel; null takes it away.
   * onAside must stay the same function between renders.
   */
  onAside: (aside: ReactNode | null, onClose?: () => void) => void;
};
