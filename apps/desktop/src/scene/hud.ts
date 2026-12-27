/**
 * Draws a TF2 HUD on a see-through canvas, from the pack the app builds out of the HUD's own files.
 *
 * Layout follows the game: a screen is 480 units tall, positions are cut to whole pixels, siblings
 * can be pinned to each other, and children are clipped to their parent and stacked by `z`.
 */
import { type Box, blend, css, type Glyph, join, meet, type Rgba, softText, WHITE } from "./hudInk";
import { readPack } from "./pack";

/** Corner size in the texture, then on screen. */
type Slices = [number, number, number, number];
type Look = {
  x?: string;
  y?: string;
  w?: string;
  h?: string;
  visible?: boolean;
  alpha?: number;
  color?: Rgba;
  back?: Rgba;
  font?: string;
  tex?: number;
};
type Panel = Look & {
  name: string;
  kind: "panel" | "label" | "image" | "fill" | "model" | "team";
  z?: number;
  inParent?: boolean;
  /** The sibling, this panel's corner, and the sibling's corner. */
  pin?: [string, number, number];
  on?: Partial<Record<Condition, Look>>;
  when?: "clip" | "noclip" | "health" | "lowammo";
  border?: { tex?: number; color?: Rgba; slices?: Slices; lines?: Rgba[][] };
  round?: number;
  text?: string;
  align?: number;
  inset?: [number, number];
  insetScales?: boolean;
  upper?: boolean;
  fit?: boolean;
  fill?: Rgba;
  slices?: Slices;
  crop?: [number, number, number, number];
  camera?: HudCamera;
  health?: { grow: number; warn: number; color: Rgba };
  points?: { gap: [number, number]; off: number; icon: Panel; tex: Record<string, number> };
  team?: TeamRow;
  /** The element the game puts this one in, whose box moves and cuts it. */
  parent?: Panel;
  lead?: string;
  kids?: Panel[];
};
type Condition = "low" | "over";
type Side = { grow: string; from: string; span: number; back: Rgba };
type TeamRow = {
  max: number;
  gap: [number, number];
  blu: Side;
  red: Side;
  bar: Rgba;
  tex: Record<string, number>;
  panel: Panel;
};
type Face = {
  file?: number;
  name?: string;
  px: number;
  a: number;
  d: number;
  blur: number;
  scan: number;
  shadow: boolean;
  outline: boolean;
  bold: boolean;
  italic: boolean;
  range: [number, number];
  bitmap?: { tex?: number; scale: [number, number]; glyphs: Record<string, number[]> };
};
type PictureInfo = {
  view: number;
  width: number;
  height: number;
  bounds: [number, number, number, number];
};
type HudFile = {
  parts: Record<RegionId, Panel>;
  faces: Record<string, Face>;
  files: { view: number; key: string }[];
  pictures: PictureInfo[];
  corners: (number | null)[];
  /** The picture whose alpha lays the place back over the weapon, in HUDs that do so. */
  clear?: number;
};

export type Team = "red" | "blu";
/** The camera a HUD asks for, in the game's units and degrees. */
export type HudCamera = { fov: number; angles: number[]; origin: number[] };
export type RegionId = "health" | "ammo" | "class" | "points" | "timer";
export type Region = {
  id: RegionId;
  label: string;
  /** CSS pixels. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** The point that stays where it is while the part is resized. */
  still: { x: number; y: number };
  /** The HUD leaves this rectangle for the 3D character. */
  camera?: HudCamera;
};
export type HudState = {
  health: number;
  maxHealth?: number;
  ammo: number;
  /** null: a weapon without a clip, whose only number is `ammo`. */
  reserve: number | null;
  maxClip?: number;
  maxReserve?: number;
  /** Seconds, or text such as "5:17". */
  timer: number | string;
  /** Owner of each control point from left to right. */
  points?: { owner: Team | "neutral"; locked?: boolean }[];
  /** Portraits beside the timer: class names, or "silhouette" for an enemy not seen yet. */
  players?: Record<Team, string[]>;
};
export type Hud = {
  /** The same for the same files. */
  id: string;
  file: HudFile;
  images: ImageBitmap[];
  tints: Map<string, HTMLCanvasElement>;
};

/** RED Soldier with a Rocket Launcher, middle of a 5-point round. */
export const defaultState: HudState = {
  health: 200,
  maxHealth: 200,
  ammo: 4,
  reserve: 20,
  maxClip: 4,
  maxReserve: 20,
  timer: "5:17",
  points: [
    { owner: "blu", locked: true },
    { owner: "blu", locked: true },
    { owner: "neutral" },
    { owner: "red", locked: true },
    { owner: "red", locked: true },
  ],
  players: {
    blu: Array(6).fill("silhouette"),
    red: ["soldier", "heavy", "medic", "demoman", "scout", "engineer"],
  },
};

const LABELS: Record<RegionId, string> = {
  health: "Health",
  ammo: "Ammo",
  class: "Class",
  points: "Control points",
  timer: "Round timer",
};
const ORDER: RegionId[] = ["class", "health", "ammo", "points", "timer"];
/** What the game falls back to: Tahoma on Windows, DejaVu Sans on Linux. */
const FALLBACK = 'Tahoma, "DejaVu Sans", sans-serif';

const fonts = new Map<string, Promise<unknown>>();
const family = (key: string) => `hud-${key}`;

function loadFont(key: string, bytes: Uint8Array): Promise<unknown> {
  let job = fonts.get(key);
  if (!job) {
    const face = new FontFace(family(key), bytes.slice());
    document.fonts.add(face);
    // A font the browser refuses leaves the text in the fallback font.
    job = face.load().catch(() => {
      document.fonts.delete(face);
      return null;
    });
    fonts.set(key, job);
  }
  return job;
}

/** The name to use a HUD's font by, or null when the browser refuses it. */
export async function loadHudFont(input: ArrayBuffer): Promise<string | null> {
  const bytes = new Uint8Array(input);
  const key = fingerprint(bytes);
  return (await loadFont(key, bytes)) ? family(key) : null;
}

function fingerprint(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193);
  return (hash >>> 0).toString(16);
}

export async function readHud(input: ArrayBuffer): Promise<Hud> {
  const bytes = new Uint8Array(input);
  const pack = readPack(bytes);
  const file = pack.extras.hud as HudFile | undefined;
  if (!file?.parts) throw new Error("This pack has no HUD in it.");
  const [images] = await Promise.all([
    Promise.all(
      file.pictures.map((p) =>
        createImageBitmap(new Blob([pack.view(p.view).slice()], { type: "image/png" })),
      ),
    ),
    Promise.all(file.files.map((f) => loadFont(f.key, pack.view(f.view)))),
  ]);
  return { id: `hud-${fingerprint(bytes)}`, file, images, tints: new Map() };
}

/** The share of a panel each pin corner stands for: the corners, then the middles of the sides. */
const PINS: [number, number][] = [
  [0, 0],
  [1, 0],
  [0, 1],
  [1, 1],
  [0.5, 0],
  [1, 0.5],
  [0.5, 1],
  [0, 0.5],
];

type HealthLook = { fraction: number; fill: Rgba; show: boolean; grow: number; color: Rgba };

class Painter {
  readonly screen: Box;
  /** Pixels per HUD unit. */
  readonly unit: number;
  /** Pixels per pixel of a 1080-line screen, for sizes the game keeps in raw pixels. */
  readonly px: number;
  /** Where the current part has drawn so far. */
  ink: Box | null = null;
  model: { box: Box; camera: HudCamera } | null = null;
  still = { x: 0, y: 0 };
  private condition: Condition | null = null;
  private vars: Record<string, string> = {};
  private healthLook: HealthLook | null = null;
  private lead: string | undefined;

  constructor(
    private readonly ctx: CanvasRenderingContext2D,
    private readonly hud: Hud,
    w: number,
    h: number,
    private readonly state: HudState,
  ) {
    this.screen = { x: 0, y: 0, w, h };
    this.unit = h / 480;
    this.px = h / 1080;
  }

  draw(id: RegionId) {
    this.ink = null;
    this.model = null;
    this.condition = null;
    this.vars = {};
    const part = this.hud.file.parts[id];
    const around = part.parent ? this.box(part.parent, this.screen, []) : this.screen;
    const clip = meet(around, this.screen);
    const root = this.box(part, around, []);
    this.still = { x: root.x, y: root.y };
    this.lead = part.lead;
    if (id === "points") this.points(part, around, clip);
    else {
      if (id === "health") this.health(part);
      else if (id === "ammo") this.ammo();
      else if (id === "timer") this.timer();
      this.panel(part, around, [], clip, 1);
    }
    this.healthLook = null;
  }

  // ----- layout -----
  private scaled(units: number) {
    return Math.trunc(units * this.unit + (units < 0 ? -1e-6 : 1e-6));
  }

  private size(text: string | undefined, whole: number, other: number): number {
    if (!text) return 0;
    const n = parseFloat(text.replace(/^[a-z]+/, "")) || 0;
    if (text[0] === "f") return whole - this.scaled(n);
    if (text[0] === "o") return Math.trunc(other * n);
    if (text[0] === "p") return Math.trunc(whole * n);
    return this.scaled(Math.trunc(n));
  }

  private position(text: string | undefined, own: number, whole: number): number {
    let total = 0;
    for (const [all, sign, edge, unit, value] of (text ?? "").matchAll(
      /([+-](?=[\d.rcsp]))?([rc]?)([sp]?)([+-]?[\d.]*)/g,
    )) {
      if (!all) continue;
      const n = parseFloat(value) || 0;
      const part =
        unit === "s"
          ? Math.trunc(own * n)
          : unit === "p"
            ? Math.trunc(whole * n)
            : this.scaled(Math.trunc(n));
      const at = edge === "r" ? whole - part : edge === "c" ? Math.trunc(whole / 2) + part : part;
      total += sign === "-" ? -at : at;
    }
    return total;
  }

  private box(p: Panel, parent: Box, siblings: Panel[], depth = 0): Box {
    const whole = p.inParent ? parent : this.screen;
    let w = 0;
    let h = 0;
    if (p.w?.[0] === "o") {
      h = this.size(p.h, whole.h, 0);
      w = this.size(p.w, whole.w, h);
    } else {
      w = this.size(p.w, whole.w, 0);
      h = this.size(p.h, whole.h, w);
    }
    const pin = p.pin;
    const target = pin && depth < 8 && siblings.find((s) => s.name === pin[0] && s !== p);
    const x = this.position(p.x, w, whole.w);
    const y = this.position(p.y, h, whole.h);
    if (!pin || !target) return { x: parent.x + x, y: parent.y + y, w, h };
    // The offset pushes away from the sibling's corner, outwards.
    const at = this.box(target, parent, siblings, depth + 1);
    const mine = PINS[pin[1]] ?? PINS[0];
    const theirs = PINS[pin[2]] ?? PINS[0];
    return {
      x: at.x + Math.trunc(at.w * theirs[0]) - Math.trunc(w * mine[0]) + (theirs[0] ? x : -x),
      y: at.y + Math.trunc(at.h * theirs[1]) - Math.trunc(h * mine[1]) + (theirs[1] ? y : -y),
      w,
      h,
    };
  }

  // ----- drawing -----
  private mark(box: Box, clip: Box, alpha: number) {
    const seen = meet(meet(box, clip), this.screen);
    // Faint and near full-screen pieces say little about where a part is.
    if (alpha < 0.06 || seen.w < 1 || seen.h < 1) return;
    if (seen.w * seen.h > this.screen.w * this.screen.h * 0.5) return;
    this.ink = join(this.ink, seen);
  }

  private fill(box: Box, color: Rgba, clip: Box, alpha: number) {
    if (!color[3] || !alpha) return;
    this.ctx.globalAlpha = 1;
    this.ctx.fillStyle = css(blend(color, alpha));
    this.ctx.fillRect(box.x, box.y, box.w, box.h);
    this.mark(box, clip, (alpha * color[3]) / 255);
  }

  private tinted(tex: number, c: Rgba): CanvasImageSource {
    const image = this.hud.images[tex];
    if (c[0] === 255 && c[1] === 255 && c[2] === 255) return image;
    const key = `${tex}|${c[0]},${c[1]},${c[2]}`;
    let canvas = this.hud.tints.get(key);
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const g = canvas.getContext("2d");
      if (!g) return image;
      g.drawImage(image, 0, 0);
      g.globalCompositeOperation = "multiply";
      g.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`;
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.globalCompositeOperation = "destination-in";
      g.drawImage(image, 0, 0);
      this.hud.tints.set(key, canvas);
    }
    return canvas;
  }

  /** `cut` is the part of the picture used: left, top, right, bottom, from 0 to 1. */
  private picture(
    tex: number | null | undefined,
    box: Box,
    color: Rgba,
    clip: Box,
    alpha: number,
    slices?: Slices,
    cut: [number, number, number, number] = [0, 0, 1, 1],
  ) {
    const image = tex == null ? undefined : this.hud.images[tex];
    if (tex == null || !image || box.w < 1 || box.h < 1) return;
    const info = this.hud.file.pictures[tex];
    const source = this.tinted(tex, color);
    const { width: W, height: H } = image;
    const ctx = this.ctx;
    ctx.globalAlpha = (alpha * color[3]) / 255;
    ctx.imageSmoothingEnabled = true;
    // Slices shrink by very different amounts across and down, and smoother settings smear them.
    ctx.imageSmoothingQuality = slices ? "low" : "high";
    if (slices) {
      const across = (slices[0] / info.width) * W;
      const down = (slices[1] / info.height) * H;
      const cw = Math.min(this.scaled(slices[2]), Math.floor(box.w / 2));
      const ch = Math.min(this.scaled(slices[3]), Math.floor(box.h / 2));
      const sx = [0, across, W - across, W];
      const sy = [0, down, H - down, H];
      const dx = [box.x, box.x + cw, box.x + box.w - cw, box.x + box.w];
      const dy = [box.y, box.y + ch, box.y + box.h - ch, box.y + box.h];
      for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) {
          const from = [sx[i], sy[j], sx[i + 1] - sx[i], sy[j + 1] - sy[j]] as const;
          const to = [dx[i], dy[j], dx[i + 1] - dx[i], dy[j + 1] - dy[j]] as const;
          if (from[2] > 0 && from[3] > 0 && to[2] > 0 && to[3] > 0) {
            ctx.drawImage(source, ...from, ...to);
          }
        }
      }
    } else {
      const [u, v] = [cut[2] - cut[0], cut[3] - cut[1]];
      if (u <= 0 || v <= 0) return;
      ctx.drawImage(source, cut[0] * W, cut[1] * H, u * W, v * H, box.x, box.y, box.w, box.h);
    }
    const [l, t, r, b] = info.bounds;
    const kx = box.w / (cut[2] - cut[0]);
    const ky = box.h / (cut[3] - cut[1]);
    const seen = {
      x: box.x + (Math.max(l, cut[0]) - cut[0]) * kx,
      y: box.y + (Math.max(t, cut[1]) - cut[1]) * ky,
      w: (Math.min(r, cut[2]) - Math.max(l, cut[0])) * kx,
      h: (Math.min(b, cut[3]) - Math.max(t, cut[1])) * ky,
    };
    this.mark(seen, clip, ctx.globalAlpha);
  }

  /** A plate whose corners are the HUD's own little pictures, each on or off by itself. */
  private plate(box: Box, color: Rgba, clip: Box, alpha: number, round: number) {
    const r = Math.min(Math.max(2, Math.round(8 * this.px)), box.w >> 1, box.h >> 1);
    if (!round || r < 1) return this.fill(box, color, clip, alpha);
    const ctx = this.ctx;
    const flat = blend(color, alpha);
    ctx.globalAlpha = 1;
    ctx.fillStyle = css(flat);
    ctx.fillRect(box.x, box.y + r, box.w, box.h - 2 * r);
    ctx.fillRect(box.x + r, box.y, box.w - 2 * r, r);
    ctx.fillRect(box.x + r, box.y + box.h - r, box.w - 2 * r, r);
    this.hud.file.corners.forEach((tex, i) => {
      const x = i % 2 ? box.x + box.w - r : box.x;
      const y = i > 1 ? box.y + box.h - r : box.y;
      if (round & (1 << i) && tex !== null) {
        const [cr, cg, cb] = flat.map(Math.round);
        ctx.globalAlpha = flat[3] / 255;
        ctx.drawImage(this.tinted(tex, [cr, cg, cb, 255]), x, y, r, r);
      } else if (!(round & (1 << i))) {
        ctx.globalAlpha = 1;
        ctx.fillRect(x, y, r, r);
      }
    });
    this.mark(box, clip, (alpha * color[3]) / 255);
  }

  private lines(lines: Rgba[][], box: Box, clip: Box, alpha: number) {
    const n = Math.max(1, Math.round(this.px));
    lines.forEach((side, s) => {
      side.forEach((color, i) => {
        const from = s % 2 ? (i + 1) * -n : i * n;
        const line =
          s < 2
            ? { x: box.x + (s === 1 ? box.w : 0) + from, y: box.y, w: n, h: box.h }
            : { x: box.x, y: box.y + (s === 3 ? box.h : 0) + from, w: box.w, h: n };
        this.fill(line, color, clip, alpha);
      });
    });
  }

  private place(p: Panel, box: Box, w: number, h: number) {
    const align = p.align ?? 3;
    const [ix, iy] = (p.inset ?? [0, 0]).map((n) =>
      p.insetScales ? this.scaled(n) : Math.trunc(n * this.px),
    );
    const col = align % 3;
    const row = Math.floor(align / 3);
    return {
      x:
        box.x +
        (col === 0 ? ix : col === 1 ? Math.trunc((box.w - w) / 2) : Math.trunc(box.w - w) - ix),
      y: box.y + (row === 0 ? 0 : row === 1 ? Math.trunc((box.h - h) / 2) : box.h - h) + iy,
    };
  }

  private text(p: Panel, box: Box, clip: Box, alpha: number) {
    const face = p.font ? this.hud.file.faces[p.font] : undefined;
    let text = (p.text ?? "").replace(
      /%(\w+)%/g,
      (_, k: string) => this.vars[k.toLowerCase()] ?? "",
    );
    if (p.upper) text = text.toUpperCase();
    const color = p.color ?? WHITE;
    if (!face || !text || !color[3] || !alpha) return;
    if (face.bitmap) return this.bitmapText(p, face, text, box, clip, alpha);
    const ctx = this.ctx;
    const tall = face.px * this.px;
    const style = `${face.italic ? "italic " : ""}${face.name && face.bold ? "bold " : ""}`;
    const own = face.name
      ? `${JSON.stringify(face.name)}, ${FALLBACK}`
      : `"${family(this.hud.file.files[face.file ?? 0]?.key ?? "")}", ${FALLBACK}`;
    let { a, d } = face;
    if (face.name) {
      ctx.font = `${style}100px ${own}`;
      const m = ctx.measureText("0");
      a = (m.fontBoundingBoxAscent || 93) / 100;
      d = (m.fontBoundingBoxDescent || 24) / 100;
    }
    const raw = (n: number) => Math.max(1, Math.round(n * this.px));
    const outline = face.outline ? raw(1) : 0;
    const effects = (face.shadow ? raw(1) : 0) + 2 * outline;
    // A font's size is the height of its whole line.
    const em = tall / (a + d);
    const main = `${style}${em}px ${own}`;
    const other = `${style}${em}px ${FALLBACK}`;
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    ctx.fontKerning = "none";
    let wide = 0;
    const glyphs = [...text].map((char): Glyph => {
      const code = char.codePointAt(0) ?? 0;
      const font = code < face.range[0] || code > face.range[1] ? other : main;
      ctx.font = font;
      const at = wide;
      wide += Math.round(ctx.measureText(char).width);
      return { char, at, font };
    });
    const { x, y } = this.place(p, box, wide, Math.round(tall) + effects);
    const base = y + outline + Math.round(a * em);
    ctx.globalAlpha = 1;
    if (face.blur || face.scan > 1) {
      const blur = face.blur ? raw(face.blur) : 0;
      const pad = blur * 2 + 2;
      const shade: Rgba = [color[0], color[1], color[2], color[3] * alpha];
      const size = { w: wide, h: tall, base: base - y, pad };
      ctx.drawImage(
        softText(glyphs, size, shade, blur, Math.round(face.scan * this.px)),
        x - pad,
        y - pad,
      );
    } else {
      const black = css(blend([0, 0, 0, color[3]], alpha));
      const put = (dx: number, dy: number) => {
        for (const glyph of glyphs) {
          ctx.font = glyph.font;
          ctx.fillText(glyph.char, x + glyph.at + dx, base + dy);
        }
      };
      if (outline) {
        ctx.strokeStyle = black;
        ctx.lineWidth = outline * 2;
        ctx.lineJoin = "round";
        for (const glyph of glyphs) {
          ctx.font = glyph.font;
          ctx.strokeText(glyph.char, x + glyph.at, base);
        }
      }
      if (face.shadow) {
        ctx.fillStyle = black;
        put(raw(1), raw(1));
      }
      ctx.fillStyle = css(blend(color, alpha));
      put(0, 0);
      if (face.bold && !face.name) put(raw(1), 0);
    }
    ctx.font = main;
    const m = ctx.measureText(text);
    const [up, down] = [m.actualBoundingBoxAscent, m.actualBoundingBoxDescent];
    this.mark({ x, y: base - up, w: wide, h: up + down }, clip, (alpha * color[3]) / 255);
  }

  private bitmapText(p: Panel, face: Face, text: string, box: Box, clip: Box, alpha: number) {
    const { tex, scale, glyphs } = face.bitmap as NonNullable<Face["bitmap"]>;
    const info = tex === undefined ? undefined : this.hud.file.pictures[tex];
    if (!info) return;
    const [sx, sy] = scale.map((s) => s * this.px);
    const list = [...text].flatMap((char) => (glyphs[char] ? [glyphs[char]] : []));
    const wide = list.reduce((sum, g) => sum + (g[4] + g[5] + g[6]) * sx, 0);
    const at = this.place(p, box, wide, face.px * this.px);
    for (const [gx, gy, w, h, before, width, after] of list) {
      const to = { x: at.x + before * sx, y: at.y, w: w * sx, h: h * sy };
      const [W, H] = [info.width, info.height];
      this.picture(tex, to, p.color ?? WHITE, clip, alpha, undefined, [
        gx / W,
        gy / H,
        (gx + w) / W,
        (gy + h) / H,
      ]);
      at.x += (before + width + after) * sx;
    }
  }

  private within(box: Box, clip: Box, draw: (clip: Box) => void) {
    const inner = meet(box, clip);
    if (inner.w <= 0 || inner.h <= 0) return;
    this.ctx.save();
    this.ctx.beginPath();
    this.ctx.rect(inner.x, inner.y, inner.w, inner.h);
    this.ctx.clip();
    draw(inner);
    this.ctx.restore();
  }

  private panel(from: Panel, parent: Box, siblings: Panel[], clip: Box, alpha: number, at?: Box) {
    const p = this.condition && from.on ? { ...from, ...from.on[this.condition] } : from;
    let box = at ?? this.box(p, parent, siblings);
    let color = p.color ?? WHITE;
    let show = p.visible ?? true;
    const swell = (by: number) => {
      const n = Math.round(by * this.px);
      if (box.w > 0) box = { x: box.x - n, y: box.y - n, w: box.w + 2 * n, h: box.h + 2 * n };
    };
    const look = this.healthLook;
    if (p.when === "health") {
      show = !!look?.show;
      if (look) {
        swell(look.grow);
        color = look.color;
      }
    } else if (p.when === "lowammo") {
      show = this.condition === "low";
      swell(5);
    } else if (p.when) show = (p.when === "clip") === (this.state.reserve !== null);
    if (p.when === "clip" || p.when === "noclip") show &&= from.on?.low?.visible !== false;
    const strength = (alpha * (p.alpha ?? 255)) / 255;
    if (!show || strength <= 0) return;
    this.within(box, clip, (inner) => {
      const border = p.border;
      if (border?.tex !== undefined) {
        this.picture(border.tex, box, border.color ?? WHITE, inner, strength, border.slices);
      }
      if (p.back) this.plate(box, p.back, inner, strength, p.round ?? 0);
      if (p.fill) this.fill(box, p.fill, inner, strength);
      if (p.kind === "image") this.image(p, box, color, inner, strength);
      else if (p.kind === "fill" && look) {
        const top = Math.trunc(box.h * (1 - look.fraction));
        const part = { ...box, y: box.y + top, h: box.h - top };
        const cut: [number, number, number, number] = [0, 1 - look.fraction, 1, 1];
        this.picture(p.tex, part, look.fill, inner, strength, undefined, cut);
      } else if (p.kind === "label") this.text(p, box, inner, strength);
      else if (p.kind === "model" && p.camera) this.model ??= { box: inner, camera: p.camera };
      else if (p.kind === "team" && p.team) this.team(p.team, box, inner, strength);
      this.children(p, box, inner, strength);
      if (border?.lines) this.lines(border.lines, box, inner, strength);
    });
  }

  private image(p: Panel, box: Box, color: Rgba, clip: Box, alpha: number) {
    const info = p.tex === undefined ? undefined : this.hud.file.pictures[p.tex];
    if (!info) return;
    const { width, height } = info;
    const c = p.crop;
    const own = {
      x: box.x,
      y: box.y,
      w: Math.round(width * this.px),
      h: Math.round(height * this.px),
    };
    this.picture(
      p.tex,
      p.fit || p.slices ? box : own,
      color,
      clip,
      alpha,
      p.slices,
      c && [
        c[0] / width,
        c[1] / height,
        Math.min(1, (c[0] + c[2]) / width),
        Math.min(1, (c[1] + c[3]) / height),
      ],
    );
  }

  /** Higher `z` on top. Parts that share one above zero stack in reverse, as the game inserts them. */
  private children(p: Panel, box: Box, clip: Box, alpha: number) {
    const kids = p.kids ?? [];
    const lead = this.lead && kids.find((k) => k.name === this.lead);
    if (lead) {
      const { x, y } = this.box(lead, box, kids);
      this.still = { x, y };
      this.lead = undefined;
    }
    kids
      .map((kid, i) => ({ kid, z: kid.z ?? 0, i }))
      .sort((m, n) => m.z - n.z || (m.z > 0 ? n.i - m.i : m.i - n.i))
      .forEach(({ kid }) => {
        this.panel(kid, box, kids, clip, alpha);
      });
  }

  // ----- the parts -----
  private health(p: Panel) {
    const { grow, warn, color } = p.health ?? { grow: 25, warn: 0.49, color: [255, 0, 0, 255] };
    const max = this.state.maxHealth ?? 200;
    const now = this.state.health;
    const over = now > max;
    const low = !over && now < max * warn;
    this.condition = over ? "over" : low ? "low" : null;
    this.vars = { health: String(now), maxhealth: max - now >= 5 ? String(max) : "" };
    const share = over
      ? Math.min((now - max) / (max * 0.5), 1)
      : low
        ? (max * warn - now) / (max * warn)
        : 0;
    this.healthLook = {
      fraction: Math.max(0, Math.min(1, now / max)),
      fill: low ? (color as Rgba) : WHITE,
      show: over || low,
      grow: share * grow,
      color: low ? (color as Rgba) : WHITE,
    };
  }

  private ammo() {
    const { ammo, reserve, maxClip = 4, maxReserve = 20 } = this.state;
    const share = reserve === null ? ammo / maxReserve : (ammo + reserve) / (maxClip + maxReserve);
    this.condition = share < 0.4 ? "low" : null;
    this.vars = { ammo: String(ammo), ammoinreserve: String(reserve ?? "") };
  }

  private timer() {
    const t = this.state.timer;
    const clock = (s: number) =>
      `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
    this.vars = { timer: typeof t === "number" ? clock(t) : t };
  }

  /** A row in the middle of the bottom of the screen, counted from the element around it. */
  private points(p: Panel, around: Box, clip: Box) {
    const points = p.points;
    if (!points) return;
    const list = this.state.points ?? defaultState.points ?? [];
    const icon = this.box(points.icon, around, []);
    const gap = this.scaled(points.gap[0]);
    const wide = list.length * (icon.w + gap) + gap;
    const x = around.x + Math.trunc((this.screen.w - wide) / 2) + gap;
    const foot = around.y + this.screen.h;
    const y = foot - this.scaled(points.gap[1]) - this.scaled(points.off) - icon.h;
    this.still = { x: around.x + this.screen.w / 2, y: foot };
    list.forEach((point, i) => {
      const box = { x: x + i * (icon.w + gap), y, w: icon.w, h: icon.h };
      const tex = points.tex[point.owner + (point.locked ? "_locked" : "")];
      this.within(box, clip, (inner) => {
        this.picture(tex ?? points.tex[point.owner], box, WHITE, inner, 1);
        this.children(points.icon, box, inner, 1);
      });
    });
  }

  /** The row of class portraits on each side of the timer. */
  private team(row: TeamRow, box: Box, clip: Box, alpha: number) {
    const players = this.state.players ?? { red: [], blu: [] };
    const kept = this.ink;
    const large = Math.max(players.red.length, players.blu.length) > 6;
    const gap = this.scaled(row.gap[large ? 1 : 0]);
    for (const side of ["blu", "red"] as const) {
      const { grow, from, span, back } = row[side];
      const list = players[side];
      if (!list.length) continue;
      const wide = Math.min(
        this.scaled(row.max),
        Math.trunc((this.scaled(span) - gap * (list.length - 1)) / list.length),
      );
      const start = box.x + this.position(from, 0, this.screen.w);
      const h = this.size(row.panel.h, row.panel.inParent ? box.h : this.screen.h, wide);
      list.forEach((who, i) => {
        const x = grow === "west" ? start - (i + 1) * wide - i * gap : start + i * (wide + gap);
        const kids = (row.panel.kids ?? []).map((kid): Panel => {
          if (kid.name === "classimage") return { ...kid, tex: row.tex[who] };
          if (kid.name === "classimagebg") return { ...kid, back, round: 0 };
          if (kid.name !== "healthbar") return kid;
          return who === "silhouette"
            ? { ...kid, visible: false }
            : { ...kid, back: row.bar, round: 0 };
        });
        const slot = { x, y: box.y, w: wide, h };
        this.panel({ ...row.panel, visible: true, kids }, box, [], clip, alpha, slot);
      });
    }
    this.ink = kept;
  }
}

/**
 * Draws the HUD over nothing and returns a tight box for each part. `only` limits the parts drawn,
 * such as `["class"]` on a canvas behind the 3D character and the rest in front of it.
 */
export function drawHud(
  canvas: HTMLCanvasElement,
  hud: Hud,
  state: HudState,
  size: { w: number; h: number; dpr: number },
  only?: RegionId[],
): Region[] {
  const w = Math.max(1, Math.round(size.w * size.dpr));
  const h = Math.max(1, Math.round(size.h * size.dpr));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return [];
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.clearRect(0, 0, w, h);
  const painter = new Painter(ctx, hud, w, h, state);
  const regions: Region[] = [];
  for (const id of ORDER) {
    if (only && !only.includes(id)) continue;
    painter.draw(id);
    const box = painter.model?.box ?? painter.ink;
    if (!box) continue;
    const css = (n: number) => n / size.dpr;
    regions.push({
      id,
      label: LABELS[id],
      x: css(box.x),
      y: css(box.y),
      w: css(box.w),
      h: css(box.h),
      still: { x: css(painter.still.x), y: css(painter.still.y) },
      ...(painter.model && { camera: painter.model.camera }),
    });
  }
  ctx.globalAlpha = 1;
  return regions;
}
