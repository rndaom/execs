import * as THREE from "three";
import type { DeadlockSceneLook } from "../lib/bridge";
import { readPack, unpack } from "../scene/pack";
import type { AmbientCube } from "../scene/yard";
import { Figure, keyLight, picking } from "./figure";
import {
  between,
  type Camera,
  closeShot,
  heroShot,
  nearFigure,
  type Shot,
  type Spot,
  shoulderShot,
  squeeze,
  verticalFov,
  zoomOf,
} from "./framing";
import { flatCamera, Ink, overlay, Under } from "./ink";
import { ground, orPlain, Place } from "./place";

export type { Camera } from "./framing";
export type View = { at: "hero" } | { at: "eye" };
/** What the pointer is on. */
export type Hit = "hero" | "enemy" | "place" | null;

export interface SceneSource {
  hero(hero: string, look: DeadlockSceneLook): Promise<ArrayBuffer>;
  place(id: string, look: DeadlockSceneLook): Promise<ArrayBuffer>;
}

export type Setup = {
  view: View;
  hero: string;
  look: DeadlockSceneLook;
  enemy: string;
  place: string;
  placeRev?: string;
  /** The place to use while that one takes long, and where it can't be had. */
  instead?: string;
  insteadRev?: string;
  /** Raised when the same names stand for other files, such as after an install. */
  rev: number;
};

type Who = "hero" | "enemy";
type Cast = Record<Who, Figure | null>;
/** One hero rising over another; `from` is still drawn above the line. */
type Wipe = { who: Who; from: Figure; low: number; high: number; t: number };
/** `placeId` is the place drawn, which may be the one used instead. */
type Shown = { setup: Setup; placeId: string; place: Place; keys: Record<Who, string> };

const ACTORS = 1;
/** Each figure alone, for the soft dark under it. */
const ALONE: Record<Who, number> = { hero: 2, enemy: 3 };
const NUMBER: Record<Who, number> = { hero: 1, enemy: 2 };
const BOTH: Who[] = ["hero", "enemy"];
const PROFILE: DeadlockSceneLook = { kind: "profile" };

const ACCENT = new THREE.Color(0.33, 0.79, 0.64);
export const BACK = new THREE.Color().setHex(0x100f0e, THREE.LinearSRGBColorSpace);
/** Heroes that wait off stage for their next turn, and places beside the one on screen. */
const KEPT_HEROES = 3;
const KEPT_PLACES = 1;
/** How long a new place may keep the last picture up when there is another to use instead. */
const PATIENCE_MS = 1000;

/** Full speed while someone is here, then slower, then still. */
const BUSY_MS = 1500;
const CALM_MS = 6000;
const SLOW_FRAME_MS = 40;
const WIPE_MS = 420;
const DISSOLVE_MS = 260;
const TRAVEL_MS = 460;
const INSET_MS = 260;
/** A dragged hero stays turned for a moment after he is let go. */
const HOLD_MS = 1400;
const DRAG_PX = 4;

const { clamp, damp, lerp } = THREE.MathUtils;
const easeOut = (t: number) => 1 - (1 - t) ** 3;
const easeBoth = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const near = (v: number, to: number, step: number) =>
  Math.abs(to - v) <= step ? to : v + Math.sign(to - v) * step;
const wantsStill = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function lookKey(look: DeadlockSceneLook): string {
  if (look.kind === "mod") return `mod ${look.id}`;
  if (look.kind !== "with") return look.kind;
  const sorted = (ids: string[]) => [...new Set(ids)].sort();
  return JSON.stringify([sorted(look.on), sorted(look.off)]);
}
/** Two setups with the same key look the same on screen. */
export function setupKey(setup: Setup): string {
  const { view, hero, look, enemy, place, placeRev, instead, insteadRev, rev } = setup;
  const other = view.at === "eye" ? enemy : "";
  return JSON.stringify([
    view.at,
    hero,
    lookKey(look),
    other,
    place,
    placeRev,
    instead,
    insteadRev,
    rev,
  ]);
}

const COPY = /* glsl */ `
uniform sampler2D picture;
uniform float amount;
varying vec2 at;
void main() {
  gl_FragColor = vec4(texture2D(picture, at).rgb, amount);
}`;

export class Stage {
  /** Drawn frames so far. */
  frames = 0;
  /** Called after each drawn frame, for labels that follow a figure. */
  onFrame: (() => void) | null = null;
  /**
   * The graphics card let go of the picture (true) or it is back (false) and the
   * picture is drawn again, unless there is a `reason` why it can't be.
   */
  onLost: ((lost: boolean, reason?: unknown) => void) | null = null;

  private readonly gl: THREE.WebGLRenderer;
  private readonly bptc: boolean;
  private readonly scene = new THREE.Scene();
  private readonly cam = new THREE.PerspectiveCamera(40, 1, 0.1, 3000);
  private readonly sun = new THREE.DirectionalLight(0xffffff, 1);
  private readonly screen = new THREE.WebGLRenderTarget(4, 4, { samples: 4 });
  /** The last picture, which the next one is laid over. */
  private readonly before = new THREE.WebGLRenderTarget(4, 4, { depthBuffer: false });
  private readonly copy = overlay(COPY, { picture: { value: null }, amount: { value: 1 } });
  private readonly ink = new Ink(ACCENT);
  private readonly under: Record<Who, Under> = { hero: new Under(), enemy: new Under() };
  private readonly spot = new THREE.WebGLRenderTarget(1, 1, { count: 2 });
  private readonly pixel = new Uint8Array(4);

  /** Figures by what they are made of. The same hero may stand on both sides. */
  private readonly figures = new Map<string, Figure>();
  private readonly places = new Map<string, Place>();
  private readonly coming = new Map<string, Promise<unknown>>();
  /** Places that could not be had, so that each change of hero does not try them again. */
  private readonly failed = new Set<string>();
  /** What the latest call asked for, which may be ready before the rest of it. */
  private wanted = new Set<string>();
  private readonly cast: Cast = { hero: null, enemy: null };
  private shown: Shown | null = null;
  private turn = 0;
  private asked = "";
  private latest: Promise<void> = Promise.resolve();
  private setup: Setup | null = null;

  private readonly wipes: Wipe[] = [];
  private readonly now: Shot = { pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 40 };
  private from: Shot | null = null;
  private moved = 1;
  private dissolve = 0;
  private camera: Camera = { fov: 90 };
  private close = false;
  private zoomed = 1;
  private width = 1;
  private height = 1;
  /** What a panel covers at the left, in pixels: now, before and soon. */
  private inset = 0;
  private insetFrom = 0;
  private insetTo = 0;
  private insetAt = 1;

  private hover: Who | null = null;
  private edgeFor: Who = "hero";
  private edgeOn = 0;
  private drag: { x: number; from: number; moved: boolean } | null = null;
  private turned = 0;
  private letGo = 0;
  /** The soft dark under the feet follows the pose now and then. */
  private darkIn = 0;

  private active = true;
  private lost = false;
  /** Counts up when everything made so far is worthless. */
  private life = 0;
  /** What calls wait for from when the graphics card let go until it is back. */
  private again: { work: Promise<void>; done: () => void; fail: (reason: unknown) => void } | null =
    null;
  private gone = false;
  private seen = 0;
  private last = 0;
  private pace = 1;
  private frame = 0;
  private timer = 0;

  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly source: SceneSource,
  ) {
    this.gl = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      depth: false,
      powerPreference: "low-power",
    });
    const { extensions } = this.gl;
    this.bptc =
      extensions.has("EXT_texture_compression_bptc") &&
      extensions.has("EXT_texture_compression_rgtc");
    this.gl.setPixelRatio(Math.min(2, devicePixelRatio));
    this.gl.shadowMap.enabled = true;
    this.gl.shadowMap.type = THREE.PCFShadowMap;
    this.gl.shadowMap.autoUpdate = false;
    this.gl.autoClear = false;
    this.scene.matrixWorldAutoUpdate = false;
    this.scene.add(this.sun, this.sun.target);
    this.cam.layers.enable(ACTORS);
    this.sun.layers.enableAll();
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.setScalar(2048);
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.006;
    this.sun.shadow.radius = 2.5;
    ground.tUnder.value = BOTH.map((who) => this.under[who].texture);
    canvas.addEventListener("webglcontextlost", this.whenLost);
    canvas.addEventListener("webglcontextrestored", this.whenBack);
    canvas.addEventListener("pointerdown", this.whenDown);
    canvas.addEventListener("pointermove", this.whenMoved);
    canvas.addEventListener("pointerup", this.whenUp);
    canvas.addEventListener("pointercancel", this.whenUp);
    canvas.addEventListener("click", this.whenClicked, true);
    document.addEventListener("visibilitychange", this.whenShown);
  }

  /**
   * Resolves once this setup is on screen; rejects with the reason when it can't
   * be drawn. A call that a later one overtakes ends the way the later one does,
   * and one that finds the graphics card gone waits until it is back.
   */
  show(setup: Setup): Promise<void> {
    if (this.lost) {
      this.setup = setup;
      return this.latest;
    }
    const key = setupKey(setup);
    if (key === this.asked) return this.latest;
    this.asked = key;
    this.setup = setup;
    const mine = ++this.turn;
    const work = this.bring(setup, mine);
    this.latest = work;
    work.catch(() => {
      // The next call for the same setup tries again.
      if (mine === this.turn) this.asked = "";
    });
    return work;
  }

  private async bring(setup: Setup, mine: number): Promise<void> {
    const { view, hero, look, enemy, rev } = setup;
    const late = () => mine !== this.turn;
    const keys = {
      hero: `hero ${hero} ${lookKey(look)} ${rev}`,
      enemy: view.at === "eye" ? `enemy ${enemy} profile ${rev}` : "",
    };
    const { now, later } = this.placeFor(setup);
    this.wanted = new Set([keys.hero, keys.enemy, `${setup.place} ${setup.placeRev ?? rev}`]);
    try {
      const [{ placeId, place }, own, other] = await Promise.all([
        now,
        this.fetchHero(keys.hero, hero, look),
        // Your own view is still worth seeing when the other hero can't be read.
        view.at === "eye" ? this.fetchHero(keys.enemy, enemy, PROFILE).catch(() => null) : null,
      ]);
      if (this.gone) return;
      if (late()) return this.latest;
      this.change({ setup, placeId, place, keys }, { hero: own, enemy: other });
    } catch (reason) {
      if (this.gone) return;
      if (late()) return this.latest;
      throw reason;
    }
    later?.then(
      (place) => {
        if (late() || this.gone || this.lost || !this.shown || this.shown.place === place) return;
        this.change({ ...this.shown, placeId: setup.place, place }, { ...this.cast });
      },
      () => {},
    );
  }

  /** The place to draw now, and the one asked for when that may come after it. */
  private placeFor({
    view,
    place: id,
    instead,
    rev,
    placeRev = String(rev),
    insteadRev = String(rev),
  }: Setup): {
    now: Promise<{ placeId: string; place: Place }>;
    later?: Promise<Place>;
  } {
    // The heroes are worth seeing without a place.
    const only = async (placeId: string, place: Place | Promise<Place>) => ({
      placeId,
      place: await orPlain(place),
    });
    const key = `${id} ${placeRev}`;
    const { shown, life } = this;
    if (this.places.has(key)) return { now: only(id, this.fetchPlace(id, placeRev)) };
    const other = instead !== id && instead;
    // Without these formats a second place takes several times the memory.
    if (other && (!this.bptc || this.failed.has(key)))
      return { now: only(other, this.fetchPlace(other, insteadRev)) };
    const later = this.fetchPlace(id, placeRev);
    later.catch(() => {
      if (life === this.life) this.failed.add(key);
    });
    // An installed mod leaves the place as it is nearly always, so nobody waits for it.
    if (shown?.placeId === id) return { now: only(id, shown.place), later };
    if (!other) return { now: only(id, later) };
    const waits = shown?.placeId === other && shown.setup.view.at === view.at ? 0 : PATIENCE_MS;
    const now = Promise.race([
      later.then((place) => ({ placeId: id, place })),
      new Promise<null>((done) => setTimeout(done, waits, null)),
    ])
      .catch(() => null)
      .then((ready) => ready ?? only(other, this.fetchPlace(other, insteadRev)));
    return { now, later };
  }

  /** Follows the setting while its slider moves, so nothing is read or made here. */
  setCamera(camera: Camera): void {
    if (camera.fov === this.camera.fov && (camera.aspect ?? 0) === (this.camera.aspect ?? 0))
      return;
    this.camera = { ...camera };
    if (this.shown?.setup.view.at === "eye" && this.moved >= 1) this.jump();
    this.wake();
  }

  /** Nearer to the enemy in your own view, while what is drawn over him is being set. */
  setClose(close: boolean): void {
    if (close === this.close) return;
    this.close = close;
    if (this.shown?.setup.view.at === "eye") this.travel();
    this.wake();
  }

  /** Room at the left that a panel covers, in CSS pixels. */
  setInset(px: number): void {
    if (px === this.insetTo) return;
    this.insetFrom = this.inset;
    this.insetTo = px;
    this.insetAt = this.shown && !wantsStill() ? 0 : 1;
    if (this.insetAt) {
      this.inset = px;
      if (this.shown) this.jump();
    }
    this.wake();
  }

  resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.gl.setSize(this.width, this.height, false);
    const ratio = this.gl.getPixelRatio();
    const w = Math.round(this.width * ratio);
    const h = Math.round(this.height * ratio);
    this.screen.setSize(w, h);
    this.before.dispose();
    this.dissolve = 0;
    this.ink.resize(w, h);
    if (!this.shown) return;
    if (this.moved >= 1) this.jump();
    // Its old picture went with the old size, and nothing may be due to be drawn.
    if (!this.lost) {
      this.step(0);
      this.draw();
      this.onFrame?.();
    }
    this.wake();
  }

  /** Home is on screen and the window can be seen. */
  setActive(active: boolean): void {
    if (active === this.active) return;
    this.active = active;
    if (active) this.wake();
    else this.pause();
  }

  /** A quiet line around whatever the pointer is on. */
  setHover(hit: Hit): void {
    const on = hit === "hero" || hit === "enemy" ? hit : null;
    if (on === this.hover) return;
    this.hover = on;
    if (on) this.edgeFor = on;
    this.wake();
  }

  hit(x: number, y: number): Hit {
    const { shown } = this;
    if (!shown || this.lost || x < this.inset || x > this.width || y < 0 || y > this.height)
      return null;
    this.aim();
    const px = (x / this.width) * 2 - 1;
    const py = 1 - (y / this.height) * 2;
    RAY.origin.copy(this.cam.position);
    RAY.direction.set(px, py, 0.5).unproject(this.cam).sub(RAY.origin).normalize();
    const close = BOTH.some((who) => {
      const figure = this.cast[who];
      const at = figure?.root.position;
      if (!figure || !at) return false;
      const radius = Math.max(figure.width / 2, 0.45) + 0.3;
      return nearFigure(RAY, [at.x, at.y, at.z], radius, figure.height);
    });
    if (!close) return "place";
    // This very pixel, drawn alone, says who it shows.
    const matrix = this.cam.projectionMatrix;
    PROJECTION.copy(matrix);
    const e = matrix.elements;
    for (const [row, size, at] of [
      [0, this.width, px],
      [1, this.height, py],
    ] as const) {
      for (let c = 0; c < 4; c++) {
        const i = c * 4 + row;
        e[i] = size * ((e[i] ?? 0) - at * (e[c * 4 + 3] ?? 0));
      }
    }
    picking.value = true;
    this.drawLines(this.spot);
    picking.value = false;
    matrix.copy(PROJECTION);
    this.gl.readRenderTargetPixels(this.spot, 0, 0, 1, 1, this.pixel, undefined, 1);
    this.gl.setRenderTarget(null);
    const who = this.pixel[0];
    return who === NUMBER.hero ? "hero" : who === NUMBER.enemy ? "enemy" : "place";
  }

  /** How much larger `setClose` makes what stands in your own view, in the frame drawn last. */
  get zoom(): number {
    return this.zoomed;
  }

  /** Just over a figure's head, in CSS pixels, and how large one metre is there. */
  head(who: Who): { x: number; y: number; scale: number } | null {
    const figure = this.cast[who];
    if (!figure || !this.shown) return null;
    figure.crown(AT);
    const depth = -VIEW.copy(AT).applyMatrix4(this.cam.matrixWorldInverse).z;
    if (depth <= this.cam.near) return null;
    AT.project(this.cam);
    return {
      x: ((AT.x + 1) / 2) * this.width,
      y: ((1 - AT.y) / 2) * this.height,
      scale: ((this.cam.projectionMatrix.elements[5] ?? 1) * this.height) / (2 * depth),
    };
  }

  wake(): void {
    this.seen = performance.now();
    this.run();
  }

  dispose(): void {
    if (this.gone) return;
    this.gone = true;
    this.life++;
    this.turn++;
    this.again?.done();
    this.pause();
    const { canvas } = this;
    canvas.removeEventListener("webglcontextlost", this.whenLost);
    canvas.removeEventListener("webglcontextrestored", this.whenBack);
    canvas.removeEventListener("pointerdown", this.whenDown);
    canvas.removeEventListener("pointermove", this.whenMoved);
    canvas.removeEventListener("pointerup", this.whenUp);
    canvas.removeEventListener("pointercancel", this.whenUp);
    canvas.removeEventListener("click", this.whenClicked, true);
    document.removeEventListener("visibilitychange", this.whenShown);
    this.clear();
    this.disposeTargets();
    this.copy.material.dispose();
    this.gl.dispose();
    this.gl.forceContextLoss();
  }

  private clear() {
    for (const figure of this.figures.values()) figure.dispose();
    for (const place of this.places.values()) place.dispose();
    this.shown?.place.dispose();
    this.figures.clear();
    this.places.clear();
    this.wipes.length = 0;
    this.cast.hero = this.cast.enemy = null;
    this.shown = null;
    this.dissolve = 0;
  }
  private disposeTargets() {
    for (const target of [this.screen, this.before, this.spot]) target.dispose();
    this.ink.dispose();
    for (const who of BOTH) this.under[who].dispose();
    this.sun.dispose();
    this.sun.shadow.map = null;
  }

  private readonly whenLost = () => {
    this.lost = true;
    this.pause();
    // Pictures and shapes were only on the graphics card, so all of it is read again later.
    this.life++;
    this.turn++;
    this.asked = "";
    this.coming.clear();
    if (!this.again) {
      let done = () => {};
      let fail = (_: unknown) => {};
      const work = new Promise<void>((yes, no) => {
        done = yes;
        fail = no;
      });
      work.catch(() => {});
      this.again = { work, done, fail };
    }
    this.latest = this.again.work;
    this.clear();
    this.disposeTargets();
    this.onLost?.(true);
  };
  private readonly whenBack = () => {
    this.lost = false;
    const { setup, again } = this;
    this.again = null;
    if (!setup || this.gone) return;
    this.show(setup).then(
      () => {
        again?.done();
        this.onLost?.(false);
      },
      (reason) => {
        again?.fail(reason);
        this.onLost?.(false, reason);
      },
    );
  };
  private readonly whenShown = () => {
    if (document.hidden) this.pause();
    else this.wake();
  };

  private readonly whenDown = (e: PointerEvent) => {
    if (e.button !== 0 || this.shown?.setup.view.at !== "hero") return;
    this.drag = { x: e.clientX, from: this.turned, moved: false };
  };
  private readonly whenMoved = (e: PointerEvent) => {
    this.wake();
    const { drag } = this;
    if (!drag) return;
    const dx = e.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) < DRAG_PX) return;
    if (!drag.moved) this.canvas.setPointerCapture?.(e.pointerId);
    drag.moved = true;
    // Once across the picture turns him around once.
    this.turned = drag.from + (dx / Math.max(320, this.width - this.inset)) * Math.PI * 2;
  };
  private readonly whenUp = () => {
    this.letGo = performance.now();
    if (this.drag && !this.drag.moved) this.drag = null;
    // The click that ends a drag still has to come.
    else if (this.drag) setTimeout(() => (this.drag = null));
  };
  /** Letting go of a dragged hero is not a click on him. */
  private readonly whenClicked = (e: MouseEvent) => {
    if (!this.drag?.moved) return;
    e.stopPropagation();
    e.preventDefault();
  };

  /** Work begun before the graphics card let go must not end up in the scene after it. */
  private check(life: number) {
    if (life !== this.life) throw new Error("The scene was closed.");
  }

  /** Two calls for one thing share the work. */
  private async once<T>(key: string, make: () => Promise<T>): Promise<T> {
    let work = this.coming.get(key) as Promise<T> | undefined;
    if (!work) {
      const { life } = this;
      work = make().finally(() => {
        if (life === this.life) this.coming.delete(key);
      });
      this.coming.set(key, work);
    }
    return work;
  }

  private async fetchHero(key: string, hero: string, look: DeadlockSceneLook): Promise<Figure> {
    let figure = this.figures.get(key);
    if (!figure) {
      figure = await this.once(key, async () => {
        const { life } = this;
        const bytes = await this.source.hero(hero, look);
        this.check(life);
        const made = new Figure(readPack(bytes, { bptc: this.bptc }));
        await this.upload(made.pictures());
        this.figures.set(key, made);
        this.tidy();
        return made;
      });
    }
    // The last one asked for is let go last.
    if (this.figures.delete(key)) this.figures.set(key, figure);
    return figure;
  }

  private async fetchPlace(id: string, rev: string): Promise<Place> {
    const key = `${id} ${rev}`;
    let place = this.places.get(key);
    if (!place) {
      place = await this.once(`place ${key}`, async () => {
        const { life } = this;
        const bytes = await this.source.place(id, PROFILE);
        this.check(life);
        const made = new Place(readPack(bytes, { bptc: this.bptc }));
        await this.upload(made.pictures());
        this.places.set(key, made);
        return made;
      });
    }
    if (this.places.delete(key)) this.places.set(key, place);
    return place;
  }

  /** Moves pictures to the graphics card a few at a time, so the scene keeps moving meanwhile. */
  private async upload(pictures: Iterable<THREE.Texture>) {
    const { life } = this;
    let since = performance.now();
    const pause = async () => {
      await new Promise((next) => setTimeout(next, this.shown ? 4 : 0));
      since = performance.now();
    };
    for (const picture of pictures) {
      for (const _ of unpack(picture)) {
        this.check(life);
        if (performance.now() - since > (this.shown ? 6 : 30)) await pause();
      }
      this.check(life);
      this.gl.initTexture(picture);
      if (this.shown && performance.now() - since > 6) await pause();
    }
    this.check(life);
  }

  /** Lets go of what has not been on stage for a while. */
  private tidy() {
    const used = new Set<unknown>([this.cast.hero, this.cast.enemy, this.shown?.place]);
    for (const wipe of this.wipes) used.add(wipe.from);
    const thin = <T extends { dispose(): void }>(kept: Map<string, T>, most: number) => {
      const idle = [...kept].filter(([key, item]) => !used.has(item) && !this.wanted.has(key));
      for (const [key, item] of idle.slice(0, Math.max(0, idle.length - most))) {
        kept.delete(key);
        item.dispose();
      }
    };
    thin(this.figures, KEPT_HEROES);
    thin(this.places, KEPT_PLACES);
  }

  /** Puts a finished setup on screen; everything it needs is here. */
  private change(next: Shown, cast: Cast) {
    const was = this.shown;
    const still = wantsStill();
    const moves = was !== null && was.setup.view.at === next.setup.view.at;
    const cut = !was || !moves || was.placeId !== next.placeId;
    if (was && cut && !still) this.keepPicture();
    this.finishWipes();
    this.shown = next;
    const { place, setup } = next;
    if (was?.place !== place) {
      for (const other of this.places.values()) if (other !== place) other.root.removeFromParent();
      was?.place.root.removeFromParent();
      this.scene.add(place.root);
    }
    const eye = setup.view.at === "eye";
    for (const who of BOTH) {
      const from = this.cast[who];
      const to = cast[who];
      this.cast[who] = to;
      if (to) {
        this.stand(who, to, place, eye);
        if (from !== to || cut) to.play(eye && who === "hero" ? "aim" : "idle", 0);
        // Another look of the same hero goes on breathing where the last one was.
        if (from && from !== to && !cut) to.seek(from.time);
        else if (from !== to && who === "enemy") to.seek(0.9);
        this.scene.add(to.root);
      }
      if (from && from !== to) {
        if (to && !cut && !still) this.wipe(who, from, to);
        else from.root.removeFromParent();
      }
    }
    if (cut) this.turned = 0;
    this.lightUp(place);
    if (cut) this.jump();
    else this.travel();
    this.darkIn = 0;
    this.compile();
    this.tidy();
    this.last = performance.now();
    this.scene.updateMatrixWorld();
    this.step(0);
    this.draw();
    this.frames++;
    this.onFrame?.();
    this.wake();
  }

  private spotOf(who: Who, place: Place, eye: boolean): Spot {
    const { hero, duel } = place;
    if (eye && duel) return duel[who];
    if (!eye || who === "enemy") return hero;
    // A place without room for two is seen from its own camera, and the enemy has the only spot.
    const [x, y, z] = hero.pos;
    const [cx, , cz] = place.camera.pos;
    const yaw = Math.atan2(x - cx, z - cz);
    const [sin, cos] = [Math.sin(yaw), Math.cos(yaw)];
    return { pos: [cx + sin * 2.4 + cos * 0.82, y, cz + cos * 2.4 - sin * 0.82], yaw };
  }

  private stand(who: Who, figure: Figure, place: Place, eye: boolean) {
    figure.cut(0, 0);
    figure.turn = who === "hero" ? this.turned : 0;
    figure.place(this.spotOf(who, place, eye), (x, z, about) => place.heightAt(x, z, about));
    const { ambient } = place;
    figure.light(eye && who === "hero" ? ambient.duel : ambient[who], 1, NUMBER[who]);
    figure.setLayer(ACTORS, ALONE[who]);
  }

  private lightUp(place: Place) {
    keyLight.uKeyDir.value.copy(place.sun.dir);
    keyLight.uKeyColor.value.copy(place.sun.color);
    keyLight.uExposure.value = place.exposure;
    // Warm, over the viewer's left shoulder, and weaker where a figure is seen from behind.
    const eye = this.shown?.setup.view.at === "eye";
    const [x, , z] = eye ? this.shot().pos.toArray() : place.camera.pos;
    const [hx, , hz] = this.spotOf("hero", place, eye).pos;
    const { uFrontDir, uFrontColor, uBackDir, uBackColor } = keyLight;
    uFrontDir.value.set(x - hx, 0, z - hz).normalize();
    const edge = rimOf(eye ? place.ambient.duel : place.ambient.hero, uFrontDir.value);
    this.ink.rim(edge);
    uBackDir.value.copy(uFrontDir.value).negate().applyAxisAngle(UP, -0.5).setY(0.45).normalize();
    uBackColor.value.copy(edge).multiplyScalar(eye ? 0.4 : 1.2);
    uFrontDir.value.applyAxisAngle(UP, -0.5).setY(0.55).normalize();
    uFrontColor.value.setRGB(1, 0.86, 0.7).multiplyScalar(eye ? 0.7 : 2.2);
    const here = BOTH.flatMap((who) => {
      const figure = this.cast[who];
      return figure ? [{ at: figure.root.position, reach: figure.height * 0.75 + 0.6 }] : [];
    });
    const middle = new THREE.Vector3();
    for (const { at } of here) middle.add(at);
    middle.divideScalar(Math.max(1, here.length));
    middle.y += 0.9;
    const reach = Math.max(2, ...here.map(({ at, reach }) => at.distanceTo(middle) + reach));
    this.sun.target.position.copy(middle);
    this.sun.position.copy(middle).addScaledVector(place.sun.dir, 30);
    const { camera } = this.sun.shadow;
    Object.assign(camera, { left: -reach, right: reach, top: reach, bottom: -reach });
    Object.assign(camera, { near: 1, far: 60 });
    camera.updateProjectionMatrix();
  }

  private wipe(who: Who, from: Figure, to: Figure) {
    const base = to.root.position.y;
    const high = base + Math.max(from.height, to.height) * 1.12 + 0.1;
    this.wipes.push({ who, from, low: base - 0.05, high, t: 0 });
  }
  /** Returns whether it is over. */
  private stepWipe(wipe: Wipe, dt: number): boolean {
    const { who, from, low, high } = wipe;
    wipe.t = Math.min(1, wipe.t + (dt * 1000) / WIPE_MS);
    const y = low + easeOut(wipe.t) * (high - low);
    const done = wipe.t >= 1;
    this.cast[who]?.cut(y, done ? 0 : 1);
    from.cut(y, done ? 0 : -1);
    if (done) from.root.removeFromParent();
    return done;
  }
  private finishWipes() {
    for (const wipe of this.wipes.splice(0)) this.stepWipe(wipe, 10);
  }

  /** Where the camera belongs now. */
  private shot(): Shot {
    const { shown, cast } = this;
    const own = cast.hero;
    if (!shown || !own) return this.now;
    const { place } = shown;
    const wide = this.window.across / this.height;
    if (shown.setup.view.at === "hero") {
      const [x, , z] = place.hero.pos;
      const spot = { pos: [x, own.floor, z] as THREE.Vector3Tuple, yaw: place.hero.yaw };
      return heroShot(place.camera, spot, own, wide);
    }
    const enemy = this.spotOf("enemy", place, true);
    // The crosshair rests on the enemy's chest, and his bar stays clear of it.
    const aim = new THREE.Vector3(...enemy.pos);
    aim.y += (cast.enemy?.height ?? 1.8) * 0.68;
    const shot = shoulderShot(this.spotOf("hero", place, true), own, aim, this.camera.fov);
    shot.fov = this.lens(place);
    return this.close ? closeShot(shot) : shot;
  }
  /** The lens of your own view, before anything looks closer. */
  private lens(place: Place): number {
    const fov = verticalFov(this.camera.fov);
    // Past the place's own view there may be nothing to see.
    return place.duel ? fov : Math.min(fov, place.camera.fov * 1.2);
  }
  private travel() {
    const { pos, look, fov } = this.now;
    this.from = { pos: pos.clone(), look: look.clone(), fov };
    this.moved = 0;
    if (wantsStill()) this.jump();
  }
  private jump() {
    const to = this.shot();
    if (to !== this.now) between(to, to, 0, this.now);
    this.moved = 1;
  }

  /** What is on screen stays there and gives way to the next picture. */
  private keepPicture() {
    const { screen, before } = this;
    if (before.width !== screen.width || before.height !== screen.height)
      before.setSize(screen.width, screen.height);
    this.lay(screen.texture, 1, before);
    this.dissolve = 1;
  }
  private lay(picture: THREE.Texture, amount: number, onto: THREE.WebGLRenderTarget | null) {
    const { uniforms } = this.copy.material;
    if (uniforms.picture) uniforms.picture.value = picture;
    if (uniforms.amount) uniforms.amount.value = amount;
    this.gl.setRenderTarget(onto);
    this.gl.render(this.copy, flatCamera);
  }

  private compile() {
    if (this.lost) return;
    this.gl.setRenderTarget(this.screen);
    this.gl.compile(this.scene, this.cam);
    this.gl.setRenderTarget(null);
  }

  private get busy(): boolean {
    return (
      this.moved < 1 ||
      this.insetAt < 1 ||
      this.dissolve > 0 ||
      this.wipes.length > 0 ||
      this.turned !== 0 ||
      this.edgeOn !== (this.hover ? 1 : 0)
    );
  }

  private run() {
    if (this.frame || !this.shown || !this.active || this.lost || this.gone || document.hidden)
      return;
    clearTimeout(this.timer);
    this.timer = 0;
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }
  private pause() {
    cancelAnimationFrame(this.frame);
    clearTimeout(this.timer);
    this.frame = this.timer = 0;
  }

  private readonly tick = (time: number) => {
    this.frame = 0;
    const { busy } = this;
    const idle = busy ? 0 : performance.now() - this.seen;
    const dt = Math.min(0.1, Math.max(0, time - this.last) / 1000);
    this.last = time;
    const still = wantsStill();
    // Breathing slows to a stop when nobody is around, and picks up again just as gently.
    this.pace = still && !busy ? 0 : near(this.pace, idle > CALM_MS ? 0 : 1, dt / 1.6);
    this.step(dt);
    this.draw();
    this.frames++;
    this.onFrame?.();
    if (this.pace === 0 && idle > (still ? 400 : CALM_MS)) return;
    if (idle > BUSY_MS) {
      this.timer = window.setTimeout(() => {
        this.timer = 0;
        if (!this.frame) this.frame = requestAnimationFrame(this.tick);
      }, SLOW_FRAME_MS - 12);
    } else this.frame = requestAnimationFrame(this.tick);
  };

  private step(dt: number) {
    const ms = dt * 1000;
    const live = dt * this.pace;
    const still = wantsStill();
    this.cast.hero?.update(live);
    this.cast.enemy?.update(live);
    for (const { from } of this.wipes) from.update(live);
    for (let i = this.wipes.length - 1; i >= 0; i--) {
      const wipe = this.wipes[i];
      if (wipe && this.stepWipe(wipe, dt)) this.wipes.splice(i, 1);
    }
    if (this.insetAt < 1) {
      this.insetAt = Math.min(1, this.insetAt + ms / INSET_MS);
      this.inset = lerp(this.insetFrom, this.insetTo, easeOut(this.insetAt));
      if (this.moved >= 1) this.jump();
    }
    if (this.moved < 1 && this.from) {
      this.moved = Math.min(1, this.moved + ms / TRAVEL_MS);
      between(this.from, this.shot(), easeBoth(this.moved), this.now);
    }
    this.dissolve = near(this.dissolve, 0, ms / DISSOLVE_MS);
    this.edgeOn = near(this.edgeOn, this.hover ? 1 : 0, still ? 1 : ms / 110);
    if (!this.drag && this.turned && performance.now() - this.letGo > HOLD_MS) {
      // Back the shorter way around.
      this.turned = Math.atan2(Math.sin(this.turned), Math.cos(this.turned));
      this.turned = still ? 0 : damp(this.turned, 0, 5, dt);
      if (Math.abs(this.turned) < 0.003) this.turned = 0;
    }
    if (this.cast.hero) this.cast.hero.turn = this.turned;
    for (const { who, from } of this.wipes) if (who === "hero") from.turn = this.turned;
  }

  /** The part of the canvas the picture is composed for; what is left of it lies under a panel. */
  private get window(): { left: number; across: number } {
    const left = clamp(this.inset, 0, this.width - 1);
    return { left, across: this.width - left };
  }

  private aim() {
    const { cam, width, height, now } = this;
    const { left, across } = this.window;
    cam.fov = now.fov;
    cam.aspect = across / height;
    cam.setViewOffset(across, height, -left, 0, width, height);
    cam.position.copy(now.pos);
    cam.lookAt(now.look);
    cam.updateProjectionMatrix();
    this.zoomed = 1;
    if (this.shown?.setup.view.at === "eye") {
      this.zoomed = zoomOf(this.lens(this.shown.place), now.fov);
      narrow(cam.projectionMatrix, squeeze(this.camera.aspect), left / width);
      cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    }
    cam.updateMatrixWorld();
  }

  private drawLines(target: THREE.WebGLRenderTarget) {
    const { gl, scene, cam } = this;
    const { mask } = cam.layers;
    const dressed = this.present();
    for (const figure of dressed) figure.inked(true);
    cam.layers.set(ACTORS);
    gl.setRenderTarget(target);
    gl.setClearColor(0, 0);
    gl.clear();
    gl.render(scene, cam);
    cam.layers.mask = mask;
    for (const figure of dressed) figure.inked(false);
  }
  private present(): Figure[] {
    const all = [this.cast.hero, this.cast.enemy, ...this.wipes.map(({ from }) => from)];
    return all.filter((figure) => figure !== null);
  }

  /** The soft dark under each figure, and where it lies. */
  private darken() {
    for (const [i, who] of BOTH.entries()) {
      const figure = this.cast[who];
      const at = ground.uUnder.value[i];
      if (!at) continue;
      if (!figure) {
        at.set(0, 0, 0, 0);
        continue;
      }
      const on = GROUND.copy(figure.root.position).setY(figure.floor);
      const under = this.under[who];
      under.draw(this.gl, this.scene, on, ALONE[who]);
      at.set(on.x, on.z, under.reach, on.y);
    }
  }

  private draw() {
    const { gl, scene, cam, screen, shown } = this;
    if (!shown || this.lost) return;
    this.aim();
    scene.updateMatrixWorld();
    if (this.busy || this.darkIn-- <= 0) {
      this.darkIn = 12;
      this.darken();
    }
    gl.shadowMap.needsUpdate = true;
    gl.setRenderTarget(screen);
    gl.setClearColor(BACK, 1);
    gl.clear();
    gl.render(scene, cam);
    this.drawLines(this.ink.target);
    gl.setRenderTarget(screen);
    this.ink.draw(gl, cam, NUMBER[this.edgeFor], this.edgeOn);
    gl.setRenderTarget(null);
    if (this.dissolve > 0) this.lay(this.before.texture, easeBoth(this.dissolve), screen);
    this.lay(screen.texture, 1, null);
  }
}

/** Light edges take the colour of the light behind a figure, and are as bright everywhere. */
export function rimOf(ambient: AmbientCube, toViewer: THREE.Vector3): THREE.Color {
  const sum = new THREE.Color(0, 0, 0);
  for (const [i, side] of ambient.entries()) {
    const sign = i % 2 ? -1 : 1;
    const behind = -sign * toViewer.getComponent(i >> 1);
    const share = Math.max(0, behind) + (i === 2 ? 0.4 : 0.05);
    sum.add(new THREE.Color().setRGB(side[0] * share, side[1] * share, side[2] * share));
  }
  const bright = 0.2126 * sum.r + 0.7152 * sum.g + 0.0722 * sum.b;
  if (!(bright > 0)) return new THREE.Color(0.75, 0.75, 0.75);
  sum.multiplyScalar(0.55 / bright);
  // Shown as it is, so the picture's own curve is applied here.
  const shown = [sum.r, sum.g, sum.b].map((c) => Math.min(1, Math.max(0, c)) ** (1 / 2.2));
  return new THREE.Color().fromArray(shown);
}

/** Draws everything `by` as wide, around the middle of a picture that lies `off` its canvas's middle. */
export function narrow(projection: THREE.Matrix4, by: number, off: number): void {
  if (by === 1) return;
  const e = projection.elements;
  for (let c = 0; c < 4; c++) {
    const i = c * 4;
    e[i] = (e[i] ?? 0) * by + off * (1 - by) * (e[i + 3] ?? 0);
  }
}

const UP = new THREE.Vector3(0, 1, 0);
const AT = new THREE.Vector3();
const GROUND = new THREE.Vector3();
const VIEW = new THREE.Vector3();
const RAY = new THREE.Ray();
const PROJECTION = new THREE.Matrix4();
