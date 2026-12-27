import type { ComponentProps, ReactNode } from "react";
import type { PreviewPixels } from "../../crosshair/crosshairPixels";
import type { CrosshairSetting } from "../../crosshair/useCrosshairSetting";
import type { Api } from "../../lib/api";
import type { ProfileDetail, SceneLook, SceneState, SceneWeapon } from "../../lib/bridge";
import type { CrosshairColor } from "../../lib/crosshair-ui";
import type { GameplaySettings } from "../../lib/gameplay-ui";
import type { SceneClassId, SceneMemory } from "../../lib/scene-ui";
import type { SettingsTab } from "../../lib/settings-ui";
import type { CombatNumbers } from "../CombatText";
import type { ModActions } from "../ModChoices";
import type { Stage } from "../stage";
import type { UndoStep } from "../useSceneUndo";
import type { CrosshairPanel } from "./CrosshairPanel";
import type { GameplayPanel } from "./GameplayPanel";
import type { GraphicsPanel } from "./GraphicsPanel";
import type { HudPanel } from "./HudPanel";
import type { useComfigAddons, useComfigModules } from "./useComfigSettings";
import type { HiddenWeapons } from "./useHiddenWeapons";
import type { HudOptionsDraft } from "./useHudOptions";
import type { WeaponPanel } from "./WeaponPanel";

/** What each panel saves with, made by SettingsHost. A panel's own `pane` prop is the type. */
export type HomePanes = {
  hud: ComponentProps<typeof HudPanel>["pane"];
  crosshair: ComponentProps<typeof CrosshairPanel>["pane"];
  viewmodels: ComponentProps<typeof WeaponPanel>["pane"];
  comfig: ComponentProps<typeof GraphicsPanel>["pane"];
  gameplay: ComponentProps<typeof GameplayPanel>["pane"];
};

/** A scope of the managed cfg that saves itself a moment after each change. */
export type CfgDraft = {
  draft: GameplaySettings;
  /** Holds a change that is not saved yet. */
  unsaved: boolean;
  /** Shows at once, saves by itself and is a step of Undo. */
  patch: (update: Partial<GameplaySettings>) => void;
};

export type WriteText = {
  success?: string;
  failure?: string;
  pending?: string;
  /** Says nothing when it worked, for what the player already sees. */
  quiet?: boolean;
  /** Saves what still waits first, for a change that moves or replaces what that would go to. */
  saveFirst?: boolean;
};

export type HudHost = {
  /**
   * Draws another HUD in Your view; null puts the profile's own back. The last
   * call wins. Resolves once it is drawn or another took its place, and rejects
   * with the reason when it can't be drawn. It ends when the panel closes.
   */
  show: (look: SceneLook | null) => Promise<void>;
  /**
   * The profile's HUD cuts out the see-through weapon that mastercomfig's
   * transparent viewmodels need. Undefined until the HUD is read.
   */
  clear?: boolean;
};

/** The crosshair as Your view draws it. */
export type Aim = {
  pixels: PreviewPixels | null;
  color: CrosshairColor;
  /** `cl_crosshair_scale`. */
  scale: number;
  /** Sized as a crosshair file rather than as one a weapon script draws. */
  file: boolean;
};

export type AimHost = {
  /** Draws it another way until null or the panel closes. */
  show: (aim: Partial<Aim> | null) => void;
};

/** What every panel gets from Home. Nothing here writes on its own. */
export type PanelHost = {
  api: Api;
  detail: ProfileDetail;
  /** The drawn scene once it is ready; panels also work without one. */
  stage: Stage | null;
  /** Classes, weapons, mods and places, once they are read. */
  scene: SceneState | null;
  /** The class whose eyes Your view looks through, and what each class holds. */
  memory: SceneMemory;
  onClass: (cls: SceneClassId) => void;
  /** The weapon in view, which a class without hands for its own may borrow. */
  weapon: SceneWeapon | null;
  /** Puts another weapon in the hands of the class in view. */
  onWeapon: (weapon: SceneWeapon) => void;
  /** Mods for the weapon in view; pictures open beside the panel. */
  mods: ModActions;
  hud: HudHost;
  aim: AimHost;
  /** The one save queue. Resolves to false when it was not saved; null from `action` ends it quietly. */
  // biome-ignore lint/suspicious/noConfusingVoidType: an ordinary action returns nothing.
  write: (action: () => Promise<void | null>, text?: WriteText) => Promise<boolean>;
  /** Adds a change that is made at once to Undo; a setting that saves itself does that on its own. */
  undo: (step: Omit<UndoStep, "id">) => void;
  /** Why nothing can be changed right now, or null. */
  blocked: string | null;
  /** The profile's settings are read, so sliders and switches can be used. */
  ready: boolean;
  crosshair: CrosshairSetting;
  gun: CfgDraft;
  gameplay: CfgDraft;
  hidden: HiddenWeapons;
  addons: ReturnType<typeof useComfigAddons>;
  modules: ReturnType<typeof useComfigModules>;
  hudOptions: HudOptionsDraft;
  /** Plays damage or healing numbers over someone in the scene until null or the panel closes. */
  onNumbers: (kind: CombatNumbers | null) => void;
  /** Opens a page, or the panel that took its place. */
  onNavigate: (tab: SettingsTab) => void;
  /** Closes the panel. */
  onBack: () => void;
  /**
   * Puts something over the scene, beside the panel; null takes it away. With
   * `onClose`, Escape closes it before the panel.
   */
  onAside: (aside: ReactNode | null, onClose?: () => void) => void;
};
