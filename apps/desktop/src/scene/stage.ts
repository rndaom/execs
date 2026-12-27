import * as THREE from "three";
import type { SceneLook as Look } from "../lib/bridge";
import { BUILDINGS } from "./buildings";
import { Actor, type Arms, castUniforms, type Stance } from "./cast";
import { readPack } from "./pack";
import { type AmbientCube, Place, QUALITY, type Quality, type Setting, type Spot } from "./yard";

export const CLASS_IDS = [
  "scout",
  "soldier",
  "pyro",
  "demoman",
  "heavy",
  "engineer",
  "medic",
  "sniper",
  "spy",
] as const;
export type ClassId = (typeof CLASS_IDS)[number];
/** What a class's close-up is about: how it looks, its weapon, or what it builds. */
export type Page = "looks" | "weapon" | "buildings";
export type View = { at: "team" } | { at: "class"; cls: ClassId; page?: Page } | { at: "eye" };
/** What the pointer is on: a class, the weapon in hand, or the place itself. */
export type Hit = ClassId | "gun" | "place" | null;
export type Level = "stock" | "low" | "medium" | "high" | "ultra";
/** `item` null is what the class holds by itself. A new `rev` means the files changed. */
export type Worn = { item: number | null; look: Look; rev: number };
export type Hands = { cls: ClassId } & Worn;
export type Setup = {
  /** Places by id: the line-up's and your own view's. */
  team: string;
  eye: string;
  worn: Record<ClassId, Worn>;
  hands: Hands;
};
/** Where the stage gets its packs. A failure carries one short sentence. */
export interface SceneSource {
  character(cls: ClassId, item: number | null, look: Look): Promise<ArrayBuffer>;
  hands(cls: ClassId, item: number | null, look: Look): Promise<ArrayBuffer>;
  prop(model: string, look: Look): Promise<ArrayBuffer>;
  place(id: string): Promise<ArrayBuffer>;
}
/** The HUD's space for its picture of you, and the camera it asks for. */
export type Portrait = {
  x: number;
  y: number;
  w: number;
  h: number;
  camera?: { fov: number; angles: number[]; origin: number[] };
};

/** How the weapon in your own view is held. */
export type Gun = {
  fov: number;
  minimized: boolean;
  left: boolean;
  shown: boolean;
  /** Seen through, where the HUD in use has a mask for it. */
  clear?: boolean;
};

type Shot = { pos: THREE.Vector3; look: THREE.Vector3; fov: number; shift: number };
type Side = "team" | "eye";
const sideOf = (view: View): Side => (view.at === "eye" ? "eye" : "team");
const pageOf = (view: View): Page | null => (view.at === "class" ? (view.page ?? "looks") : null);
const sameView = (a: View, b: View) =>
  a.at === b.at &&
  pageOf(a) === pageOf(b) &&
  (a.at !== "class" || b.at !== "class" || a.cls === b.cls);
/** Something the Engineer built; `going` fades it out before it is let go. */
type Model = (typeof BUILDINGS)[number]["model"];
type Building = { model: Model; actor: Actor; going: boolean };
type Figure = { cls: ClassId; worn: Worn; actor: Actor };
/** One look rising over another: the whole figure, or only what it holds. */
type Wipe = {
  figure: Figure;
  from: Actor;
  part: "all" | "arms";
  arms: Arms;
  low: number;
  high: number;
  t: number;
  ms: number;
  /** Nobody keeps `from`, so it is let go at the end. */
  last?: boolean;
};

const WORLD = 0;
const ACTORS = 1;
const HAND = 2;
const PORTRAIT = 3;
const STILL = 4;
const ORANGE = new THREE.Vector3(0.851, 0.518, 0.286);
const INCH = 0.0254;
/** The line-up always looks its best; the graphics level shows in your own view. */
const LINEUP: Quality = { ...QUALITY.high, props: 3, grass: 2 };
const ROUGH = {
  low: { ...QUALITY.low, samples: 0 },
  medium: { ...QUALITY.medium, samples: 0 },
  high: { ...QUALITY.high, samples: 0 },
  ultra: { ...QUALITY.ultra, samples: 0 },
};
const KEPT_FIGURES = 4;
const KEPT_HANDS = 3;
const KEPT_ARMS = 3;

/** Full speed while someone is here, then slower, then still. */
const BUSY_MS = 1500;
const CALM_MS = 6000;
const SLOW_FRAME_MS = 40;
/** How long your own view takes to make room for a panel. */
const INSET_MS = 260;

const easeOut = (t: number) => 1 - (1 - t) ** 3;
const easeBoth = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const near = (v: number, to: number, step: number) =>
  Math.abs(to - v) <= step ? to : v + Math.sign(to - v) * step;
/** The game counts its field of view across a 4:3 screen. */
const vertical = (fov: number) =>
  2 * THREE.MathUtils.radToDeg(Math.atan(Math.tan(THREE.MathUtils.degToRad(fov) / 2) * 0.75));
const wantsStill = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const asSet = (ids: string[]) => [...new Set(ids)].sort();
function lookKey(look: Look): string {
  if (look.kind === "with") return JSON.stringify(["with", asSet(look.on), asSet(look.off)]);
  return look.kind === "profile" || look.kind === "stock" ? look.kind : JSON.stringify(look);
}
const bodyKey = (cls: ClassId, worn: Worn) => `${cls} ${worn.rev} ${lookKey(worn.look)}`;
export const sameWorn = (a: Worn, b: Worn) =>
  a.item === b.item && a.rev === b.rev && lookKey(a.look) === lookKey(b.look);

type Standing = { x: number; z: number; radius: number };

/**
 * Who stands in the way of `subject`, or so close to the way that they would
 * crowd the picture. `camera` looks at the subject; distances are metres.
 */
export function blockers(
  camera: { x: number; z: number },
  subject: Standing,
  others: Standing[],
): number[] {
  const dx = subject.x - camera.x;
  const dz = subject.z - camera.z;
  const length = Math.hypot(dx, dz) || 1;
  return others.flatMap((other, i) => {
    const x = other.x - camera.x;
    const z = other.z - camera.z;
    const along = (x * dx + z * dz) / length;
    const aside = Math.abs(x * dz - z * dx) / length;
    // Behind the camera or behind the subject, nobody is in the way.
    if (along < -other.radius || along > length + subject.radius * 0.5) return [];
    // The way is as wide as the subject at the subject and narrows toward the camera.
    const way = subject.radius * THREE.MathUtils.clamp(along / length, 0, 1) + 0.15;
    return aside < way + other.radius ? [i] : [];
  });
}

/** Figures whose upright cylinder the pointer's ray passes, nearest first. */
export function underRay(
  origin: THREE.Vector3,
  direction: THREE.Vector3,
  others: (Standing & { y: number; height: number })[],
): number[] {
  const flat = direction.x ** 2 + direction.z ** 2;
  if (flat < 1e-9) return [];
  return others
    .flatMap((o, index) => {
      const x = o.x - origin.x;
      const z = o.z - origin.z;
      const t = (x * direction.x + z * direction.z) / flat;
      if (t <= 0) return [];
      const aside = Math.hypot(origin.x + direction.x * t - o.x, origin.z + direction.z * t - o.z);
      const y = origin.y + direction.y * t;
      return aside < o.radius && y > o.y - 0.3 && y < o.y + o.height ? [{ index, t }] : [];
    })
    .sort((a, b) => a.t - b.t)
    .map(({ index }) => index);
}

/** Figures that a weapon, given as its parts' two ends, is seen against. */
export function behind(
  camera: THREE.Vector3,
  weapon: [THREE.Vector3, THREE.Vector3][],
  others: (Standing & { y: number; height: number })[],
): Set<number> {
  const found = new Set<number>();
  for (const [from, to] of weapon)
    for (let i = 0; i <= 8; i++) {
      const point = from.clone().lerp(to, i / 8);
      // On from the weapon: whoever is in front of it is judged by `blockers`.
      for (const index of underRay(point, point.clone().sub(camera), others)) found.add(index);
    }
  return found;
}

/** How high, how far to the side and how far forward a figure and its weapon go, in metres. */
export type Extent = {
  top: number;
  reach: number;
  near: number;
  /** Where a weapon that points to the left ends. */
  left?: { reach: number; near: number };
};

/** Where the close-up camera stands for a figure, in metres: `eye` and `look` are heights. */
export function closeUp({ top, reach, near, left }: Extent, tall: number, wide: number) {
  const slope = Math.tan(THREE.MathUtils.degToRad(CLOSE_FOV / 2));
  // The top edge of the picture passes over a head that is nearer than the feet.
  const size = Math.max(tall, (top + 0.2) / (0.91 + slope * 3.8));
  const away = 3.8 * size * Math.max(1, 1.25 / wide);
  // A long weapon moves the view over, and then back, just enough to keep its end in the picture.
  const edge = slope * wide * 0.52;
  const over = THREE.MathUtils.clamp(reach - edge * (away - near), 0, 0.7);
  const back = THREE.MathUtils.clamp(near + (reach - over) / edge, away, away * 1.5);
  const view = { away: back, over, eye: 1.32, look: 0.91 * size };
  if (!left) return view;
  // To the left there is room as far as the list, and the figure's back must stay in the picture.
  const list = slope * wide * 0.5;
  const behind = Math.max(reach, 0.5);
  const both = (behind + left.reach + edge * Math.max(near, 0) + list * left.near) / (edge + list);
  view.away = THREE.MathUtils.clamp(both, away, away * 1.5);
  view.over = THREE.MathUtils.clamp(list * (view.away - left.near) - left.reach, -0.7, 0);
  return view;
}

/** Where the camera stands to show everything between `left` and `right` of the Engineer. */
export function wideShot(left: number, right: number, wide: number, most: number) {
  const slope = Math.tan(THREE.MathUtils.degToRad(CLOSE_FOV / 2));
  // The list covers the left of the picture.
  const away = (right - left) / (2 * slope * wide * 0.63) + 0.5;
  return { away: Math.min(away, most), over: (left + right) / 2, eye: 1.45, look: 0.95 };
}

/**
 * What the open close-up should make room for once `next` stands there. A look
 * that is only tried never narrows the picture, so going back and forth moves
 * the camera once; otherwise it narrows when that makes a real difference.
 */
export function roomFor(now: Extent, next: Extent, trying: boolean): Extent {
  const [before, after] = [now.left?.reach ?? 0, next.left?.reach ?? 0];
  const wider =
    next.top - now.top > 0.02 ||
    next.reach - now.reach > 0.02 ||
    next.near - now.near > 0.05 ||
    after - before > 0.02;
  const narrower =
    now.top - next.top > 0.08 || now.reach - next.reach > 0.15 || before - after > 0.15;
  if (trying && wider)
    return {
      top: Math.max(now.top, next.top),
      reach: Math.max(now.reach, next.reach),
      near: Math.max(now.near, next.near),
      left: after > before ? next.left : now.left,
    };
  return !trying && (wider || narrower) ? next : now;
}

/** Extra light from the viewer's side for whoever stands darker than the rest. */
export function fillFor(ambient: AmbientCube[], sunlit: boolean[]): number[] {
  const light = ambient.map((cube, i) => {
    const sum = cube.reduce((all, [r, g, b]) => all + 0.3 * r + 0.59 * g + 0.11 * b, 0);
    return sum / Math.max(1, cube.length) + (sunlit[i] === false ? 0 : 0.15);
  });
  const best = Math.max(...light, 1e-3);
  return light.map((l) => THREE.MathUtils.clamp((best / Math.max(l, 1e-3)) ** 0.7, 1, 2.2));
}

const SIZE: Record<ClassId, { radius: number; tall: number }> = {
  scout: { radius: 0.5, tall: 1.06 },
  soldier: { radius: 0.6, tall: 1.06 },
  pyro: { radius: 0.7, tall: 1 },
  demoman: { radius: 0.6, tall: 1.06 },
  heavy: { radius: 0.9, tall: 1.18 },
  engineer: { radius: 0.55, tall: 1 },
  medic: { radius: 0.6, tall: 1.06 },
  sniper: { radius: 0.6, tall: 1.06 },
  spy: { radius: 0.5, tall: 1.06 },
};
const CLOSE_FOV = 36;
/** Which side of the Engineer each building stands on, and how far in front of him. */
const SITES: Record<Model, { side: number; ahead: number }> = {
  "models/buildables/dispenser_lvl3_light.mdl": { side: -1, ahead: -0.35 },
  "models/buildables/sentry3.mdl": { side: 1, ahead: -0.35 },
  "models/buildables/teleporter_light.mdl": { side: 0, ahead: 1.5 },
};
/** How far they reach to his left and right in the untouched game. */
const BUILT = { left: -1.6, right: 2.15 };
const BESIDE = 0.42;
const HATS = new Set<ClassId>(["sniper", "soldier", "engineer"]);

function flat(fragment: string, uniforms: Record<string, THREE.IUniform>): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    uniforms,
    vertexShader:
      "varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: fragment,
  });
}
const VEIL = /* glsl */ `
uniform float amount;
varying vec2 at;
void main() {
  float thinner = mix(1.0, 0.45, smoothstep(0.2, 0.6, at.x));
  gl_FragColor = vec4(0.012, 0.010, 0.009, amount > 0.99 ? amount : amount * thinner);
}`;
const EDGE = /* glsl */ `
uniform sampler2D mask;
uniform vec2 width;
uniform float amount;
uniform vec3 color;
varying vec2 at;
void main() {
  float around = 0.0;
  for (int i = 0; i < 16; i++) {
    float turn = float(i) * 0.3927;
    vec2 d = vec2(cos(turn), sin(turn)) * width;
    around = max(around, max(texture2D(mask, at + d).r, texture2D(mask, at + d * 0.5).r));
  }
  float edge = around * (1.0 - texture2D(mask, at).r) * amount;
  if (edge < 0.004) discard;
  gl_FragColor = vec4(color, edge);
}`;
/** The place without the weapon, laid back over the picture as strongly as the HUD's mask says. */
const CLEAR = /* glsl */ `
uniform sampler2D picture;
uniform sampler2D mask;
uniform float left;
varying vec2 at;
void main() {
  vec2 inside = vec2((at.x - left) / (1.0 - left), at.y);
  gl_FragColor = vec4(texture2D(picture, at).rgb, inside.x < 0.0 ? 0.0 : texture2D(mask, inside).a);
}`;
const COPY = /* glsl */ `
uniform sampler2D picture;
varying vec2 at;
void main() {
  gl_FragColor = texture2D(picture, at);
}`;
const QUAD = new THREE.PlaneGeometry(2, 2);

export class Stage {
  /** Drawn frames so far. */
  frames = 0;
  /** Called after each drawn frame, to move labels along. */
  onFrame: (() => void) | null = null;
  /** The graphics card let go of the picture (true) or it is back and drawn again (false). */
  onLost: ((lost: boolean) => void) | null = null;

  private readonly gl: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly cam = new THREE.PerspectiveCamera(40, 1, 0.05, 2000);
  private readonly handCam = new THREE.PerspectiveCamera(42, 1, 0.01, 20);
  private readonly faceCam = new THREE.PerspectiveCamera(20, 1, 0.05, 50);
  private readonly stillCam = new THREE.PerspectiveCamera(20, 1, 0.1, 50);
  private readonly mirrorCam = new THREE.PerspectiveCamera();
  private readonly flatCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly sun = new THREE.DirectionalLight(0xffffff, 1);

  private readonly screen = new THREE.WebGLRenderTarget(4, 4, { samples: 4 });
  private readonly mask = new THREE.WebGLRenderTarget(4, 4, {
    samples: 4,
    depthBuffer: false,
    format: THREE.RedFormat,
  });
  private readonly pickSpot = new THREE.WebGLRenderTarget(1, 1);
  private readonly mirror = new THREE.WebGLRenderTarget(4, 4);
  private readonly veil = new THREE.Mesh(QUAD, flat(VEIL, { amount: { value: 0 } }));
  private readonly edge = new THREE.Mesh(
    QUAD,
    flat(EDGE, {
      mask: { value: this.mask.texture },
      width: { value: new THREE.Vector2() },
      amount: { value: 0 },
      color: { value: ORANGE },
    }),
  );
  private readonly copy = new THREE.Mesh(
    QUAD,
    flat(COPY, { picture: { value: this.screen.texture } }),
  );
  private readonly behind = new THREE.CanvasTexture(document.createElement("canvas"));
  private readonly under = new THREE.Mesh(QUAD, flat(COPY, { picture: { value: this.behind } }));
  /** The picture before the weapon was drawn, kept only while the weapon is seen through. */
  private readonly bare = new THREE.WebGLRenderTarget(4, 4, { depthBuffer: false });
  private readonly glass = new THREE.CanvasTexture(document.createElement("canvas"));
  private readonly over = new THREE.Mesh(
    QUAD,
    flat(CLEAR, {
      picture: { value: this.bare.texture },
      mask: { value: this.glass },
      left: { value: 0 },
    }),
  );
  private readonly white = new THREE.MeshBasicMaterial({ color: 0xffffff });
  private readonly pixel = new Uint8Array(4);

  private setup: Setup | null = null;
  private view: View = { at: "team" };
  /** The view last asked for, which may still wait for its place. */
  private wanted: View = this.view;
  private readonly figures = new Map<ClassId, Figure>();
  private readonly bodies = new Map<string, Actor>();
  private readonly armoury = new Map<Actor, Map<number | null, Arms>>();
  private stills: Promise<unknown> = Promise.resolve();
  private hands: { worn: Hands; actor: Actor } | null = null;
  private readonly handsKept = new Map<string, Actor>();
  private readonly places = new Map<string, Place>();
  private readonly coming = new Map<string, Promise<Place>>();
  private readonly turns = new Map<string, number>();
  private readonly wipes: Wipe[] = [];

  private now: Shot = { pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 40, shift: 0 };
  private goal: Shot = this.now;
  private from: Shot | null = null;
  /** What the open close-up makes room for. */
  private room: Extent | null = null;
  private trying = false;
  private built: Building[] = [];
  private builtFor = "";
  private span = { ...BUILT };
  private moved = 1;
  private moveMs = 700;
  private hover: Hit = null;
  private edgeFor: Hit = null;
  private edgeOn = 0;
  private veilTo = 0;
  private fade = 1;
  private fadeTo = 1;
  private onDark: (() => void) | null = null;
  private awaited = "";
  private readonly lean = new THREE.Vector2();
  private readonly leanTo = new THREE.Vector2();
  private level: Level = "high";
  private quality: Quality | null = null;
  private hidden: "weapon" | "all" | null = null;
  private hasGlass = false;
  private worldFov = 90;
  /** What is drawn on the way there. */
  private eyeFov = 90;
  private gun: Gun = { fov: 54, minimized: false, left: false, shown: true };
  private portrait: Portrait | null = null;

  private width = 1;
  private height = 1;
  /** What a panel covers at the left of your own view, in pixels: now, before and soon. */
  private inset = 0;
  private insetFrom = 0;
  private insetTo = 0;
  private insetAt = 1;
  private ready = false;
  private held = false;
  private lost = false;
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
    this.gl.setPixelRatio(Math.min(2, devicePixelRatio));
    this.gl.shadowMap.enabled = true;
    this.gl.shadowMap.type = THREE.PCFShadowMap;
    this.gl.shadowMap.autoUpdate = false;
    this.gl.autoClear = false;
    for (const quad of [this.veil, this.edge, this.copy, this.under, this.over])
      quad.frustumCulled = false;
    this.copy.material.transparent = false;
    this.under.material.premultipliedAlpha = true;
    this.behind.premultiplyAlpha = true;
    this.behind.generateMipmaps = false;
    this.behind.minFilter = THREE.LinearFilter;
    this.veil.renderOrder = 10;
    this.scene.add(this.veil, this.sun, this.sun.target);
    this.scene.matrixWorldAutoUpdate = false;
    this.cam.layers.enable(ACTORS);
    this.handCam.layers.set(HAND);
    this.faceCam.layers.set(PORTRAIT);
    this.stillCam.layers.set(STILL);
    this.sun.layers.enableAll();
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.02;
    this.sun.shadow.radius = 2.5;
    canvas.addEventListener("webglcontextlost", this.whenLost);
    canvas.addEventListener("webglcontextrestored", this.whenBack);
    document.addEventListener("visibilitychange", this.whenShown);
  }

  /** Resolves when the line-up can be drawn; the hands and your own view may follow. */
  async load(setup: Setup): Promise<void> {
    const now = { ...setup, worn: { ...setup.worn } };
    this.setup = now;
    const [, ...figures] = await Promise.all([
      this.fetchPlace(setup[this.side]),
      ...CLASS_IDS.map((cls) => this.fetchBody(cls, setup.worn[cls])),
    ]);
    // Meanwhile another view or place may have been asked for.
    let { side } = this;
    let id = "";
    while (id !== now[side]) {
      id = now[side];
      await this.fetchPlace(id);
      side = this.side;
    }
    if (this.gone) return;
    CLASS_IDS.forEach((cls, i) => {
      const actor = figures[i];
      if (actor) this.figures.set(cls, { cls, worn: setup.worn[cls], actor });
    });
    this.arrange();
    this.enter(this.view);
    this.jump();
    this.compile();
    this.ready = true;
    this.fadeTo = 0;
    if (wantsStill()) this.fade = 0;
    this.last = performance.now();
    this.step(0);
    this.draw();
    this.wake();
    // What your own view needs comes after the line-up is on screen.
    for (const cls of CLASS_IDS) {
      if (now.worn[cls] !== setup.worn[cls]) void this.wear(cls, now.worn[cls]).catch(() => {});
    }
    void this.setHands(now.hands).catch(() => {});
    void this.fetchPlace(now[side === "eye" ? "team" : "eye"]).catch(() => {});
  }

  go(view: View): void {
    this.setHover(null);
    this.wanted = view;
    if (!this.ready) {
      this.view = view;
      return;
    }
    this.wake();
    const side = sideOf(view);
    // Turning back before the other place was shown needs no place to wait for.
    if (side === this.side) {
      this.awaited = "";
      if (!sameView(this.view, view)) this.enter(view);
    } else this.whenDark(() => this.enter(this.wanted), this.setup?.[side]);
  }

  private enter(view: View) {
    const was = this.view;
    const cut = sideOf(was) !== sideOf(view);
    this.view = view;
    this.room = null;
    this.span = { ...BUILT };
    if (cut) {
      this.arrange();
      this.jump();
    } else this.travel(view.at === "class" ? 760 : 620);
    for (const [cls, { actor }] of this.figures) {
      const chosen = view.at === "class" && view.cls === cls;
      actor.setFront(chosen);
      const before = was.at === "class" && was.cls === cls && !cut;
      // Taking the weapon in hand belongs to meeting the class, not to each of its pages.
      if (chosen && !before && this.page === "looks") actor.play("pick", 0.25);
      else if (chosen || before) actor.play(this.restOf(cls), wantsStill() ? 0 : 0.45);
    }
    if (this.page === "buildings") void this.build();
    else this.clearSite(cut);
    this.veilTo = view.at === "class" ? 0.9 : 0;
    this.applyLevel();
    if (cut && view.at === "eye") this.hands?.actor.play("draw", 0);
  }

  /** Changes a class with a wipe; only the weapon wipes when only `item` differs. */
  async wear(cls: ClassId, worn: Worn): Promise<void> {
    const mine = this.turn(cls);
    const actor = await this.fetchBody(cls, worn);
    const figure = this.figures.get(cls);
    if (this.gone || mine !== this.turns.get(cls)) return;
    if (this.setup) this.setup.worn[cls] = worn;
    if (!figure) return;
    const arms = this.armoury.get(actor)?.get(worn.item);
    if (!arms) return;
    this.finishWipes(cls);
    const from = figure.actor;
    const old = from.arms;
    figure.worn = worn;
    if (this.page === "buildings" && this.isChosen(cls)) void this.build();
    if (from === actor && old === arms) {
      this.refit(cls);
      return;
    }
    if (from === actor) {
      actor.raise(arms, wantsStill() ? 0 : 0.3);
      if (this.isChosen(cls)) actor.setFront(true);
      this.wipe(figure, from, "arms", old);
    } else {
      if (actor.arms !== arms) {
        const before = actor.arms;
        actor.raise(arms, 0);
        actor.lower(before);
      }
      figure.actor = actor;
      this.scene.add(actor.root);
      this.stand(figure, true);
      actor.seek(from.time);
      actor.turn = from.turn;
      actor.setFront(this.isChosen(cls));
      this.wipe(figure, from, "all", old);
    }
    this.refit(cls);
    this.tidy();
    this.wake();
    if (wantsStill() || !this.ready) this.finishWipes();
  }

  async setHands(hands: Hands): Promise<void> {
    if (this.setup) this.setup.hands = hands;
    const mine = this.turn("hands");
    const key = `${bodyKey(hands.cls, hands)} ${hands.item}`;
    // Empty hands until the new ones are read look calmer than another class's.
    if (this.hands && this.hands.worn.cls !== hands.cls) {
      this.hands.actor.root.removeFromParent();
      this.hands = null;
      this.wake();
    }
    let actor = this.handsKept.get(key);
    if (!actor) {
      const bytes = await this.source.hands(hands.cls, hands.item, hands.look);
      if (this.gone) return;
      actor = new Actor(readPack(bytes), hands.item);
      actor.setLayer(HAND);
      for (const mesh of actor.meshes) mesh.castShadow = mesh.receiveShadow = false;
      await this.upload(actor.pictures());
    }
    this.handsKept.delete(key);
    this.handsKept.set(key, actor);
    if (this.gone || mine !== this.turns.get("hands")) return;
    this.hands?.actor.root.removeFromParent();
    this.hands = { worn: hands, actor };
    this.scene.add(actor.root);
    this.holdUp();
    this.compile();
    if (this.view.at === "eye") actor.play("draw", 0);
    for (const [old, kept] of this.handsKept) {
      if (this.handsKept.size <= KEPT_HANDS) break;
      this.handsKept.delete(old);
      kept.dispose();
    }
    this.wake();
  }

  async setPlace(which: Side, id: string): Promise<void> {
    const mine = this.turn(`${which} place`);
    const place = await this.fetchPlace(id);
    if (this.gone || mine !== this.turns.get(`${which} place`) || !this.setup) return;
    if (!(which === "eye" ? place.eye : place.team)) throw new Error("This place has no view.");
    if (this.setup[which] === id) return;
    const change = () => {
      if (this.setup) this.setup[which] = id;
      if (this.side === which) {
        this.arrange();
        this.jump();
      }
      this.tidy();
    };
    if (this.side === which && this.ready) this.whenDark(change);
    else change();
  }

  setLevel(level: Level): void {
    this.level = level;
    this.applyLevel();
  }

  setGun(gun: Gun): void {
    this.gun = gun;
    this.holdUp();
    this.applyLevel();
    this.wake();
  }

  /** Leaves out the weapon in your own view, or the hands with it, whatever the files say. */
  hide(part: "weapon" | "all" | null): void {
    if (part === this.hidden) return;
    this.hidden = part;
    this.holdUp();
    this.wake();
  }

  /** What the HUD lays the place over the weapon with; its alpha counts. */
  setGlass(mask: HTMLCanvasElement | null): void {
    this.hasGlass = mask !== null;
    if (mask) {
      this.glass.image = mask;
      this.glass.dispose();
      this.glass.needsUpdate = true;
    }
    this.wake();
  }

  /** How far your own view sees, counted the way the game's setting is. */
  setWorldFov(fov: number): void {
    this.worldFov = fov;
    if (!this.ready || this.view.at !== "eye") this.eyeFov = fov;
    this.wake();
  }

  /** Your own view leaves this many pixels at its left to a panel and fills the rest. */
  setInset(px: number): void {
    if (px === this.insetTo) return;
    this.insetFrom = this.inset;
    this.insetTo = px;
    this.insetAt = this.ready && this.view.at === "eye" && !wantsStill() ? 0 : 1;
    if (this.insetAt) this.inset = px;
    this.wake();
  }

  /**
   * While looks are being tried, the open close-up only makes more room, so going
   * back and forth between them does not move it; afterwards it fits what is there.
   */
  setTrying(on: boolean): void {
    if (this.trying === on) return;
    this.trying = on;
    if (this.view.at === "class") this.refit(this.view.cls);
  }

  /**
   * A small picture on a clear background: the weapon when `worn` names one,
   * otherwise head and chest. They are made one by one while nothing moves.
   */
  picture(cls: ClassId, worn: Worn, size: number): Promise<ImageBitmap> {
    const made = this.stills.then(() => this.still(cls, worn, size));
    this.stills = made.catch(() => {});
    return made;
  }

  /** `behind` is what the HUD draws under the figure. */
  setPortrait(portrait: Portrait | null, behind?: HTMLCanvasElement): void {
    this.portrait = portrait;
    if (behind) {
      this.behind.image = behind;
      this.behind.dispose();
      this.behind.needsUpdate = true;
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
    this.mask.setSize(w, h);
    if (this.bare.width > 4) this.bare.setSize(w, h);
    this.mirror.setSize(Math.ceil(w / 2), Math.ceil(h / 2));
    this.edge.material.uniforms.width?.value.set(1.8 / this.width, 1.8 / this.height);
    if (this.ready && this.moved >= 1) this.jump();
    this.wake();
  }

  setHover(hit: Hit): void {
    if (hit === this.hover) return;
    this.hover = hit;
    if (hit && hit !== "place") this.edgeFor = hit;
    this.wake();
  }

  /** The pointer's place in pixels: the camera leans with it, and it wakes the picture. */
  point(x: number, y: number): void {
    this.leanTo.set(x / this.width - 0.5, y / this.height - 0.5);
    this.wake();
  }

  hit(x: number, y: number): Hit {
    if (!this.ready || this.lost || this.view.at === "class") return null;
    if (this.view.at === "eye") {
      const hands = this.hands?.actor;
      if (hands && this.touches(hands, this.handCam, HAND, x, y)) return "gun";
    }
    const ray = RAY.set((x / this.width) * 2 - 1, 1 - (y / this.height) * 2, 0.5);
    ray.unproject(this.cam).sub(this.cam.position).normalize();
    const here = [...this.figures.values()].filter((f) => f.actor.root.visible);
    const standing = here.map(({ cls, actor }) => ({
      x: actor.root.position.x,
      y: actor.root.position.y,
      z: actor.root.position.z,
      radius: SIZE[cls].radius + 0.55,
      height: 2.6,
    }));
    for (const i of underRay(this.cam.position, ray, standing)) {
      const figure = here[i];
      if (figure && this.touches(figure.actor, this.cam, ACTORS, x, y)) return figure.cls;
    }
    return this.view.at === "eye" ? "place" : null;
  }

  /** Just over a class's head, in pixels. */
  head(cls: ClassId): { x: number; y: number } | null {
    const actor = this.figures.get(cls)?.actor;
    if (!actor?.head || !actor.root.visible) return null;
    const at = AT.setFromMatrixPosition(actor.head.matrixWorld);
    at.y += HATS.has(cls) ? 0.36 : 0.32;
    at.project(this.cam);
    return { x: ((at.x + 1) / 2) * this.width, y: ((1 - at.y) / 2) * this.height };
  }

  wake(): void {
    this.seen = performance.now();
    this.run();
  }
  /** Draws nothing until `start`, for while the game runs. A hidden window stops by itself. */
  stop(): void {
    this.held = true;
    this.pause();
  }
  start(): void {
    this.held = false;
    this.wake();
  }

  dispose(): void {
    this.gone = true;
    this.pause();
    this.canvas.removeEventListener("webglcontextlost", this.whenLost);
    this.canvas.removeEventListener("webglcontextrestored", this.whenBack);
    document.removeEventListener("visibilitychange", this.whenShown);
    this.clear();
    this.disposeTargets();
    this.gl.dispose();
    this.gl.forceContextLoss();
  }

  private clear() {
    for (const [actor, kept] of this.armoury) {
      for (const arms of kept.values()) if (arms !== actor.arms) actor.discard(arms);
      actor.dispose();
    }
    for (const actor of this.handsKept.values()) actor.dispose();
    this.clearSite(true);
    for (const place of this.places.values()) place.dispose();
    this.armoury.clear();
    this.bodies.clear();
    this.figures.clear();
    this.handsKept.clear();
    this.places.clear();
    this.wipes.length = 0;
    this.hands = null;
    this.quality = null;
  }

  private disposeTargets() {
    const targets = [this.screen, this.mask, this.pickSpot, this.mirror, this.bare];
    for (const target of targets) target.dispose();
    this.sun.dispose();
    this.sun.shadow.map = null;
  }

  private readonly whenLost = () => {
    this.lost = true;
    this.ready = false;
    this.pause();
    // Pictures and shapes were only on the graphics card, so all of it is read again later.
    this.clear();
    this.disposeTargets();
    this.onLost?.(true);
  };
  private readonly whenBack = () => {
    const { setup } = this;
    if (!setup || this.gone) return;
    this.load(setup).then(
      () => {
        this.lost = false;
        this.wake();
        this.onLost?.(false);
      },
      () => {},
    );
  };
  private readonly whenShown = () => {
    if (document.hidden) this.pause();
    else this.wake();
  };

  /** Numbers calls that may overlap, so only the last one counts. */
  private turn(what: string): number {
    const next = (this.turns.get(what) ?? 0) + 1;
    this.turns.set(what, next);
    return next;
  }

  private async fetchBody(cls: ClassId, worn: Worn): Promise<Actor> {
    const key = bodyKey(cls, worn);
    const known = this.bodies.get(key);
    const has = known && this.armoury.get(known)?.has(worn.item);
    if (!known || !has) {
      const pack = readPack(await this.source.character(cls, worn.item, worn.look));
      if (this.gone) throw new Error("The scene was closed.");
      const body = this.bodies.get(key);
      const kept = body && this.armoury.get(body);
      if (body && kept) {
        if (!kept.has(worn.item)) {
          const arms = body.fit(pack, worn.item);
          kept.set(worn.item, arms);
          await this.upload(arms.held.pictures());
        }
      } else {
        const actor = new Actor(pack, worn.item);
        actor.setLayer(ACTORS);
        this.bodies.set(key, actor);
        this.armoury.set(actor, new Map([[worn.item, actor.arms]]));
        await this.upload(actor.pictures());
      }
    }
    const actor = this.bodies.get(key) as Actor;
    this.bodies.delete(key);
    this.bodies.set(key, actor);
    const kept = this.armoury.get(actor);
    const arms = kept?.get(worn.item);
    if (kept && arms) {
      kept.delete(worn.item);
      kept.set(worn.item, arms);
    }
    return actor;
  }

  private async fetchPlace(id: string): Promise<Place> {
    let place = this.places.get(id);
    if (!place) {
      // Two calls for one place share the work, or the later one would hide what is on screen.
      let coming = this.coming.get(id);
      if (!coming) {
        coming = this.buildPlace(id).finally(() => this.coming.delete(id));
        this.coming.set(id, coming);
      }
      place = await coming;
    }
    if (this.places.delete(id)) this.places.set(id, place);
    return place;
  }

  private async buildPlace(id: string): Promise<Place> {
    const pack = readPack(await this.source.place(id));
    if (this.gone) throw new Error("The scene was closed.");
    const place = new Place(pack);
    place.root.visible = false;
    this.scene.add(place.root);
    await this.upload(place.pictures());
    if (this.gone) {
      place.dispose();
      throw new Error("The scene was closed.");
    }
    this.places.set(id, place);
    return place;
  }

  /** Moves pictures to the graphics card a few at a time, so the scene keeps moving meanwhile. */
  private async upload(pictures: Iterable<THREE.Texture>) {
    let since = performance.now();
    for (const picture of pictures) {
      if (this.gone || this.lost) return;
      this.gl.initTexture(picture);
      if (this.ready && performance.now() - since > 6) {
        await new Promise((next) => setTimeout(next, 8));
        since = performance.now();
      }
    }
  }

  /** Lets go of what has not been on stage for a while. */
  private tidy() {
    const worn = new Set([...this.figures.values()].map((f) => f.actor));
    for (const wipe of this.wipes) worn.add(wipe.from);
    let spare = this.bodies.size - worn.size - KEPT_FIGURES;
    for (const [key, actor] of this.bodies) {
      if (spare <= 0) break;
      if (worn.has(actor)) continue;
      spare--;
      this.bodies.delete(key);
      for (const arms of this.armoury.get(actor)?.values() ?? []) {
        if (arms !== actor.arms) actor.discard(arms);
      }
      this.armoury.delete(actor);
      actor.dispose();
    }
    for (const [actor, kept] of this.armoury) {
      for (const [item, arms] of kept) {
        if (kept.size <= KEPT_ARMS) break;
        if (arms === actor.arms || this.wipes.some((w) => w.arms === arms)) continue;
        kept.delete(item);
        actor.discard(arms);
      }
    }
    const used = new Set([this.setup?.team, this.setup?.eye]);
    const idle = [...this.places.keys()].filter((id) => !used.has(id));
    for (const id of idle.slice(0, -1)) {
      this.places.get(id)?.dispose();
      this.places.delete(id);
    }
  }

  private get side(): Side {
    return sideOf(this.view);
  }
  private get place(): Place | null {
    return this.places.get(this.setup?.[this.side] ?? "") ?? null;
  }
  private get setting(): Setting | null {
    return this.place?.[this.side] ?? null;
  }

  private get page(): Page | null {
    return pageOf(this.view);
  }
  private isChosen(cls: ClassId): boolean {
    return this.view.at === "class" && this.view.cls === cls;
  }
  /** The clip a class rests in here. */
  private restOf(cls: ClassId): "stand" | "idle" {
    if (this.isChosen(cls)) return this.page === "weapon" ? "stand" : "idle";
    // Heavy stands with his minigun straight up, where it hides him; at rest he holds it level.
    return this.side === "eye" && cls !== "heavy" ? "stand" : "idle";
  }
  private stanceOf({ arms }: Actor): Stance {
    return this.page === "weapon" ? arms.showing : arms.posing;
  }
  private turnOf(cls: ClassId, actor: Actor): number {
    return this.isChosen(cls) && this.page !== "buildings" ? this.stanceOf(actor).turn : 0;
  }

  /** Puts the place for this view on screen and everyone on their spot. */
  private arrange() {
    const { place, setting } = this;
    if (!place || !setting) return;
    for (const other of this.places.values()) other.root.visible = other === place;
    castUniforms.uSunDir.value.copy(place.sun.dir);
    castUniforms.uSunColor.value.copy(place.sun.color);
    castUniforms.uExposure.value = place.exposure;
    place.mirror.tMirror.value = this.mirror.texture;
    const mid = new THREE.Vector3();
    for (const spot of setting.spots) mid.add(AT.set(...spot.pos));
    mid.divideScalar(Math.max(1, setting.spots.length));
    const reach = Math.max(3, ...setting.spots.map((s) => mid.distanceTo(AT.set(...s.pos)) + 2.5));
    this.sun.target.position.copy(mid);
    this.sun.position.copy(mid).addScaledVector(place.sun.dir, 30);
    const camera = this.sun.shadow.camera;
    Object.assign(camera, { left: -reach, right: reach, top: reach, bottom: -reach });
    Object.assign(camera, { near: 1, far: 60 });
    camera.updateProjectionMatrix();
    for (const figure of this.figures.values()) this.stand(figure, true);
    for (const { model, actor } of this.built) this.placeBuilding(model, actor);
    this.holdUp();
    if (this.quality) place.setQuality(this.quality);
  }

  private stand({ cls, actor }: Figure, afresh: boolean) {
    const { place, setting } = this;
    const i = setting?.spots.findIndex((s) => s.class === cls) ?? -1;
    const spot = setting?.spots[i];
    actor.keep = actor.lit = 1;
    actor.outline = 0;
    actor.turn = this.turnOf(cls, actor);
    actor.root.visible = !!spot;
    if (afresh) actor.play(this.restOf(cls), 0);
    if (!spot || !setting) {
      actor.place([0, 0, 0], 0, null);
      return;
    }
    actor.place(spot.pos, spot.yaw, place?.groundAt(spot) ?? null);
    const fill = fillFor(setting.ambient, setting.sunlit)[i] ?? 1;
    actor.light(setting.ambient[i] ?? [], 1, fill);
    // Nobody breathes in step.
    actor.seek(((i + 1) * 0.73) % 2);
    this.scene.add(actor.root);
  }

  /** Puts what the Engineer builds around him, from the same files as he is. */
  private async build() {
    const { view } = this;
    const worn = view.at === "class" ? this.figures.get(view.cls)?.worn : undefined;
    if (!worn) return;
    const key = `${worn.rev} ${lookKey(worn.look)}`;
    if (key === this.builtFor) return;
    this.builtFor = key;
    const mine = this.turn("buildings");
    const late = () => this.gone || this.lost || mine !== this.turns.get("buildings");
    const load = async (model: Model) => {
      const pack = readPack(await this.source.prop(model, worn.look));
      if (late()) return;
      const actor = new Actor(pack, null);
      actor.setLayer(ACTORS);
      await this.upload(actor.pictures());
      if (late()) actor.dispose();
      else this.addBuilding(model, actor);
    };
    // One that cannot be read is left out.
    await Promise.all(BUILDINGS.map(({ model }) => load(model).catch(() => {})));
  }

  private addBuilding(model: Model, actor: Actor) {
    const { view } = this;
    const figure = view.at === "class" ? this.figures.get(view.cls) : undefined;
    if (!figure) {
      actor.dispose();
      return;
    }
    const at = this.built.findIndex((b) => b.model === model);
    const [old] = at >= 0 ? this.built.splice(at, 1) : [];
    this.built.push({ model, actor, going: false });
    this.placeBuilding(model, actor);
    this.scene.add(actor.root);
    this.compile();
    actor.keep = old && !old.going ? 1 : 0;
    if (old?.going) old.actor.dispose();
    else if (old) {
      for (const wipe of this.wipes.filter((w) => w.figure.actor === old.actor)) this.endWipe(wipe);
      this.wipe({ ...figure, actor }, old.actor, "all", old.actor.arms, true);
    }
    if (wantsStill()) {
      actor.keep = 1;
      this.finishWipes(figure.cls);
    }
    this.wake();
  }

  private placeBuilding(model: Model, actor: Actor) {
    const { view, setting, place, span } = this;
    const plan = SITES[model];
    const i = view.at === "class" ? setting?.spots.findIndex((s) => s.class === view.cls) : -1;
    const spot = setting?.spots[i ?? -1];
    if (!setting || !spot || i === undefined) return;
    const { min, max } = actor.box;
    let x = -0.5 - (min.x + max.x) / 2;
    if (plan.side < 0) x = -BESIDE - max.x;
    if (plan.side > 0) x = BESIDE - min.x;
    const [sin, cos] = [Math.sin(spot.yaw), Math.cos(spot.yaw)];
    const [px, py, pz] = spot.pos;
    const wx = px + cos * x + sin * plan.ahead;
    const wz = pz - sin * x + cos * plan.ahead;
    const ground = place?.groundAt(spot)?.height(wx, wz) ?? py;
    const y = THREE.MathUtils.clamp(ground, py - 0.4, py + 0.4) - min.y;
    actor.place([wx, y, wz], spot.yaw, null);
    actor.light(setting.ambient[i] ?? [], 1, fillFor(setting.ambient, setting.sunlit)[i] ?? 1);
    actor.setFront(true);
    const left = Math.min(span.left, x + min.x);
    const right = Math.max(span.right, x + max.x);
    if (span.left - left < 0.03 && right - span.right < 0.03) return;
    this.span = { left, right };
    this.travel(520);
  }

  private clearSite(now: boolean) {
    this.builtFor = "";
    this.turn("buildings");
    for (const building of this.built) {
      building.going = true;
      for (const wipe of this.wipes.filter((w) => w.figure.actor === building.actor))
        this.endWipe(wipe);
    }
    if (!now && !wantsStill()) return;
    for (const { actor } of this.built) actor.dispose();
    this.built = [];
  }

  /** Puts the first-person hands in front of the eyes. */
  private holdUp() {
    const actor = this.hands?.actor;
    if (!actor) return;
    const { setting } = this;
    const eye = this.view.at === "eye" && setting;
    const { minimized, left, shown } = this.gun;
    actor.root.visible = !!eye && shown && this.hidden !== "all";
    for (const mesh of actor.arms.meshes) mesh.visible = this.hidden !== "weapon";
    if (!eye) return;
    this.aim(this.shot());
    const { root } = actor;
    const side = left ? -1 : 1;
    root.position.copy(this.cam.position);
    root.quaternion.copy(this.cam.quaternion).multiply(HALF_TURN);
    // The game mirrors the whole weapon for left-handers, its writing included.
    root.scale.set(side, 1, 1);
    if (minimized) {
      AT.set(actor.minimized.x * side, actor.minimized.y, -actor.minimized.z);
      root.position.add(AT.applyQuaternion(this.cam.quaternion));
    }
    this.handCam.position.copy(this.cam.position);
    this.handCam.quaternion.copy(this.cam.quaternion);
    actor.light(setting.ambient[0] ?? [], 1, 1);
  }

  /** Where the camera belongs for this view. */
  private shot(): Shot {
    const { view, setting } = this;
    const wide = this.width / this.height;
    const none = { pos: new THREE.Vector3(), look: new THREE.Vector3(0, 0, -1), fov: 40, shift: 0 };
    if (!setting) return none;
    if (view.at === "class") {
      const spot = setting.spots.find((s) => s.class === view.cls);
      if (!spot) return none;
      const actor = this.figures.get(view.cls)?.actor;
      if (actor) this.room ??= this.stanceOf(actor);
      const { left, right } = this.span;
      const [x, , z] = setting.camera.pos;
      const { away, over, eye, look } =
        this.page === "buildings"
          ? // The line-up's own camera stands where nothing is in the way.
            wideShot(left, right, wide, Math.max(5, Math.hypot(x - spot.pos[0], z - spot.pos[2])))
          : closeUp(this.room ?? { top: 0, reach: 0, near: 0 }, SIZE[view.cls].tall, wide);
      const front = new THREE.Vector3(Math.sin(spot.yaw), 0, Math.cos(spot.yaw));
      const at = new THREE.Vector3(...spot.pos);
      at.addScaledVector(new THREE.Vector3(front.z, 0, -front.x), over);
      const pos = at.clone().addScaledVector(front, away);
      pos.y += eye;
      return { pos, look: at.setY(at.y + look), fov: CLOSE_FOV, shift: 0.2 };
    }
    const { pos, target } = setting.camera;
    const fov = view.at === "eye" ? vertical(this.eyeFov) : setting.camera.fov;
    // The row of nine always fits: narrow windows see a taller picture, not a cropped one.
    const grow = view.at === "eye" ? 1 : Math.max(1, 1.72 / wide);
    const tan = Math.tan(THREE.MathUtils.degToRad(fov) / 2) * grow;
    return {
      pos: new THREE.Vector3(...pos),
      look: new THREE.Vector3(...target),
      fov: THREE.MathUtils.radToDeg(2 * Math.atan(tan)),
      shift: 0,
    };
  }

  /** Moves the open close-up when the figure in it no longer suits it. */
  private refit(cls: ClassId) {
    const { room } = this;
    const figure = this.figures.get(cls);
    if (!figure || !room || !this.isChosen(cls)) return;
    this.room = roomFor(room, this.stanceOf(figure.actor), this.trying);
    if (this.room === room || this.page === "buildings") return;
    this.wake();
    this.travel(520);
  }

  private travel(ms: number) {
    this.from = { ...this.now, pos: this.now.pos.clone(), look: this.now.look.clone() };
    this.moved = wantsStill() ? 1 : 0;
    this.moveMs = ms;
    if (this.moved) this.jump();
  }
  private jump() {
    this.now = this.goal = this.shot();
    this.moved = 1;
  }

  /** Runs a change behind a short fade to dark, staying dark until the place it needs is here. */
  private whenDark(change: () => void, needs?: string) {
    this.wake();
    const here = !needs || this.places.has(needs);
    if (here && (wantsStill() || !this.ready)) {
      change();
      return;
    }
    if (needs && !here) {
      this.awaited = needs;
      this.fetchPlace(needs).catch(() => {
        this.onDark = null;
        this.wanted = this.view;
        this.fadeTo = 0;
        this.wake();
      });
    }
    const before = this.onDark;
    this.onDark = () => {
      before?.();
      change();
    };
    this.fadeTo = 1;
  }

  private wipe(figure: Figure, from: Actor, part: "all" | "arms", arms: Arms, last = false) {
    const base = figure.actor.root.position.y;
    let low = base - 0.05;
    let high = base + 2.3;
    if (part === "arms") {
      const bounds = from.weaponBounds(BOUNDS);
      if (bounds) {
        low = bounds.center.y - bounds.radius - 0.25;
        high = bounds.center.y + bounds.radius + 0.25;
      }
    }
    const ms = part === "all" ? 750 : 450;
    this.wipes.push({ figure, from, part, arms, low, high, t: 0, ms, last });
  }

  private stepWipe(wipe: Wipe, dt: number): boolean {
    const { figure, from, part, arms, low, high } = wipe;
    const { actor } = figure;
    wipe.t = Math.min(1, wipe.t + (dt * 1000) / wipe.ms);
    const y = low + easeOut(wipe.t) * (high - low);
    const done = wipe.t >= 1;
    const [below, above] = done ? [0, 0] : [1, -1];
    if (part === "all") {
      for (const p of [actor.body, actor.arms]) actor.cut(p, y, below);
      for (const p of [from.body, arms]) from.cut(p, y, above);
      if (done && wipe.last) from.dispose();
      else if (done) from.root.removeFromParent();
    } else {
      actor.cut(actor.arms, y, below);
      actor.cut(arms, y, above);
      if (done) actor.lower(arms);
    }
    return done;
  }

  private finishWipes(cls?: ClassId) {
    for (let i = this.wipes.length - 1; i >= 0; i--) {
      const wipe = this.wipes[i];
      if (!wipe || (cls && wipe.figure.cls !== cls)) continue;
      this.endWipe(wipe);
    }
  }
  private endWipe(wipe: Wipe) {
    this.stepWipe(wipe, 10);
    this.wipes.splice(this.wipes.indexOf(wipe), 1);
  }

  private applyLevel() {
    const { level } = this;
    // What lets the weapon be seen through also turns smooth edges off.
    const own = (this.gun.clear ? ROUGH : QUALITY)[level === "stock" ? "high" : level];
    const quality = this.view.at === "eye" ? own : LINEUP;
    if (quality === this.quality) return;
    this.quality = quality;
    this.place?.setQuality(quality);
    castUniforms.uShine.value = quality.shine;
    castUniforms.uCoarse.value = quality.coarse;
    const { shadow } = this.sun;
    this.sun.castShadow = quality.shadows > 0;
    if (quality.shadows && shadow.mapSize.x !== quality.shadows) {
      shadow.mapSize.setScalar(quality.shadows);
      shadow.radius = quality.shadows < 1024 ? 4 : 2.5;
      shadow.map?.dispose();
      shadow.map = null;
    }
    if (this.screen.samples !== quality.samples) {
      this.screen.samples = quality.samples;
      this.screen.dispose();
    }
    this.wake();
  }

  private compile() {
    if (this.lost) return;
    this.gl.setRenderTarget(this.screen);
    this.gl.compile(this.scene, this.cam);
    this.gl.setRenderTarget(null);
  }

  private get busy(): boolean {
    if (this.built.some(({ actor, going }) => actor.keep !== (going ? 0 : 1))) return true;
    if (
      this.moved < 1 ||
      this.insetAt < 1 ||
      this.eyeFov !== this.worldFov ||
      this.wipes.length ||
      this.onDark ||
      this.fade !== this.fadeTo
    )
      return true;
    const { view } = this;
    if (view.at === "class") return this.figures.get(view.cls)?.actor.acting ?? false;
    return view.at === "eye" && (this.hands?.actor.acting ?? false);
  }

  private run() {
    if (this.frame || !this.ready || this.held || this.lost || this.gone || document.hidden) return;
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
    const { view } = this;
    this.place?.step(live);
    const portrait = view.at === "eye" && this.portrait ? this.setup?.hands.cls : undefined;
    for (const { cls, actor } of this.figures.values()) {
      if (actor.root.visible || cls === portrait) actor.update(live);
    }
    for (const wipe of this.wipes) if (wipe.part === "all") wipe.from.update(live);
    for (const { actor, going } of this.built) {
      actor.update(live);
      actor.keep = near(actor.keep, going ? 0 : 1, ms / 260);
    }
    if (this.built.some(({ actor, going }) => going && !actor.keep)) {
      for (const { actor, going } of this.built) if (going && !actor.keep) actor.dispose();
      this.built = this.built.filter(({ actor, going }) => !going || actor.keep);
    }
    if (view.at === "eye") this.hands?.actor.update(live);

    if (this.moved < 1 && this.from) {
      this.moved = Math.min(1, this.moved + ms / this.moveMs);
      this.goal = this.shot();
      const to = this.goal;
      const k = easeBoth(this.moved);
      const { from, now } = this;
      now.pos.lerpVectors(from.pos, to.pos, k);
      now.look.lerpVectors(from.look, to.look, k);
      now.fov = THREE.MathUtils.lerp(from.fov, to.fov, k);
      now.shift = THREE.MathUtils.lerp(from.shift, to.shift, k);
    }
    if (this.moved >= 1 && this.eyeFov !== this.worldFov) {
      this.eyeFov = near(this.eyeFov, this.worldFov, wantsStill() ? 180 : ms * 0.06);
      this.jump();
    }
    if (this.insetAt < 1) {
      this.insetAt = Math.min(1, this.insetAt + ms / INSET_MS);
      this.inset = THREE.MathUtils.lerp(this.insetFrom, this.insetTo, easeOut(this.insetAt));
    }
    this.fade = near(this.fade, this.fadeTo, ms / 170);
    if (this.fade >= 1 && this.onDark && (!this.awaited || this.places.has(this.awaited))) {
      const change = this.onDark;
      this.onDark = null;
      this.awaited = "";
      change();
      this.fadeTo = 0;
    }
    const on = this.hover && this.hover !== "place" ? 1 : 0;
    this.edgeOn = near(this.edgeOn, on, ms / 110);
    const amount = this.veil.material.uniforms.amount as THREE.IUniform<number>;
    const dim = Math.max(this.veilTo, view.at === "team" && on ? 0.26 : 0);
    amount.value = near(amount.value, dim, ms / (this.veilTo ? 900 : 700));
    if (view.at !== "class") {
      for (const { cls, actor } of this.figures.values()) {
        actor.setFront(view.at === "team" && this.edgeOn > 0 && this.edgeFor === cls);
      }
    }
    this.lean.lerp(this.leanTo, wantsStill() ? 0 : 1 - Math.exp(-dt * 5));
    for (let i = this.wipes.length - 1; i >= 0; i--) {
      const wipe = this.wipes[i];
      if (wipe && this.stepWipe(wipe, dt)) this.wipes.splice(i, 1);
    }
    this.clearTheWay(ms);
  }

  /** Thins out whoever stands between the camera and the chosen class. */
  private clearTheWay(ms: number) {
    const { view, setting } = this;
    if (!setting || view.at === "eye") return;
    const inWay = new Set<string>();
    if (view.at === "class") {
      const to = this.goal.pos;
      const chosen = setting.spots.find((s) => s.class === view.cls);
      const others = setting.spots.filter((s) => s.class !== view.cls);
      const standing = (s: Spot) => ({
        x: s.pos[0],
        z: s.pos[2],
        radius: SIZE[s.class as ClassId]?.radius ?? 0.6,
      });
      if (chosen) {
        for (const i of blockers(to, standing(chosen), others.map(standing))) {
          inWay.add(others[i]?.class ?? "");
        }
        // What the Engineer builds stands where his neighbours were.
        if (this.page === "buildings")
          for (const s of others) {
            if (Math.hypot(s.pos[0] - chosen.pos[0], s.pos[2] - chosen.pos[2]) < 3.2)
              inWay.add(s.class);
          }
        const actor = this.figures.get(view.cls)?.actor;
        // Measured on the pose and the camera's final place, so swaying changes nothing.
        if (this.page === "weapon" && actor) {
          const place = new THREE.Vector3(...chosen.pos);
          const world = (v: THREE.Vector3) => v.clone().applyAxisAngle(UP, chosen.yaw).add(place);
          const weapon = this.stanceOf(actor).lines.map(
            ([a, b]): [THREE.Vector3, THREE.Vector3] => [world(a), world(b)],
          );
          const tall = others.map((s) => ({ ...standing(s), y: s.pos[1], height: 2 }));
          for (const i of behind(to, weapon, tall)) inWay.add(others[i]?.class ?? "");
        }
      }
    }
    // Behind a weapon the others are little more than shapes, so its outline stays clear.
    const aside = this.page === "weapon" ? 0.07 : 0.22;
    for (const { cls, actor } of this.figures.values()) {
      if (!setting.spots.some((s) => s.class === cls)) continue;
      const keep = near(actor.keep, inWay.has(cls) ? 0 : 1, wantsStill() ? 1 : ms / 260);
      if (keep !== actor.keep) actor.keep = keep;
      const lit = view.at !== "class" || view.cls === cls ? 1 : aside;
      const chosen = view.at === "class" && view.cls === cls ? 1 : 0;
      const turn = this.turnOf(cls, actor);
      if (turn !== actor.turn) {
        actor.turn = wantsStill() ? turn : THREE.MathUtils.damp(actor.turn, turn, 9, ms / 1000);
        if (Math.abs(turn - actor.turn) < 0.002) actor.turn = turn;
      }
      actor.outline = near(actor.outline, chosen, wantsStill() ? 1 : ms / 500);
      actor.lit = near(actor.lit, lit, wantsStill() ? 1 : ms / 500);
      actor.root.visible = keep > 0;
    }
  }

  /** The part of the canvas the picture is composed for; what is left of it lies under a panel. */
  private get window(): { left: number; across: number } {
    const left = this.view.at === "eye" ? Math.min(this.inset, this.width - 1) : 0;
    return { left, across: this.width - left };
  }

  private aim({ pos, look, fov, shift }: Shot) {
    const { cam, handCam, width, height } = this;
    const { left, across } = this.window;
    cam.fov = fov;
    cam.aspect = across / height;
    cam.setViewOffset(across, height, -left - shift * width, 0, width, height);
    cam.position.copy(pos);
    cam.lookAt(look);
    if (this.view.at !== "eye") {
      cam.translateX(this.lean.x * 0.22);
      cam.translateY(-this.lean.y * 0.1);
      cam.lookAt(look);
    }
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    handCam.fov = vertical(this.gun.fov);
    handCam.aspect = cam.aspect;
    handCam.setViewOffset(across, height, -left, 0, width, height);
    handCam.updateProjectionMatrix();
    handCam.updateMatrixWorld();
  }

  private draw() {
    const { gl, scene, cam, screen, place } = this;
    if (!place || this.lost) return;
    this.aim(this.now);
    place.look(cam.position);
    scene.updateMatrixWorld();
    gl.shadowMap.needsUpdate = true;
    this.drawMirror(place);
    gl.setRenderTarget(screen);
    gl.setClearColor(0x100f0e, 1);
    gl.clear();
    gl.render(scene, cam);
    const amount = this.veil.material.uniforms.amount as THREE.IUniform<number>;
    if (this.view.at === "eye") {
      this.veil.visible = false;
      const glass = this.gun.clear && this.hasGlass && this.hands?.actor.root.visible;
      if (glass) this.keepBare();
      gl.clearDepth();
      gl.render(scene, this.handCam);
      if (glass) gl.render(this.over, this.flatCam);
      this.drawPortrait();
      this.veil.visible = true;
    }
    if (this.edgeOn > 0) this.drawEdge();
    if (this.fade > 0) {
      const dim = amount.value;
      amount.value = this.fade;
      gl.render(this.veil, this.flatCam);
      amount.value = dim;
    }
    gl.setRenderTarget(null);
    gl.render(this.copy, this.flatCam);
  }

  private keepBare() {
    const { gl, bare, screen, over } = this;
    if (bare.width !== screen.width || bare.height !== screen.height)
      bare.setSize(screen.width, screen.height);
    (over.material.uniforms.left as THREE.IUniform<number>).value = this.window.left / this.width;
    gl.setRenderTarget(bare);
    gl.render(this.copy, this.flatCam);
    gl.setRenderTarget(screen);
  }

  /** The scene as the water sees it: the camera under the surface, looking up. */
  private drawMirror(place: Place) {
    const water = place.water[0];
    const { quality, cam, mirrorCam, gl } = this;
    if (!water || !quality || quality.water === "plain") return;
    const { level } = water;
    if (cam.position.y <= level) return;
    mirrorCam.copy(cam, false);
    mirrorCam.position.y = 2 * level - cam.position.y;
    cam.getWorldDirection(AT);
    AT.y = -AT.y;
    mirrorCam.up.set(0, 1, 0);
    mirrorCam.lookAt(AT.add(mirrorCam.position));
    mirrorCam.updateMatrixWorld();
    mirrorCam.projectionMatrix.copy(cam.projectionMatrix);
    // Only what is above the surface can be mirrored in it.
    PLANE.set(UP, -level + 0.02).applyMatrix4(mirrorCam.matrixWorldInverse);
    const clip = CLIP.set(PLANE.normal.x, PLANE.normal.y, PLANE.normal.z, PLANE.constant);
    const e = mirrorCam.projectionMatrix.elements;
    const corner = CORNER.set(
      (Math.sign(clip.x) + (e[8] ?? 0)) / (e[0] ?? 1),
      (Math.sign(clip.y) + (e[9] ?? 0)) / (e[5] ?? 1),
      -1,
      (1 + (e[10] ?? 0)) / (e[14] ?? 1),
    );
    clip.multiplyScalar(2 / clip.dot(corner));
    e[2] = clip.x;
    e[6] = clip.y;
    e[10] = clip.z + 1;
    e[14] = clip.w;
    mirrorCam.projectionMatrixInverse.copy(mirrorCam.projectionMatrix).invert();
    place.mirror.uMirror.value.multiplyMatrices(
      mirrorCam.projectionMatrix,
      mirrorCam.matrixWorldInverse,
    );
    mirrorCam.layers.set(WORLD);
    if (quality.water === "all") mirrorCam.layers.enable(ACTORS);
    this.veil.visible = false;
    for (const { mesh } of place.water) mesh.visible = false;
    place.mirrored(true);
    gl.setRenderTarget(this.mirror);
    gl.setClearColor(0, 1);
    gl.clear();
    gl.render(this.scene, mirrorCam);
    place.mirrored(false);
    for (const { mesh } of place.water) mesh.visible = true;
    this.veil.visible = true;
  }

  /** The HUD's own picture of you, drawn into the space the HUD leaves for it. */
  private drawPortrait() {
    const { portrait, gl, faceCam } = this;
    const actor = this.setup && this.figures.get(this.setup.hands.cls)?.actor;
    if (!portrait || !actor) return;
    gl.render(this.under, this.flatCam);
    const { x, y, w, h } = portrait;
    const camera = portrait.camera ?? { fov: 25, angles: [-10, 170, 0], origin: [145, -5, -90] };
    const [ahead = 0, left = 0, up = 0] = camera.origin;
    const [pitch = 0, yaw = 0] = camera.angles;
    const { root } = actor;
    const was = { at: root.position.clone(), turn: root.rotation.clone(), shown: root.visible };
    const layer = actor.meshes[0]?.layers.mask ?? 0;
    // The HUD stands the figure in front of a camera that looks straight ahead;
    // far below the map, so nothing is behind it.
    const eye = AT.copy(this.cam.position);
    eye.y -= 60;
    root.position.set(eye.x + left * INCH, eye.y + up * INCH, eye.z + ahead * INCH);
    root.rotation.set(THREE.MathUtils.degToRad(pitch), THREE.MathUtils.degToRad(yaw), 0, "YXZ");
    root.visible = true;
    root.updateMatrixWorld(true);
    for (const mesh of actor.meshes) mesh.layers.set(PORTRAIT);
    faceCam.aspect = w / h;
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / faceCam.aspect;
    faceCam.fov = THREE.MathUtils.radToDeg(2 * Math.atan(tan));
    faceCam.position.copy(eye);
    faceCam.lookAt(eye.x, eye.y, eye.z + 1);
    faceCam.updateProjectionMatrix();
    faceCam.updateMatrixWorld();
    const ratio = gl.getPixelRatio();
    const box = [x, this.height - y - h, w, h].map((v) => v * ratio) as THREE.Vector4Tuple;
    this.screen.viewport.set(...box);
    this.screen.scissor.set(...box);
    this.screen.scissorTest = true;
    gl.setRenderTarget(this.screen);
    gl.clearDepth();
    gl.render(this.scene, faceCam);
    this.screen.viewport.set(0, 0, this.screen.width, this.screen.height);
    this.screen.scissorTest = false;
    gl.setRenderTarget(this.screen);
    root.position.copy(was.at);
    root.rotation.copy(was.turn);
    root.visible = was.shown;
    root.updateMatrixWorld(true);
    for (const mesh of actor.meshes) mesh.layers.mask = layer;
  }

  /** Draws one figure alone, in one colour. */
  private async quiet() {
    const wait = () =>
      !this.ready ||
      this.held ||
      this.lost ||
      document.hidden ||
      this.busy ||
      performance.now() - this.seen < 300;
    while (!this.gone && wait()) await new Promise((next) => setTimeout(next, 100));
    if (this.gone) throw new Error("The scene was closed.");
  }

  private async still(cls: ClassId, worn: Worn, size: number): Promise<ImageBitmap> {
    await this.quiet();
    const actor = new Actor(
      readPack(await this.source.character(cls, worn.item, worn.look)),
      worn.item,
    );
    const side = THREE.MathUtils.clamp(Math.round(size * this.gl.getPixelRatio()), 16, 1024);
    const target = new THREE.WebGLRenderTarget(side, side, { samples: 4 });
    try {
      actor.setLayer(STILL);
      for (const mesh of actor.meshes) mesh.castShadow = false;
      await this.upload(actor.pictures());
      await this.quiet();
      this.drawStill(actor, worn.item !== null, target);
      const pixels = new Uint8Array(side * side * 4);
      await this.gl.readRenderTargetPixelsAsync(target, 0, 0, side, side, pixels);
      return await createImageBitmap(new ImageData(upright(pixels, side), side, side));
    } finally {
      target.dispose();
      actor.dispose();
    }
  }

  private drawStill(actor: Actor, weapon: boolean, target: THREE.WebGLRenderTarget) {
    const { gl, scene, stillCam } = this;
    const { root } = actor;
    actor.play(weapon ? "stand" : "idle", 0);
    // Far below the map, out of everyone's shadow.
    actor.place([0, -500, 0], 0, null);
    actor.update(0);
    actor.light(STILL_LIGHT, 1, 1);
    scene.add(root);
    root.updateMatrixWorld(true);
    const from = new THREE.Vector3(0.35, 0.12, 1);
    const tan = Math.tan(THREE.MathUtils.degToRad(stillCam.fov / 2));
    if (weapon && actor.arms.meshes.length) {
      for (const mesh of actor.body.meshes) mesh.visible = false;
      from.set(-1, 0.22, 0.35).normalize();
      stillCam.position.copy(root.position).add(from);
      stillCam.lookAt(root.position);
      stillCam.updateMatrixWorld();
      const box = actor.weaponFrom(stillCam.matrixWorldInverse);
      const size = box.getSize(new THREE.Vector3());
      box.getCenter(stillCam.position);
      stillCam.position.z = box.max.z + (Math.max(size.x, size.y, 0.05) * 0.54) / tan;
      stillCam.position.applyMatrix4(stillCam.matrixWorld);
    } else {
      const face = new THREE.Vector3(0, -498.4, 0);
      if (actor.head) face.setFromMatrixPosition(actor.head.matrixWorld);
      const top = Math.max(face.y + 0.24, actor.top - 500) + 0.04;
      const half = Math.min(0.9, (top - face.y + 0.5) / 2);
      face.y = top - half;
      stillCam.position.copy(face).addScaledVector(from.normalize(), half / tan);
      stillCam.lookAt(face);
    }
    stillCam.updateMatrixWorld();
    const { uSunDir, uSunColor, uExposure, uShine, uCoarse } = castUniforms;
    const was = {
      dir: uSunDir.value.clone(),
      color: uSunColor.value.clone(),
      rest: [uExposure.value, uShine.value, uCoarse.value],
    };
    uSunDir.value
      .copy(from)
      .add(AT.set(0.3, 0.8, 0.3))
      .normalize();
    uSunColor.value.setRGB(0.9, 0.86, 0.8);
    [uExposure.value, uShine.value, uCoarse.value] = [1, 1, 0];
    gl.shadowMap.needsUpdate = false;
    gl.setRenderTarget(target);
    gl.setClearColor(0, 0);
    gl.clear();
    gl.render(scene, stillCam);
    gl.setRenderTarget(null);
    uSunDir.value.copy(was.dir);
    uSunColor.value.copy(was.color);
    [uExposure.value = 1, uShine.value = 1, uCoarse.value = 0] = was.rest;
    root.removeFromParent();
  }

  private silhouette(actor: Actor, camera: THREE.Camera, layer: number, color: THREE.Material) {
    const { scene, gl } = this;
    const { mask } = camera.layers;
    const hidden = scene.children.filter((o) => o.visible && o !== actor.root);
    for (const o of hidden) o.visible = false;
    camera.layers.set(layer);
    scene.overrideMaterial = color;
    gl.render(scene, camera);
    scene.overrideMaterial = null;
    camera.layers.mask = mask;
    for (const o of hidden) o.visible = true;
  }

  /** A line around whatever the pointer is on, drawn from its silhouette. */
  private drawEdge() {
    const { gl } = this;
    const gun = this.edgeFor === "gun";
    const actor = gun ? this.hands?.actor : this.figures.get(this.edgeFor as ClassId)?.actor;
    if (!actor?.root.visible) return;
    gl.setRenderTarget(this.mask);
    gl.setClearColor(0, 1);
    gl.clearColor();
    this.silhouette(actor, gun ? this.handCam : this.cam, gun ? HAND : ACTORS, this.white);
    gl.setRenderTarget(this.screen);
    (this.edge.material.uniforms.amount as THREE.IUniform<number>).value = this.edgeOn;
    gl.render(this.edge, this.flatCam);
  }

  /** Whether this very pixel shows the figure. */
  private touches(
    actor: Actor,
    camera: THREE.PerspectiveCamera,
    layer: number,
    x: number,
    y: number,
  ): boolean {
    const { gl, pixel } = this;
    const { left, across } = this.window;
    camera.setViewOffset(across, this.height, Math.floor(x) - left, Math.floor(y), 1, 1);
    gl.setRenderTarget(this.pickSpot);
    gl.setClearColor(0, 1);
    gl.clear();
    this.silhouette(actor, camera, layer, this.white);
    gl.readRenderTargetPixels(this.pickSpot, 0, 0, 1, 1, pixel);
    gl.setRenderTarget(null);
    this.aim(this.now);
    return (pixel[0] ?? 0) > 127;
  }
}

const STILL_LIGHT: AmbientCube = [
  [0.3, 0.3, 0.32],
  [0.3, 0.3, 0.32],
  [0.42, 0.42, 0.44],
  [0.2, 0.19, 0.18],
  [0.32, 0.32, 0.33],
  [0.26, 0.26, 0.28],
];

/** Turns pixels read from the card the right way up, with colour no longer weighed by alpha. */
export function upright(pixels: Uint8Array, side: number): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(pixels.length);
  for (let y = 0; y < side; y++) {
    const row = (side - 1 - y) * side * 4;
    for (let i = 0; i < side * 4; i += 4) {
      const alpha = pixels[row + i + 3] ?? 0;
      if (!alpha) continue;
      const at = y * side * 4 + i;
      for (let k = 0; k < 3; k++) out[at + k] = ((pixels[row + i + k] ?? 0) * 255) / alpha;
      out[at + 3] = alpha;
    }
  }
  return out;
}

const UP = new THREE.Vector3(0, 1, 0);
const HALF_TURN = new THREE.Quaternion().setFromAxisAngle(UP, Math.PI);
const AT = new THREE.Vector3();
const RAY = new THREE.Vector3();
const PLANE = new THREE.Plane();
const CLIP = new THREE.Vector4();
const CORNER = new THREE.Vector4();
const BOUNDS = new THREE.Sphere();
