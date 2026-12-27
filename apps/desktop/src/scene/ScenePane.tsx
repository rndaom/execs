import {
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Modal } from "../components/ui/Modal";
import { Spinner } from "../components/ui/Spinner";
import { CrosshairThumb } from "../crosshair/CrosshairThumb";
import { crosshairPixelsFor, crosshairThumbSize } from "../crosshair/crosshairPixels";
import { useCrosshairSetting } from "../crosshair/useCrosshairSetting";
import { useAppStatus } from "../hooks/useAppStatus";
import { useOpenLink } from "../hooks/useOpenLink";
import type { Api } from "../lib/api";
import type {
  ComfigPreset,
  GameBananaMod,
  HudUiState,
  ModRecord,
  ProfileDetail,
  SceneLook,
  SceneMod,
  SceneState,
  SceneWeapon,
  StockCrosshairSprite,
} from "../lib/bridge";
import { cfgLines } from "../lib/cfg-lines";
import { assignmentFor, TF2_DEFAULT_CHOICE } from "../lib/crosshair-ui";
import { clampInt, FOV_MAX, FOV_MIN, type ManagedCfgScope, seedGameplay } from "../lib/gameplay-ui";
import { type ModInstallResult, modRemovalNote } from "../lib/mods-ui";
import {
  heldWeapon,
  isSceneClass,
  readSceneMemory,
  SCENE_CLASSES,
  type SceneClassId,
  type SceneMemory,
  type SceneModChange,
  type SceneSubject,
  sceneClassName,
  sceneFigureKey,
  sceneHudCounts,
  sceneLevel,
  sceneModChanges,
  sceneOffered,
  scenePlaceId,
  scenePlaces,
  sceneSlots,
  sceneTried,
  viewWeapon,
  weaponCrosshair,
  writeSceneMemory,
} from "../lib/scene-ui";
import { browserStorage, type HomePanel, homePanelTab, type SettingsTab } from "../lib/settings-ui";
import { useHomeRow } from "../SettingsLayout";
import { ClassPanel } from "./ClassPanel";
import { type CombatNumbers, CombatText } from "./CombatText";
import { HudLayer } from "./HudLayer";
import { type Hud, readHud } from "./hud";
import type { ModActions } from "./ModChoices";
import { ModPictures } from "./ModPictures";
import { modSteps, type SetMods } from "./modSteps";
import { CrosshairPanel } from "./panel/CrosshairPanel";
import { GameplayPanel, gameplayChange } from "./panel/GameplayPanel";
import { GraphicsPanel } from "./panel/GraphicsPanel";
import { HudPanel } from "./panel/HudPanel";
import type { Aim, HomePanes, PanelHost } from "./panel/host";
import { PanelNotice } from "./panel/Panel";
import { useComfigAddons, useComfigModules } from "./panel/useComfigSettings";
import { useHiddenWeapons } from "./panel/useHiddenWeapons";
import { useHudOptions } from "./panel/useHudOptions";
import { WeaponPanel } from "./panel/WeaponPanel";
import "./scene.css";
import { type Hit, type Page, type SceneSource, Stage, type View, type Worn } from "./stage";
import { useCfgDraft } from "./useCfgDraft";
import { useSceneInstall } from "./useSceneInstall";
import { useSceneSaves, withLater } from "./useSceneSaves";
import { useSceneState } from "./useSceneState";
import { nextStepId, UndoContext } from "./useSceneUndo";
import { useLong, useWaits } from "./useWaits";

const PROFILE: SceneLook = { kind: "profile" };
const NO_MODS: ModRecord[] = [];
const TRY_DELAY = 120;
/** Going from one row of the list to the next takes less than this. */
const SETTLE_DELAY = 700;
/** A picture that is ready sooner needs no loading mark. */
const WAIT_DELAY = 300;
const CLOSE_TF2 = "Close TF2 to change this.";

export type ScenePaneProps = {
  api: Api;
  /** Home is the page on screen. */
  active: boolean;
  detail: ProfileDetail;
  refreshKey: string | number;
  effective: Record<string, string>;
  managedText: string;
  /** The profile's startup settings are known, so they can be changed. */
  cfgReady: boolean;
  comfigPreset: ComfigPreset;
  hud: HudUiState;
  /** Where the player is; only your own view has panels. */
  view: View;
  onView: (view: View) => void;
  /** The list beside your own view; null while none is open. */
  panel: HomePanel | null;
  /** What the panels show and save with. */
  panes: HomePanes;
  /** The save queue, as one panel's changes are named in it. */
  writeFor: (tab: SettingsTab) => PanelHost["write"];
  stockSprites: Record<string, StockCrosshairSprite> | null;
  packPreviews: Record<string, StockCrosshairSprite> | null;
  /** TF2's own screen height; it sizes the crosshair in those pixels. */
  gameHeight: number;
  /** Writes the text of the managed cfg, inside a write. */
  writeCfg: (text: string, scope: ManagedCfgScope, unset: string[]) => Promise<void>;
  onSetMods: SetMods;
  onRemoveMod: (id: string) => Promise<boolean>;
  onInstall: (
    id: number,
    fileId: number,
    more: {
      /** Which mods the new ones replace; they are turned off in the same save. */
      replaces: (packs: ModRecord[]) => Promise<SceneModChange[]>;
      onInstalled: (packs: ModRecord[], turnedOff: SceneModChange[]) => void;
    },
  ) => Promise<ModInstallResult>;
  onNavigate: (tab: SettingsTab) => void;
  /** What stops a change from reaching the game, shown at the top of the open panel. */
  notice?: ReactNode;
};

/** A class's name over its head; it follows the figure as it moves. */
function ClassName({ stage, cls }: { stage: Stage; cls: SceneClassId }) {
  const label = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const follow = () => {
      const head = stage.head(cls);
      if (head && label.current)
        label.current.style.transform = `translate(${Math.round(head.x)}px, ${Math.round(head.y)}px) translate(-50%, -100%)`;
    };
    follow();
    stage.onFrame = follow;
    return () => {
      stage.onFrame = null;
    };
  }, [stage, cls]);
  return (
    <div ref={label} className="scene-name" aria-hidden="true">
      {sceneClassName(cls)}
    </div>
  );
}

/** A class in the line-up, or your own hands. */
type Figure = SceneClassId | "hands";

function sceneWith(state: SceneState, changes: readonly SceneModChange[]): SceneState {
  if (changes.length === 0) return state;
  const mods = state.mods.map((mod) => {
    const enabled = changes.find((change) => change.id === mod.id)?.enabled ?? mod.enabled;
    return enabled === mod.enabled ? mod : { ...mod, enabled };
  });
  return { ...state, mods };
}
/** What the close-up is about while a list is open. */
function pageOf(cls: SceneClassId, slot: string): Page | undefined {
  if (slot === "looks") return undefined;
  return cls === "engineer" && slot === "building" ? "buildings" : "weapon";
}
/** The panel for a thing in your own view. */
function panelOf(hit: Hit | "crosshair"): HomePanel | null {
  if (hit === "crosshair") return "crosshair";
  if (hit === "gun") return "weapon";
  return hit === "place" ? "graphics" : null;
}
function message(error: unknown): string {
  return error instanceof Error ? error.message : "This could not be drawn.";
}

export default function ScenePane(props: ScenePaneProps) {
  const {
    api,
    active,
    detail,
    refreshKey,
    effective,
    managedText,
    cfgReady,
    comfigPreset,
    hud: hudState,
    view,
    onView,
    panel,
    panes,
    writeFor,
    stockSprites,
    packPreviews,
    gameHeight,
    onNavigate,
    notice = null,
  } = props;
  const { running } = useAppStatus();
  const places = useHomeRow();
  const openLink = useOpenLink(api.openExternal);
  const profileId = detail.id;
  const records = detail.mods ?? NO_MODS;
  const blocked = running ? CLOSE_TF2 : null;

  const modsKey = records
    .map((mod) => `${mod.id}:${mod.installedAt}:${mod.inactivePack ? 0 : 1}`)
    .join("|");
  const scene = useSceneState(api, active, `${profileId}|${refreshKey}|${modsKey}`);
  const state = scene.state?.available ? scene.state : null;
  const undo = useContext(UndoContext);

  const [memory, setMemory] = useState<SceneMemory>(() => readSceneMemory(browserStorage()));
  useEffect(() => writeSceneMemory(browserStorage(), memory), [memory]);
  const teamPlaces = scenePlaces(state, "team");
  const eyePlaces = scenePlaces(state, "view");
  const teamPlace = scenePlaceId(teamPlaces, memory.team);
  const eyePlace = scenePlaceId(eyePlaces, memory.eye);
  const heldItem = (cls: SceneClassId) => heldWeapon(state, cls, memory)?.item ?? null;

  const [slot, setSlot] = useState("looks");
  const [hover, setHover] = useState<Hit | "crosshair">(null);
  const [shown, setShown] = useState<GameBananaMod | null>(null);
  const [removing, setRemoving] = useState<SceneMod | null>(null);
  const removingSource = records.find((record) => record.id === removing?.id)?.source;
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [stage, setStage] = useState<Stage | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });

  const frame = useRef<HTMLDivElement | null>(null);
  /** The stage that has its first picture or is drawing it. */
  const loading = useRef<Stage | null>(null);
  const tag = useRef<HTMLDivElement | null>(null);

  /* ---- the stage ---- */

  // biome-ignore lint/correctness/useExhaustiveDependencies: a retry after a failed start makes a new stage.
  useEffect(() => {
    const box = frame.current;
    if (!box) return;
    // A canvas keeps its first graphics context, so each stage gets its own.
    const element = document.createElement("canvas");
    element.className = "scene-canvas";
    element.setAttribute("aria-hidden", "true");
    const source: SceneSource = {
      character: (cls, item, look) => api.sceneCharacter(cls, item, look),
      hands: (cls, item, look) => api.sceneHands(cls, item, look),
      prop: (model, look) => api.sceneProp(model, look),
      place: (id) => api.scenePlace(id),
    };
    let next: Stage;
    try {
      next = new Stage(element, source);
    } catch {
      setProblem("This computer can't draw the scene.");
      return;
    }
    box.prepend(element);
    next.onLost = (lost) => {
      setProblem(lost ? "The graphics card stopped. Starting again…" : null);
      if (lost) return;
      // It is back with everything drawn, also what could not be drawn before.
      loading.current = next;
      setReady(true);
    };
    setStage(next);
    return () => {
      setStage(null);
      setReady(false);
      next.dispose();
      element.remove();
    };
  }, [api, attempt]);

  // A look the pointer rests on; it ends as soon as the profile's own mods change.
  const [trying, setTrying] = useState<{ state: SceneState; figure: Figure; worn: Worn } | null>(
    null,
  );
  const tryTimer = useRef(0);
  const stopTrying = useCallback(() => {
    clearTimeout(tryTimer.current);
    setTrying(null);
  }, []);
  useEffect(() => () => clearTimeout(tryTimer.current), []);
  // Passing over a list on the way elsewhere should not change anybody.
  const tryOn = (figure: Figure, worn: Worn | null) => {
    clearTimeout(tryTimer.current);
    tryTimer.current = window.setTimeout(
      () => setTrying(worn && state ? { state, figure, worn } : null),
      TRY_DELAY,
    );
  };
  const tried = trying?.state === state ? trying : null;
  const { ahead, showWhile } = useSceneSaves(profileId, { ...scene, state });
  const soon = useMemo(() => state && sceneWith(state, ahead), [state, ahead]);
  const { waits, track } = useWaits();

  // What each figure was last drawn from; a new `rev` makes the stage read again.
  const drawn = useRef(new Map<string, { key: string; rev: number; sent: string }>());
  // A pack of viewmodels changes your own hands and nobody in the line-up.
  const viewmodel = JSON.stringify(detail.viewmodel ?? null);
  const wornFor = useCallback(
    (
      figure: Figure,
      cls: SceneClassId,
      item: number | null,
      instead?: Worn,
    ): { worn: Worn; changed: boolean } => {
      const mods = sceneFigureKey(state, records, profileId, cls, item);
      const key = figure === "hands" ? `${mods}|${viewmodel}` : mods;
      const before = drawn.current.get(figure);
      const rev = before ? before.rev + (before.key === key ? 0 : 1) : 0;
      const worn = instead ?? { item, look: PROFILE, rev };
      const sent = JSON.stringify(worn);
      drawn.current.set(figure, { key, rev, sent });
      return { worn, changed: before?.sent !== sent };
    },
    [state, records, profileId, viewmodel],
  );

  const loaded = useRef({ team: "", eye: "" });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the first load; later changes go through the effects below.
  useEffect(() => {
    if (!stage || !state || loading.current === stage) return;
    if (!teamPlace || !eyePlace) {
      setProblem("TF2's maps could not be read.");
      return;
    }
    loading.current = stage;
    drawn.current.clear();
    const worn = Object.fromEntries(
      SCENE_CLASSES.map(({ id }) => [id, wornFor(id, id, heldItem(id)).worn]),
    ) as Record<SceneClassId, Worn>;
    const eye = memory.cls;
    loaded.current = { team: teamPlace, eye: eyePlace };
    const box = frame.current;
    if (box) stage.resize(box.clientWidth, box.clientHeight);
    stage
      .load({
        team: teamPlace,
        eye: eyePlace,
        worn,
        hands: {
          cls: eye,
          ...wornFor("hands", eye, viewWeapon(state, eye, memory)?.item ?? null).worn,
        },
      })
      .then(() => {
        if (loading.current !== stage) return;
        setProblem(null);
        setReady(true);
      })
      .catch((error) => {
        if (loading.current !== stage) return;
        loading.current = null;
        setProblem(message(error));
      });
  }, [stage, state, teamPlace, eyePlace]);
  useEffect(() => {
    const box = frame.current;
    if (!box || !stage) return;
    const measure = () => {
      const w = box.clientWidth;
      const h = box.clientHeight;
      if (!w || !h) return;
      stage.resize(w, h);
      setSize({ w, h });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [stage]);

  // Your own view takes the room beside the open panel.
  const inEye = view.at === "eye";
  const open = inEye ? panel : null;
  const offered = inEye ? eyePlaces : view.at === "team" ? teamPlaces : [];
  const [inset, setInset] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the panel's width follows the window.
  useLayoutEffect(() => {
    const list = open ? frame.current?.querySelector<HTMLElement>(":scope > .panel") : null;
    setInset(list?.offsetWidth ?? 0);
  }, [open, size]);
  useEffect(() => stage?.setInset(inset), [stage, inset]);
  const middle = inset + (size.w - inset) / 2;

  // Nothing is drawn behind another pane, or while TF2 runs and nobody is here.
  // What changes without the pointer still has to be drawn; then the stage calms
  // down by itself.
  const [near, setNear] = useState(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each of them changes the picture.
  useEffect(() => setNear(true), [size, view, open, ready, waits]);
  const drawing = active && (!running || near);
  useEffect(() => {
    if (!stage) return;
    if (drawing) stage.start();
    else stage.stop();
  }, [stage, drawing]);

  const handsClass = useRef<SceneClassId>(memory.cls);
  // Every figure follows the profile and the chosen weapons, whatever changed them.
  useEffect(() => {
    if (!stage || !ready || !state) return;
    const failed = (error: unknown) => setProblem(message(error));
    const instead = (figure: Figure, cls: SceneClassId, item: number | null) => {
      if (tried?.figure === figure && tried.worn.item === item) return tried.worn;
      const key = sceneFigureKey(state, records, profileId, cls, item);
      return sceneFigureKey(soon, records, profileId, cls, item) === key
        ? undefined
        : sceneTried(item, ahead, key, records);
    };
    for (const { id } of SCENE_CLASSES) {
      const item = heldWeapon(state, id, memory)?.item ?? null;
      const other = instead(id, id, item);
      const { worn, changed } = wornFor(id, id, item, other);
      if (changed)
        track(id, stage.wear(id, worn))
          .then(() => setProblem(null))
          .catch((error) => {
            if (!other) failed(error);
          });
    }
    const eye = memory.cls;
    const item = viewWeapon(state, eye, memory)?.item ?? null;
    const { worn, changed } = wornFor("hands", eye, item, instead("hands", eye, item));
    if (changed || handsClass.current !== eye)
      track("hands", stage.setHands({ cls: eye, ...worn })).catch((error) => {
        if (tried?.figure !== "hands") failed(error);
      });
    handsClass.current = eye;
  }, [stage, ready, state, soon, ahead, records, profileId, memory, tried, wornFor, track]);

  // Leaving the list lets the close-up fit whoever is there now.
  const [inList, setInList] = useState(false);
  const choosing = inList || tried !== null;
  useEffect(() => {
    if (!stage) return;
    if (choosing) {
      stage.setTrying(true);
      return;
    }
    const timer = setTimeout(() => stage.setTrying(false), SETTLE_DELAY);
    return () => clearTimeout(timer);
  }, [stage, choosing]);

  useEffect(() => {
    if (!stage || !ready) return;
    const change = (which: "team" | "eye", id: string | null) => {
      if (!id || loaded.current[which] === id) return;
      const before = loaded.current[which];
      loaded.current[which] = id;
      stage
        .setPlace(which, id)
        .then(() => setProblem(null))
        .catch((error) => {
          loaded.current[which] = before;
          setProblem(message(error));
        });
    };
    change("team", teamPlace);
    change("eye", eyePlace);
  }, [stage, ready, teamPlace, eyePlace]);

  const level = sceneLevel(detail.layer, comfigPreset);
  useEffect(() => {
    if (ready) stage?.setLevel(level);
  }, [stage, ready, level]);

  /* ---- crosshair and viewmodel ---- */

  const seeded = useMemo(() => seedGameplay(managedText, effective), [managedText, effective]);
  const lines = useMemo(
    () => ({
      crosshair: cfgLines(managedText, "crosshair"),
      viewmodels: cfgLines(managedText, "viewmodels"),
      gameplay: cfgLines(managedText, "gameplay"),
    }),
    [managedText],
  );
  const { writeCfg } = props;
  const crosshair = useCrosshairSetting({
    profileId,
    record: detail.crosshair ?? null,
    settings: seeded,
    lines: lines.crosshair,
    packPreviews,
    ready: cfgReady,
    api,
    write: writeFor("crosshair"),
    writeCfg,
  });
  const gun = useCfgDraft(
    profileId,
    "viewmodels",
    seeded,
    lines.viewmodels,
    cfgReady,
    writeFor("viewmodels"),
    writeCfg,
    () => "weapons",
  );
  const gameplay = useCfgDraft(
    profileId,
    "gameplay",
    seeded,
    lines.gameplay,
    cfgReady,
    writeFor("gameplay"),
    writeCfg,
    gameplayChange,
  );
  const hidden = useHiddenWeapons({
    api,
    profileId,
    record: panes.viewmodels.record,
    profilePreload: panes.viewmodels.profilePreload,
    blocked,
    write: writeFor("viewmodels"),
  });
  const comfigHost = { api, detail, blocked, write: writeFor("comfig") };
  const modules = useComfigModules(comfigHost, panes.comfig.state.modules);
  const addons = useComfigAddons(comfigHost, panes.comfig.state.addons);
  const hudOptions = useHudOptions(
    profileId,
    hudState.installed,
    panes.hud.schema,
    panes.hud.onApplyOptions,
  );
  const {
    viewmodel_fov: fov,
    tf_use_min_viewmodels: small,
    cl_flipviewmodels: flipped,
    r_drawviewmodel: visible,
  } = gun.draft;
  const clear = addons.on.includes("transparent-viewmodels");
  useEffect(() => {
    if (ready)
      stage?.setGun({
        fov,
        minimized: small === 1,
        left: flipped === 1,
        shown: visible === 1,
        clear,
      });
  }, [stage, ready, fov, small, flipped, visible, clear]);
  const worldFov = clampInt(gameplay.draft.fov_desired, FOV_MIN, FOV_MAX);
  useEffect(() => {
    if (ready) stage?.setWorldFov(worldFov);
  }, [stage, ready, worldFov]);

  const eyeWeapon = viewWeapon(state, memory.cls, memory);
  const crosshairChoice: string = eyeWeapon?.script
    ? assignmentFor(crosshair.draft, eyeWeapon.script)
    : crosshair.draft.shape;
  const crosshairPixels =
    crosshairChoice === TF2_DEFAULT_CHOICE
      ? weaponCrosshair(stockSprites, eyeWeapon)
      : crosshairPixelsFor(crosshairChoice, {
          previewFor: crosshair.previewFor,
          stockSprites,
          customRgba: crosshair.draft.customRgba,
        });
  const hudCounts = useMemo(() => sceneHudCounts(memory.cls, eyeWeapon), [memory.cls, eyeWeapon]);
  const [numbers, setNumbers] = useState<CombatNumbers | null>(null);
  const [tryAim, setTryAim] = useState<Partial<Aim> | null>(null);
  const aim: Aim = {
    pixels: crosshairPixels,
    color: crosshair.color,
    scale: crosshair.scale,
    file: !crosshair.live && crosshairChoice !== TF2_DEFAULT_CHOICE,
    ...tryAim,
  };
  const aimHeight = crosshairThumbSize(aim.pixels, aim.scale, aim.file);

  /* ---- the HUD ---- */

  // One that is tried ends with the panel that shows it.
  const [otherHud, setOtherHud] = useState<Hud | null>(null);
  const [profileHud, setProfileHud] = useState<Hud | null>(null);
  const hud = otherHud ?? profileHud;
  const hudCache = useRef(new Map<string, Promise<Hud>>());
  const readingHud = useCallback(
    (key: string, look: SceneLook) => {
      const { current: cache } = hudCache;
      let reading = cache.get(key);
      if (!reading) {
        if (cache.size > 6) cache.clear();
        reading = api.sceneHud(look).then(readHud);
        cache.set(key, reading);
        reading.catch(() => cache.delete(key));
      }
      return reading;
    },
    [api],
  );
  const hudTurn = useRef(0);
  const [hudEnds, setHudEnds] = useState(0);
  const showHud = useCallback(
    async (look: SceneLook | null) => {
      const turn = ++hudTurn.current;
      if (!look) {
        setHudEnds(turn);
        return;
      }
      try {
        const next = await track("hud", readingHud(JSON.stringify(look), look));
        if (turn === hudTurn.current) setOtherHud(next);
      } catch (error) {
        if (turn === hudTurn.current) throw error;
      }
    },
    [readingHud, track],
  );
  const hudId = hudState.installed?.id ?? null;
  const hudKey = `${profileId}|${refreshKey}|${hudId ?? ""}|${JSON.stringify(
    hudState.installed?.options ?? {},
  )}|${detail.selectedHudRoot ?? ""}`;
  useEffect(() => {
    if (!inEye) return;
    let cancelled = false;
    track("hud", readingHud(hudKey, PROFILE))
      .then((next) => {
        if (!cancelled) setProfileHud(next);
      })
      .catch((error) => {
        if (cancelled) return;
        setProfileHud(null);
        setProblem(message(error));
      });
    return () => {
      cancelled = true;
    };
  }, [inEye, hudKey, readingHud, track]);

  // A tried HUD stays until the profile's own, which may just have changed, is read.
  useEffect(() => {
    const end = () => {
      if (hudTurn.current === hudEnds) setOtherHud(null);
    };
    if (!otherHud || hudTurn.current !== hudEnds) return;
    let cancelled = false;
    readingHud(hudKey, PROFILE).then(
      (next) => {
        if (cancelled) return;
        setProfileHud(next);
        end();
      },
      () => {
        if (!cancelled) end();
      },
    );
    return () => {
      cancelled = true;
    };
  }, [hudEnds, otherHud, hudKey, readingHud]);

  /* ---- mods ---- */

  const { onSetMods, onRemoveMod, onInstall } = props;
  const recordsRef = useRef(records);
  recordsRef.current = records;
  const mods = modSteps(undo, {
    records: () => recordsRef.current,
    onSetMods,
    show: showWhile,
  });
  const subject = useRef<SceneSubject>({ cls: "", weapon: null });
  // What it was got for; the player may be somewhere else when it arrives.
  const wanted = useRef<SceneSubject>({ cls: "", weapon: null });
  /** A fresh mod takes over from the one that replaced the same model before it. */
  const replacedBy = async (packs: ModRecord[], { cls, weapon }: SceneSubject) => {
    const next = await api.sceneState();
    const isNew = ({ id }: { id: string }) => packs.some((pack) => pack.id === id);
    const mod = next.available ? next.mods.find(isNew) : undefined;
    if (!mod) return [];
    const entry = next.classes.find((candidate) => candidate.id === cls);
    const own = entry?.weapons.find((candidate) => candidate.item === weapon?.item);
    return sceneModChanges(
      sceneOffered(next, cls, own ?? null),
      { cls, weapon },
      { ...mod, enabled: false },
    ).filter((change) => !isNew(change));
  };
  const { install, get, choose, cancel, leave } = useSceneInstall(
    api,
    (mod, fileId) => {
      const about = wanted.current;
      return onInstall(mod.id, fileId, {
        replaces: (packs) => replacedBy(packs, about),
        onInstalled: (packs, turnedOff) => mods.installed(mod.name, packs, turnedOff),
      });
    },
    (mod) => setShown((current) => (current?.id === mod.id ? null : current)),
  );

  /* ---- moving around ---- */

  const asked = useRef(0);
  const endOpen = useCallback(() => {
    setShown(null);
    stopTrying();
    leave();
  }, [leave, stopTrying]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a move does this; a new stage is told below.
  useEffect(() => {
    // A look at what is under the pointer belongs to the view it was asked in.
    cancelAnimationFrame(asked.current);
    asked.current = 0;
    setHover(null);
    endOpen();
    stage?.go(view);
  }, [view]);
  // A stage always starts at the team, wherever the player is by then.
  // biome-ignore lint/correctness/useExhaustiveDependencies: later moves go to the stage themselves.
  useEffect(() => {
    if (ready && view.at !== "team") stage?.go(view);
  }, [stage, ready]);
  // The app holds which panel is open, so a link from anywhere can open one.
  const setPanel = (next: HomePanel | null) => {
    if (next !== panel) onNavigate(homePanelTab(next));
  };
  const [aside, setAside] = useState<ReactNode | null>(null);
  const closeAside = useRef<(() => void) | undefined>(undefined);
  const onAside = useCallback((next: ReactNode | null, onClose?: () => void) => {
    closeAside.current = onClose;
    setAside(next);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: what a panel tried goes with it.
  useEffect(
    () => () => {
      endOpen();
      onAside(null);
      setTryAim(null);
      setNumbers(null);
      void showHud(null);
    },
    [open, endOpen, showHud, onAside],
  );
  const closePanel = () => {
    document.querySelector<HTMLElement>(`[data-panel="${panel}"]`)?.focus();
    setPanel(null);
  };
  const closing = useRef(closePanel);
  closing.current = closePanel;
  const cls = view.at === "class" && isSceneClass(view.cls) ? view.cls : null;
  const openClass = (next: SceneClassId, at = "looks") => {
    setSlot(at);
    onView({ at: "class", cls: next, page: pageOf(next, at) });
  };
  const hold = (owner: SceneClassId, weapon: SceneWeapon) =>
    setMemory((current) => ({ ...current, held: { ...current.held, [owner]: weapon.item } }));
  const openSlot = (next: string) => {
    if (!cls) return;
    openClass(cls, next);
    const group = sceneSlots(state?.classes.find((entry) => entry.id === cls)).find(
      (entry) => entry.slot === next,
    );
    if (group && !group.weapons.some((weapon) => weapon.item === heldItem(cls)))
      hold(cls, group.weapons[0]);
  };
  if (cls)
    subject.current = { cls, weapon: slot === "looks" ? null : heldWeapon(state, cls, memory) };
  else if (open === "weapon") subject.current = { cls: memory.cls, weapon: eyeWeapon };

  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
      if (event.key === "Escape") {
        if (shown) {
          setShown(null);
          leave();
        } else if (open && closeAside.current) closeAside.current();
        else if (open) closing.current();
        else if (view.at !== "team") {
          const from = view.at === "class" ? view.cls : null;
          onView({ at: "team" });
          if (from)
            requestAnimationFrame(() =>
              frame.current?.querySelector<HTMLElement>(`[data-class="${from}"]`)?.focus(),
            );
        } else return;
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, shown, open, view, onView, leave]);

  useEffect(() => {
    if (!ready) return;
    stage?.setHover(hover === "crosshair" ? null : hover);
  }, [stage, ready, hover]);

  useEffect(() => () => cancelAnimationFrame(asked.current), []);
  const under = (x: number, y: number): Hit | "crosshair" => {
    if (inEye && Math.hypot(x - middle, y - size.h / 2) < 30) return "crosshair";
    return stage?.hit(x, y) ?? null;
  };
  // The app wraps panes in sections of its own, so only what is inside the frame counts.
  const overControl = (event: ReactPointerEvent) => {
    const control = (event.target as HTMLElement).closest(
      "section, figure, .scene-part, .scene-aside, [role=dialog]",
    );
    return control !== null && event.currentTarget.contains(control);
  };
  const point = (event: ReactPointerEvent) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - box.x;
    const y = event.clientY - box.y;
    stage?.point(x, y);
    setInList((event.target as HTMLElement).closest('[data-testid="scene-mods"]') !== null);
    if (tag.current) tag.current.style.transform = `translate(${x + 16}px, ${y + 18}px)`;
    if (cls || overControl(event)) {
      setHover(null);
      return;
    }
    if (asked.current) return;
    asked.current = requestAnimationFrame(() => {
      asked.current = 0;
      setHover(under(x, y));
    });
  };
  const press = (event: ReactPointerEvent) => {
    if (cls || event.button !== 0 || !ready || overControl(event)) return;
    const box = event.currentTarget.getBoundingClientRect();
    const hit = under(event.clientX - box.x, event.clientY - box.y);
    if (!inEye) {
      if (isSceneClass(hit)) openClass(hit);
      return;
    }
    const thing = panelOf(hit);
    if (thing) setPanel(open === thing ? null : thing);
    else if (isSceneClass(hit)) openClass(hit);
  };

  const tagText = !inEye
    ? null
    : hover === "gun"
      ? (eyeWeapon?.name ?? "Weapon")
      : hover === "crosshair"
        ? "Crosshair"
        : hover === "place"
          ? "Graphics"
          : isSceneClass(hover)
            ? sceneClassName(hover)
            : null;
  const failed = problem ?? (state ? null : scene.error);
  // Only for what is on screen: one class, everybody, or what your own view is made of.
  const waiting = useLong(
    ready
      ? cls
        ? waits.has(cls)
        : inEye
          ? waits.has("hands") || waits.has("hud")
          : SCENE_CLASSES.some(({ id }) => waits.has(id))
      : !failed,
    WAIT_DELAY,
  );
  /** The mods of what is open: a class in the line-up, or the weapon in your hands. */
  const modsFor = (figure: Figure, who: SceneClassId, item: number | null): ModActions => ({
    records,
    shown,
    install,
    blocked,
    onPick: (changes, label) => {
      setShown(null);
      void mods.set(changes, label).then((saved) => {
        if (!saved) stopTrying();
      });
    },
    onTry: (changes) => {
      const key = sceneFigureKey(state, records, profileId, who, item);
      tryOn(figure, changes && sceneTried(item, withLater(ahead, changes), key, records));
    },
    onRemove: setRemoving,
    onShow: (mod) => {
      leave();
      setShown(mod);
    },
    onMore: () => onNavigate("mods"),
  });
  const hostFor = (tab: SettingsTab): PanelHost => ({
    api,
    detail,
    stage: ready ? stage : null,
    scene: soon ?? state,
    memory,
    onClass: (next) => setMemory((current) => ({ ...current, cls: next })),
    weapon: eyeWeapon,
    onWeapon: (weapon) => {
      endOpen();
      hold(memory.cls, weapon);
    },
    mods: modsFor("hands", memory.cls, eyeWeapon?.item ?? null),
    hud: { show: showHud, clear: profileHud ? profileHud.file.clear !== undefined : undefined },
    aim: { show: setTryAim },
    write: writeFor(tab),
    undo: (step) => undo.add({ ...step, id: nextStepId() }),
    blocked,
    ready: cfgReady,
    crosshair,
    gun,
    gameplay,
    hidden,
    addons,
    modules,
    hudOptions,
    onNumbers: setNumbers,
    onNavigate,
    onBack: closePanel,
    onAside,
  });

  return (
    <div className="scene" data-testid="scene">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: only tells what the pointer or keys are near; every control is inside. */}
      <div
        ref={frame}
        className="scene-frame"
        data-view={view.at}
        data-ready={ready ? "true" : undefined}
        data-over={hover && !cls ? "true" : undefined}
        onPointerMove={point}
        onPointerDown={press}
        onPointerEnter={() => setNear(true)}
        onFocus={() => setNear(true)}
        onKeyDown={() => setNear(true)}
        onPointerLeave={() => {
          setNear(false);
          setInList(false);
          setHover(null);
        }}
      >
        {view.at === "team" ? (
          <ul className={failed && !ready ? "scene-list" : "sr-only"} data-testid="scene-classes">
            {SCENE_CLASSES.map((entry) => (
              <li key={entry.id}>
                <button
                  type="button"
                  data-class={entry.id}
                  onFocus={() => setHover(entry.id)}
                  onBlur={() => setHover(null)}
                  onClick={() => openClass(entry.id)}
                >
                  {entry.name}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {ready && stage && view.at === "team" && isSceneClass(hover) ? (
          <ClassName key={hover} stage={stage} cls={hover} />
        ) : null}
        {inEye && ready && stage ? (
          <>
            {hud ? (
              <HudLayer hud={hud} counts={hudCounts} size={size} inset={inset} stage={stage} />
            ) : null}
            {aim.pixels ? (
              <span
                className="scene-aim"
                style={{ left: middle }}
                data-hot={hover === "crosshair" ? "true" : undefined}
              >
                <CrosshairThumb
                  pixels={aim.pixels}
                  color={aim.color}
                  size={Math.max(4, Math.round((aimHeight * size.h) / gameHeight))}
                />
              </span>
            ) : null}
            {numbers ? (
              <CombatText key={numbers} stage={stage} kind={numbers} inset={inset} />
            ) : null}
          </>
        ) : null}
        <div ref={tag} className="scene-tag" data-on={tagText ? "true" : undefined}>
          {tagText}
        </div>
        {waiting ? (
          <div className="scene-wait" role="status" data-first={ready ? undefined : "true"}>
            <Spinner size={22} label="Loading" />
          </div>
        ) : null}
        <PanelNotice.Provider value={notice}>
          {open === "hud" ? <HudPanel host={hostFor("hud")} pane={panes.hud} /> : null}
          {open === "crosshair" ? (
            <CrosshairPanel host={hostFor("crosshair")} pane={panes.crosshair} />
          ) : null}
          {open === "weapon" ? (
            <WeaponPanel host={hostFor("viewmodels")} pane={panes.viewmodels} />
          ) : null}
          {open === "graphics" ? (
            <GraphicsPanel host={hostFor("comfig")} pane={panes.comfig} />
          ) : null}
          {open === "gameplay" ? (
            <GameplayPanel host={hostFor("gameplay")} pane={panes.gameplay} />
          ) : null}
        </PanelNotice.Provider>
        {open && aside ? (
          <div className="scene-aside" style={{ left: inset }}>
            {aside}
          </div>
        ) : null}
        {cls && state ? (
          <ClassPanel
            key={cls}
            api={api}
            stage={ready ? stage : null}
            cls={cls}
            state={soon ?? state}
            held={heldItem(cls)}
            slot={slot}
            onSlot={openSlot}
            onHold={(weapon) => {
              endOpen();
              hold(cls, weapon);
            }}
            onBack={() => onView({ at: "team" })}
            {...modsFor(cls, cls, heldItem(cls))}
          />
        ) : null}
        {(cls || open === "weapon") && shown ? (
          <ModPictures
            key={shown.id}
            mod={shown}
            install={install?.id === shown.id ? install : null}
            blocked={
              blocked ??
              (install?.at === "installing" && install.id !== shown.id
                ? "Another mod is still installing."
                : null)
            }
            onGet={() => {
              wanted.current = subject.current;
              if (shown.route === "mod") void get(shown);
              else onNavigate("mods");
            }}
            onChoose={(fileId) => {
              wanted.current = subject.current;
              void choose(shown, fileId);
            }}
            onCancel={(fileId) => cancel(shown, fileId)}
            onClose={() => {
              setShown(null);
              leave();
            }}
            onOpen={() => void openLink(shown.url)}
          />
        ) : null}
        {failed ? (
          <p
            className="scene-problem"
            role="status"
            data-testid="scene-problem"
            style={{ marginLeft: inset / 2, maxWidth: `calc(100% - ${inset + 40}px)` }}
          >
            {failed}{" "}
            <button
              type="button"
              className="scene-link"
              onClick={() => {
                setProblem(null);
                loading.current = null;
                if (!state) scene.retry();
                // Without a stage nothing would draw what is read now.
                if (!ready && (state || !stage)) setAttempt((count) => count + 1);
              }}
            >
              {ready ? "OK" : "Try again"}
            </button>
          </p>
        ) : null}
      </div>
      {places && offered.length > 1
        ? createPortal(
            offered.map((place) => (
              <button
                key={place.id}
                type="button"
                aria-pressed={place.id === (inEye ? eyePlace : teamPlace)}
                onClick={() =>
                  setMemory((current) => ({ ...current, [inEye ? "eye" : "team"]: place.id }))
                }
              >
                {place.name}
              </button>
            )),
            places,
          )
        : null}
      <Modal
        open={removing !== null}
        role="alertdialog"
        testId="scene-remove-confirm"
        title={`Remove ${removing?.name ?? ""}?`}
        description={removingSource ? modRemovalNote(removingSource) : undefined}
        onClose={() => setRemoving(null)}
      >
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn btn-ghost" onClick={() => setRemoving(null)}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={blocked !== null}
            onClick={() => {
              if (removing) void onRemoveMod(removing.id);
              setRemoving(null);
            }}
          >
            Remove mod
          </button>
        </div>
      </Modal>
    </div>
  );
}
