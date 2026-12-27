import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultState, drawHud, type Hud, type HudState, readHud } from "./hud";
import { blend } from "./hudInk";

type Call = { what: string; at: number[]; fill: string };

/** A canvas that writes down what is drawn; every letter is half as wide as it is tall. */
function paper() {
  const calls: Call[] = [];
  const note = (what: string, at: number[]) => calls.push({ what, at, fill: context.fillStyle });
  const context = {
    fillStyle: "",
    font: "",
    globalAlpha: 1,
    fillRect: (...at: number[]) => note("rect", at),
    fillText: (text: string, ...at: number[]) => note(text, at),
    drawImage: (_: unknown, ...at: number[]) => note("picture", at),
    measureText: (text: string) => {
      const size = Number(/([\d.]+)px/.exec(context.font)?.[1]);
      return {
        width: (text.length * size) / 2,
        actualBoundingBoxAscent: size * 0.7,
        actualBoundingBoxDescent: 0,
        fontBoundingBoxAscent: size * 0.8,
        fontBoundingBoxDescent: size * 0.2,
      };
    },
    ...Object.fromEntries(
      ["setTransform", "clearRect", "save", "restore", "beginPath", "rect", "clip"].map((k) => [
        k,
        () => {},
      ]),
    ),
  };
  return { canvas: { getContext: () => context } as unknown as HTMLCanvasElement, calls };
}

const face = { file: 0, px: 45, a: 0.8, d: 0.2, blur: 0, scan: 0, range: [0, 255] };
const part = (name: string, more = {}) => ({ name, kind: "panel", ...more });

function hud(health: object, more = {}): Hud {
  const file = {
    parts: {
      health,
      ammo: part("ammo"),
      class: part("class", {
        w: "100",
        h: "f0",
        kids: [
          {
            name: "figure",
            kind: "model",
            w: "80",
            h: "90",
            y: "20",
            camera: { fov: 54, angles: [0, 0, 0], origin: [1, 2, 3] },
          },
        ],
      }),
      points: part("points"),
      timer: part("timer"),
      ...more,
    },
    faces: { big: face },
    files: [{ view: 0, key: "a" }],
    pictures: [{ view: 0, width: 32, height: 32, bounds: [0.25, 0, 1, 0.5] }],
    corners: [null, null, null, null],
  };
  const images = [{ width: 32, height: 32 }];
  return { id: "x", file, images, tints: new Map() } as unknown as Hud;
}

const label = (more = {}) =>
  part("value", {
    kind: "label",
    w: "60",
    h: "20",
    font: "big",
    text: "%health%",
    color: [255, 255, 255, 255],
    ...more,
  });
const root = (kids: object[], more = {}) =>
  part("health", { x: "c-100", y: "r100", w: "200", h: "80", lead: "value", kids, ...more });
const size = { w: 960, h: 480, dpr: 2 };
const draw = (health: object, state: Partial<HudState> = {}) => {
  const { canvas, calls } = paper();
  const [region] = drawHud(canvas, hud(health), { ...defaultState, ...state }, size, ["health"]);
  return { region, calls };
};

describe("drawHud", () => {
  it("places parts in HUD units, whatever the screen", () => {
    const { region, calls } = draw(root([label({ x: "10", y: "5", align: 0 })]));
    expect(calls.map((c) => c.what)).toEqual(["2", "0", "0"]);
    // Half of 960 less 100, plus 10; 480 less 100, plus 5.
    expect(region?.still).toEqual({ x: 390, y: 385 });
    expect(region?.x).toBe(390);
    expect(calls[0]?.at[0]).toBe(780);
  });

  it("follows pins and positions counted from the panel's own size", () => {
    const plate = part("plate", { w: "40", h: "10", back: [0, 0, 255, 255], x: "20", y: "10" });
    const pinned = part("pinned", {
      w: "20",
      h: "10",
      back: [255, 0, 0, 255],
      y: "2",
      pin: ["plate", 0, 2],
    });
    const middle = part("middle", {
      w: "20",
      h: "10",
      x: "cs-0.5+3",
      inParent: true,
      back: [0, 255, 0, 255],
    });
    const { calls } = draw(root([plate, pinned, middle]));
    const at = (color: string) => calls.find((c) => c.fill === color)?.at.map((n) => n / 2);
    expect(at("rgba(0,0,255,1)")).toEqual([400, 390, 40, 10]);
    expect(at("rgba(255,0,0,1)")).toEqual([400, 402, 20, 10]);
    expect(at("rgba(0,255,0,1)")).toEqual([473, 380, 20, 10]);
  });

  it("moves and cuts a part with the element around it", () => {
    const parent = part("status", { x: "c-300", y: "-20", w: "f0", h: "p0.9" });
    const { region, calls } = draw(root([label({ x: "10", y: "5", align: 0 })], { parent }));
    expect(region?.still).toEqual({ x: 390 + 180, y: 385 - 20 });
    expect(calls[0]?.at[0]).toBe(2 * (390 + 180));
    // The element ends 412 units down, the health box 20 units lower than that.
    const plate = part("plate", { w: "40", h: "80", back: [9, 9, 9, 255] });
    expect(draw(root([plate], { parent })).region).toMatchObject({ y: 360, h: 52 });
    expect(draw(root([plate], { parent: { ...parent, x: "2000" } })).region).toBeUndefined();
  });

  it("keeps control points on the bottom of the screen", () => {
    const icon = part("icon", { w: "20", h: "20" });
    const points = { gap: [9, 7], off: 0, icon, tex: { neutral: 0 } };
    const at = (more: object) => {
      const { canvas } = paper();
      const row = part("points", { x: "50", y: "9999", points, ...more });
      const state = { ...defaultState, points: [{ owner: "neutral" as const }] };
      return drawHud(canvas, hud(root([]), { points: row }), state, size, ["points"])[0];
    };
    expect(at({})).toMatchObject({ y: 480 - 7 - 20, still: { x: 480, y: 480 } });
    const moved = at({
      points: { ...points, off: 30 },
      parent: part("x", { x: "-15", w: "f0", h: "480" }),
    });
    expect(moved).toMatchObject({ y: 480 - 7 - 20 - 30, still: { x: 465, y: 480 } });
  });

  it("changes with health", () => {
    const value = label({
      on: { low: { color: [255, 0, 0, 255] }, over: { visible: false } },
    });
    const max = label({ name: "max", text: "%maxhealth%" });
    const text = (health: number) => {
      const { calls } = draw(root([value, max]), { health });
      return calls.map((c) => c.what).join("");
    };
    expect(text(200)).toBe("200");
    expect(text(60)).toBe("60200");
    expect(text(250)).toBe("");
    expect(draw(root([value]), { health: 60 }).calls[0]?.fill).toBe("rgba(255,0,0,1)");
  });

  it("measures a picture by what can be seen of it", () => {
    const picture = part("picture", { kind: "image", w: "40", h: "40", fit: true, tex: 0 });
    const { region } = draw(root([picture]));
    expect(region).toMatchObject({ x: 390, y: 380, w: 30, h: 20 });
  });

  it("fills the corners that are not round", () => {
    const plate = part("plate", { w: "40", h: "40", back: [9, 9, 9, 255], round: 0b1101 });
    const { calls } = draw(root([plate]));
    const corners = calls.filter((c) => c.at[2] === c.at[3]);
    expect(corners).toHaveLength(1);
    expect(corners[0]?.at[1]).toBe(760);
  });

  it("leaves room for the character", () => {
    const { canvas } = paper();
    const regions = drawHud(canvas, hud(root([])), defaultState, size);
    expect(regions).toHaveLength(1);
    expect(regions[0]).toMatchObject({ id: "class", x: 0, y: 20, w: 80, h: 90 });
    expect(regions[0]?.camera?.origin).toEqual([1, 2, 3]);
  });
});

describe("blend", () => {
  it("only changes colours that let something through", () => {
    expect(blend([10, 20, 30, 255])).toEqual([10, 20, 30, 255]);
    expect(blend([0, 0, 0, 128])[3]).toBeLessThan(110);
    expect(blend([255, 255, 255, 128])[3]).toBeGreaterThan(128);
  });
});

describe("readHud", () => {
  afterEach(() => vi.unstubAllGlobals());

  function pack(extras: object, view: Uint8Array): ArrayBuffer {
    const json = {
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ extras }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: view.length }],
    };
    const head = new TextEncoder().encode(JSON.stringify(json).padEnd(1200));
    const out = new Uint8Array(28 + head.length + view.length);
    const put = new DataView(out.buffer);
    [0x46546c67, 2, out.length, head.length, 0x4e4f534a].forEach((n, i) => {
      put.setUint32(i * 4, n, true);
    });
    out.set(head, 20);
    put.setUint32(20 + head.length, view.length, true);
    put.setUint32(24 + head.length, 0x004e4942, true);
    out.set(view, 28 + head.length);
    return out.buffer;
  }

  it("reads pictures and fonts, and goes on without a font the browser refuses", async () => {
    const added: string[] = [];
    vi.stubGlobal(
      "FontFace",
      class {
        constructor(readonly family: string) {}
        load = () => Promise.reject(new Error("no"));
      },
    );
    vi.stubGlobal("document", {
      fonts: {
        add: (f: { family: string }) => added.push(f.family),
        delete: () => added.pop(),
      },
    });
    vi.stubGlobal("createImageBitmap", async (blob: Blob) => ({ width: blob.size, height: 1 }));
    const extras = { hud: hud(root([])).file };
    const bytes = pack(extras, new Uint8Array(8));
    const read = await readHud(bytes);
    expect(read.images).toEqual([{ width: 8, height: 1 }]);
    expect(added).toEqual([]);
    expect((await readHud(bytes)).id).toBe(read.id);
    await expect(readHud(pack({}, new Uint8Array(8)))).rejects.toThrow("no HUD");
  });
});
