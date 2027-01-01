import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Spinner } from "../components/ui/Spinner";
import {
  type DeadlockSceneLook,
  type DeadlockSceneState,
  parseInvokeError,
  UNKNOWN_ERROR_CODE,
} from "../lib/bridge";
import { stockDeadlockCrosshairConfig } from "../lib/deadlock-crosshair-ui";
import { cameraOf } from "../lib/deadlock-gameplay-ui";
import { shownHpBars } from "../lib/deadlock-hpbars-ui";
import { DEADLOCK_TAB_LABELS, type DeadlockPanel } from "../lib/deadlock-ui";
import { useHomeRow } from "../SettingsLayout";
import { useLong, useWaits } from "../scene/useWaits";
import { CrosshairLive } from "./CrosshairLive";
import { CLOSE } from "./framing";
import { HeroStrip } from "./HeroStrip";
import { HpBarLive } from "./HpBarLive";
import { chosen, type HomeMemory, type HomeView, placesOf } from "./memory";
import type { ScenePlay } from "./moments";
import { CameraPanel } from "./panel/CameraPanel";
import { CrosshairPanel } from "./panel/CrosshairPanel";
import { GraphicsPanel } from "./panel/GraphicsPanel";
import { HeroPanel } from "./panel/HeroPanel";
import { HudPanel } from "./panel/HudPanel";
import type { DeadlockPageHost, DeadlockPanelHost } from "./panel/host";
import { type SceneSource, Stage } from "./stage";
import "../scene/scene.css";
import "./home.css";

const PROFILE: DeadlockSceneLook = { kind: "profile" };
const STOCK_CROSSHAIR = stockDeadlockCrosshairConfig();
/** Who stands opposite you; the second one when that is your own hero. */
const ENEMIES = ["hero_atlas", "hero_haze"];
/** A picture that is ready sooner needs no loading mark. */
const WAIT_DELAY = 300;
/** The game gives its HUD's sizes in the pixels of a screen this high. */
const GAME_HEIGHT = 1080;
/** The enemy is close, and the game draws a close one's bar larger. */
const NEAR_BAR = 1.4;
/** What a mod can change in the picture; sounds and the HUD are not in it. */
const DRAWN: ReadonlySet<string> = new Set(["model", "texture", "effect", "map", "other"]);

type Thing = "hero" | "enemy" | "place" | "crosshair" | "bar";

const PANEL_OF: Record<Thing, DeadlockPanel> = {
  hero: "camera",
  enemy: "hud",
  bar: "hud",
  crosshair: "crosshair",
  place: "graphics",
};

/** Reasons the player can do something about, as the backend gives them. */
const REASONS: Readonly<Record<string, string>> = {
  "The files changed while they were read.": "Deadlock's files are being changed right now.",
  "This mod's files are missing.": "This mod's files are missing.",
  "This mod is not installed.": "This mod is not installed.",
};

/** What is in the way of a hero's picture; anything about the files' insides stays out of it. */
function reasonFor(error: unknown, hero: string): string {
  const { code, message } = parseInvokeError(error);
  if (code !== UNKNOWN_ERROR_CODE) return message;
  return REASONS[message] ?? `${hero} can't be shown.`;
}

/** Which mods the scene is drawn with, in their order. */
function drawnWith(state: DeadlockSceneState | null, host: DeadlockPageHost): string {
  const installed = new Map(host.detail.mods.map((mod) => [mod.id, mod.installedAt]));
  return (state?.mods ?? [])
    .filter((mod) => mod.enabled && mod.touches.some(({ kind }) => DRAWN.has(kind)))
    .map(({ id }) => `${id}:${installed.get(id) ?? 0}`)
    .join("|");
}

export type DeadlockHomeProps = {
  host: DeadlockPageHost;
  /** Home is the page on screen. */
  active: boolean;
  running: boolean;
  /** Why the heroes and places could not be read. */
  error: string | null;
  /** What was read is about the mods as they are now. */
  current: boolean;
  onRetry: () => void;
  memory: HomeMemory;
  onMemory: (update: Partial<HomeMemory>) => void;
  view: HomeView;
  onView: (at: HomeView["at"]) => void;
  /** The list beside your own view; null while none is open. */
  panel: DeadlockPanel | null;
};

export function DeadlockHome({
  host,
  active,
  running,
  error,
  current,
  onRetry,
  memory,
  onMemory,
  view,
  onView,
  panel,
}: DeadlockHomeProps) {
  const { api, detail, scene: state, onNavigate } = host;
  const row = useHomeRow();
  const inEye = view.at === "eye";
  const heroes = state?.heroes ?? [];
  const hero = chosen(heroes, memory.hero);
  const heroId = hero?.id ?? "";
  const wanted = useRef({ id: heroId, name: "", inEye });
  wanted.current = { id: heroId, name: hero?.name ?? "The hero", inEye };
  const enemy =
    ENEMIES.find((id) => id !== heroId && heroes.some((entry) => entry.id === id)) ??
    heroes.find(({ id }) => id !== heroId)?.id ??
    heroId;
  const places = placesOf(state, inEye ? "view" : "hero");
  const selected = chosen(places, inEye ? memory.places.view : memory.places.hero);
  const placeId = selected?.id ?? "";
  // The hero's place is loaded already, so it can stand in for one that isn't.
  const fallback = chosen(placesOf(state, "hero"), memory.places.hero);

  const [hover, setHover] = useState<Thing | null>(null);
  const [play, setPlay] = useState<ScenePlay | null>(null);
  const [trying, setTrying] = useState<{
    state: DeadlockSceneState | null;
    look: DeadlockSceneLook;
  } | null>(null);
  const upToDate = useRef(current);
  upToDate.current = current;
  /** The hero in the picture, who stays until the next one can be drawn. */
  const [drawn, setDrawn] = useState<string | null>(null);
  const ready = drawn !== null;
  /** Your view is in the picture, and not still the last one. */
  const [eyeUp, setEyeUp] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [stage, setStage] = useState<Stage | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const frame = useRef<HTMLDivElement | null>(null);
  const tag = useRef<HTMLDivElement | null>(null);
  const name = useRef<HTMLDivElement | null>(null);
  const bar = useRef<HTMLDivElement | null>(null);
  const aim = useRef<HTMLSpanElement | null>(null);
  const asked = useRef(0);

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
      hero: (id, look) => api.deadlockSceneHero(id, look),
      place: (id, look) => api.deadlockScenePlace(id, look),
    };
    let next: Stage;
    try {
      next = new Stage(element, source);
    } catch {
      setProblem("This computer can't draw the scene.");
      return;
    }
    box.prepend(element);
    next.onLost = (lost, reason) => {
      const { id, name, inEye } = wanted.current;
      if (lost) {
        setProblem("The graphics card stopped. Starting again…");
        return;
      }
      // It is back with the hero asked for last, or with nothing when he can't be drawn.
      const failed = reason !== undefined;
      setProblem(failed ? reasonFor(reason, name) : null);
      setDrawn(failed ? null : id);
      setEyeUp(inEye);
    };
    setStage(next);
    return () => {
      setStage(null);
      setDrawn(null);
      next.dispose();
      element.remove();
    };
  }, [api, attempt]);

  useEffect(() => {
    const box = frame.current;
    if (!box) return;
    let width = 0;
    let height = 0;
    const measure = () => {
      const w = box.clientWidth;
      const h = box.clientHeight;
      if (!w || !h || (width === w && height === h)) return;
      width = w;
      height = h;
      stage?.resize(w, h);
      setSize({ w, h });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [stage]);

  // The open list takes its room from the scene.
  const list = inEye ? panel : view.at === "looks" ? "hero" : null;
  const [inset, setInset] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the panel's width follows the window.
  useLayoutEffect(() => {
    const open = list ? frame.current?.querySelector<HTMLElement>(":scope > .panel") : null;
    setInset(open?.offsetWidth ?? 0);
  }, [list, size]);
  useEffect(() => stage?.setInset(inset), [stage, inset]);
  const close = list === "hud" || list === "crosshair";
  useEffect(() => stage?.setClose(close), [stage, close]);
  const zoom = close ? CLOSE : 1;
  const middle = inset + (size.w - inset) / 2;

  // Only the profile's mods as they are now can be tried another way.
  const look = trying && trying.state === state ? trying.look : PROFILE;
  const { waits, track } = useWaits();
  const files = `${detail.id}|${drawnWith(state, host)}`;
  const read = useRef({ files, rev: 0 });
  if (read.current.files !== files) read.current = { files, rev: read.current.rev + 1 };
  const { rev } = read.current;
  const shows = useRef(0);
  useEffect(() => {
    if (!active || !stage || !heroId || !placeId) return;
    const turn = ++shows.current;
    const at = inEye ? "eye" : "hero";
    track(
      "scene",
      stage.show({
        view: { at },
        hero: heroId,
        look,
        enemy,
        place: placeId,
        placeRev: selected?.revision,
        instead: fallback?.id,
        insteadRev: fallback?.revision,
        rev,
      }),
    )
      .then(() => {
        if (turn !== shows.current) return;
        setProblem(null);
        setDrawn(heroId);
        setEyeUp(inEye);
      })
      .catch((failure) => {
        // A place or an enemy that can't be drawn is left out, so this is about the hero.
        if (turn !== shows.current) return;
        setProblem(reasonFor(failure, wanted.current.name));
        setEyeUp(inEye);
      });
    return () => {
      shows.current += 1;
    };
  }, [
    active,
    stage,
    inEye,
    heroId,
    look,
    enemy,
    placeId,
    selected?.revision,
    fallback?.id,
    fallback?.revision,
    rev,
    track,
  ]);

  // Nothing is drawn behind another page, or while the game runs and nobody is here.
  const [near, setNear] = useState(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each of them changes the picture.
  useEffect(() => setNear(true), [size, view, list, heroId, placeId, look, rev, waits]);
  useEffect(() => stage?.setActive(active && (!running || near)), [stage, active, running, near]);

  const { live } = detail.gameplayStatus;
  const gameplay = host.gameplay.draft;
  const performance = host.performance.draft;
  const camera = useMemo(
    () => cameraOf(gameplay, performance, live),
    [gameplay, performance, live],
  );
  useEffect(() => stage?.setCamera(camera), [stage, camera]);
  const hpBars = host.hpBars.draft;
  const bars = useMemo(
    () => shownHpBars({ hpBars, gameplay, live, performance }),
    [hpBars, gameplay, live, performance],
  );
  const crosshair = host.crosshair.draft;

  /* ---- what follows the figures ---- */

  const named =
    view.at === "hero" && hover === "hero"
      ? heroes.find(({ id }) => id === drawn)?.name
      : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new name or bar starts at its place.
  useLayoutEffect(() => {
    if (!stage || !ready) return;
    const put = (element: HTMLElement | null, who: "hero" | "enemy", size = 1) => {
      if (!element) return;
      const head = stage.head(who);
      element.hidden = !head;
      if (head)
        element.style.transform = `translate(${Math.round(head.x)}px, ${Math.round(head.y)}px) translate(-50%, -100%) scale(${size})`;
    };
    const follow = () => {
      put(name.current, "hero");
      // Both are drawn as large as they will be, and grow there with the lens.
      const size = stage.zoom / zoom;
      put(bar.current, "enemy", size);
      if (aim.current) aim.current.style.transform = `translate(-50%, -50%) scale(${size})`;
    };
    follow();
    stage.onFrame = follow;
    return () => {
      stage.onFrame = null;
    };
  }, [stage, ready, named, inEye, eyeUp, zoom]);

  /* ---- moving around ---- */

  const [aside, setAside] = useState<ReactNode | null>(null);
  const closeAside = useRef<(() => void) | undefined>(undefined);
  const onAside = useCallback((next: ReactNode | null, onClose?: () => void) => {
    closeAside.current = onClose;
    setAside(next);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: what a panel tried and played goes with it.
  useEffect(
    () => () => {
      setTrying(null);
      setPlay(null);
      onAside(null);
    },
    [list, heroId, onAside],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: what is under the pointer belongs to the view it was asked in.
  useEffect(() => {
    cancelAnimationFrame(asked.current);
    asked.current = 0;
    setHover(null);
  }, [view]);
  useEffect(() => () => cancelAnimationFrame(asked.current), []);
  useEffect(() => {
    if (ready) stage?.setHover(hover === "crosshair" || hover === "bar" ? null : hover);
  }, [stage, ready, hover]);
  const closePanel = () => {
    if (inEye) {
      document.querySelector<HTMLElement>(`[data-panel="${panel}"]`)?.focus();
      onNavigate("home");
      return;
    }
    document.querySelector<HTMLElement>('.heroes [aria-pressed="true"]')?.focus();
    onView("hero");
  };
  const closing = useRef(closePanel);
  closing.current = closePanel;
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      if (list && closeAside.current) closeAside.current();
      else if (list) closing.current();
      else if (inEye) onView("hero");
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, list, inEye, onView]);

  const overBar = (event: ReactMouseEvent): boolean => {
    const box = bar.current?.firstElementChild?.getBoundingClientRect();
    if (!box?.width) return false;
    const { clientX: x, clientY: y } = event;
    return x > box.left - 6 && x < box.right + 6 && y > box.top - 6 && y < box.bottom + 6;
  };
  const under = (x: number, y: number, onBar: boolean): Thing | null => {
    if (inEye && Math.hypot(x - middle, y - size.h / 2) < 30) return "crosshair";
    if (inEye && onBar) return "bar";
    return stage?.hit(x, y) ?? null;
  };
  // The app wraps panes in sections of its own, so only what is inside the frame counts.
  const overControl = (event: ReactMouseEvent) => {
    const control = (event.target as HTMLElement).closest(
      "button, section, .scene-aside, [role=dialog]",
    );
    return control !== null && event.currentTarget.contains(control);
  };
  const point = (event: ReactPointerEvent) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - box.x;
    const y = event.clientY - box.y;
    if (tag.current) tag.current.style.transform = `translate(${x + 16}px, ${y + 18}px)`;
    if (view.at === "looks" || overControl(event)) {
      setHover(null);
      return;
    }
    const onBar = overBar(event);
    if (asked.current) return;
    asked.current = requestAnimationFrame(() => {
      asked.current = 0;
      setHover(under(x, y, onBar));
    });
  };
  // A click and not a press, because the hero turns when he is dragged.
  const press = (event: ReactMouseEvent) => {
    if (view.at === "looks" || overControl(event)) return;
    const box = event.currentTarget.getBoundingClientRect();
    const hit = under(event.clientX - box.x, event.clientY - box.y, overBar(event));
    if (!inEye) {
      if (hit === "hero") onView("looks");
    } else if (hit) onNavigate(panel === PANEL_OF[hit] ? "home" : PANEL_OF[hit]);
  };

  const missing =
    state && (heroes.length === 0 || places.length === 0)
      ? "Deadlock's heroes could not be read."
      : null;
  const failed = problem ?? (state ? missing : error && (REASONS[error] ?? error));
  const waiting = useLong(ready ? waits.size > 0 : failed === null, WAIT_DELAY);
  const tagText = inEye && hover ? DEADLOCK_TAB_LABELS[PANEL_OF[hover]] : null;
  const panelHost: DeadlockPanelHost = {
    ...host,
    stage: ready ? stage : null,
    hero: heroId,
    onHero: (next) => onMemory({ hero: next }),
    onTry: (next) => {
      // After a save the tried look stays until the profile's new mods are read.
      if (next) setTrying({ state, look: next });
      else if (upToDate.current) setTrying(null);
    },
    onPlay: (moment) => setPlay((last) => ({ seq: (last?.seq ?? 0) + 1, moment })),
    onBack: closePanel,
    onAside,
  };
  const scale = (size.h / GAME_HEIGHT) * zoom;
  // Without a picture the bar and the crosshair can still be looked at and set.
  const flat = failed !== null && !ready;
  const portrait = hero && host.portraitOf(hero.id);

  return (
    <div className="scene" data-testid="deadlock-scene">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: only tells what the pointer or keys are near; every control is inside. */}
      <div
        ref={frame}
        className="scene-frame"
        data-view={view.at}
        data-ready={ready ? "true" : undefined}
        data-over={ready && (named || tagText) ? "true" : undefined}
        onPointerMove={point}
        onClick={press}
        onPointerEnter={() => setNear(true)}
        onFocus={() => setNear(true)}
        onKeyDown={() => setNear(true)}
        onPointerLeave={() => {
          setNear(false);
          setHover(null);
        }}
      >
        {ready && named ? (
          <div ref={name} className="scene-name" aria-hidden="true">
            {named}
          </div>
        ) : null}
        {inEye && (flat || (ready && eyeUp)) ? (
          <>
            <div
              ref={bar}
              className="scene-bar"
              data-hot={hover === "bar" ? "true" : undefined}
              hidden={!flat}
              style={{
                paddingBottom: 20 * scale,
                ...(flat
                  ? { left: middle, top: "34%", transform: "translate(-50%, -100%)" }
                  : undefined),
              }}
            >
              <HpBarLive
                config={bars}
                play={play}
                heroName={heroes.find(({ id }) => id === enemy)?.name ?? ""}
                scale={scale * NEAR_BAR}
              />
            </div>
            <span
              ref={aim}
              className="scene-aim"
              style={{ left: middle }}
              data-hot={hover === "crosshair" ? "true" : undefined}
            >
              <CrosshairLive
                config={crosshair.enabled ? crosshair : STOCK_CROSSHAIR}
                play={play}
                scale={scale}
              />
            </span>
          </>
        ) : null}
        {hero && flat && !inEye ? (
          <div className="scene-stand-in" style={{ left: middle }}>
            {portrait ? <img src={portrait} alt="" draggable={false} /> : null}
            <b>{hero.name}</b>
          </div>
        ) : null}
        <div ref={tag} className="scene-tag" data-on={tagText ? "true" : undefined}>
          {tagText}
        </div>
        {waiting ? (
          <div className="scene-wait" role="status" data-first={ready ? undefined : "true"}>
            <Spinner size={22} label="Loading" />
          </div>
        ) : null}
        {list === "hero" && state ? <HeroPanel key={heroId} host={panelHost} /> : null}
        {list === "hud" ? <HudPanel host={panelHost} /> : null}
        {list === "crosshair" ? <CrosshairPanel host={panelHost} /> : null}
        {list === "camera" ? <CameraPanel host={panelHost} /> : null}
        {list === "graphics" ? <GraphicsPanel host={panelHost} /> : null}
        {list && aside ? (
          <div className="scene-aside" style={{ left: inset }}>
            {aside}
          </div>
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
                const unread = !state || missing !== null;
                if (unread) onRetry();
                // Without a stage nothing would draw what is read now.
                if (!ready && (!unread || !stage)) setAttempt((count) => count + 1);
              }}
            >
              {ready && !missing ? "OK" : "Try again"}
            </button>
          </p>
        ) : null}
      </div>
      {state && heroes.length > 0 && !inEye ? (
        <HeroStrip
          scene={state}
          hero={heroId}
          portraitOf={host.portraitOf}
          onHero={(next) => onMemory({ hero: next })}
          onOpen={() => {
            if (view.at !== "looks") onView("looks");
          }}
        />
      ) : null}
      {row && places.length > 1
        ? createPortal(
            places.map(({ id, name: label }) => (
              <button
                key={id}
                type="button"
                aria-pressed={id === placeId}
                onClick={() =>
                  onMemory({ places: { ...memory.places, [inEye ? "view" : "hero"]: id } })
                }
              >
                {label}
              </button>
            )),
            row,
          )
        : null}
    </div>
  );
}
