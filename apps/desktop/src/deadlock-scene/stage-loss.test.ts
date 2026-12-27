// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type Setup, Stage } from "./stage";

vi.mock("three", async (original) => {
  class WebGLRenderer {
    extensions = { has: () => true };
    shadowMap = {};
    setPixelRatio() {}
    dispose() {}
    forceContextLoss() {}
  }
  return { ...(await original<typeof import("three")>()), WebGLRenderer };
});

/** A pack with nothing in it. */
function empty(): ArrayBuffer {
  const json = '{"asset":{"version":"2.0"},"scene":0,"scenes":[{"nodes":[]}]}'.padEnd(64);
  const bytes = new Uint8Array(20 + json.length);
  const head = new DataView(bytes.buffer);
  [0x46546c67, 2, bytes.length, json.length, 0x4e4f534a].forEach((v, i) => {
    head.setUint32(i * 4, v, true);
  });
  bytes.set(new TextEncoder().encode(json), 20);
  return bytes.buffer;
}

const setup: Setup = {
  view: { at: "hero" },
  hero: "hero_atlas",
  look: { kind: "profile" },
  enemy: "hero_haze",
  place: "midtown",
  rev: 0,
};
const hero = vi.fn<() => Promise<ArrayBuffer>>();
const drawn: string[] = [];
const lost = vi.fn();
let canvas: HTMLCanvasElement;
let stage: Stage;

beforeEach(() => {
  drawn.length = 0;
  lost.mockReset();
  hero.mockReset().mockImplementation(async () => empty());
  const drawing = Stage.prototype as unknown as { change(next: { setup: Setup }): void };
  vi.spyOn(drawing, "change").mockImplementation(({ setup }) => {
    drawn.push(setup.hero);
  });
  canvas = document.createElement("canvas");
  stage = new Stage(canvas, { hero, place: async () => empty() });
  stage.onLost = lost;
});
afterEach(() => {
  stage.dispose();
  vi.restoreAllMocks();
});

const loses = () => canvas.dispatchEvent(new Event("webglcontextlost"));
const returns = () => canvas.dispatchEvent(new Event("webglcontextrestored"));

it("waits for the graphics card when it lets go while a hero is read", async () => {
  let arrive = (_: ArrayBuffer) => {};
  hero.mockImplementationOnce(() => new Promise((done) => (arrive = done)));
  const ended = vi.fn();
  const first = stage.show(setup).finally(ended);
  loses();
  arrive(empty());
  const second = stage.show({ ...setup, hero: "hero_haze" }).finally(ended);
  await new Promise((next) => setTimeout(next, 20));
  expect(ended).not.toHaveBeenCalled();
  expect(drawn).toEqual([]);
  returns();
  await Promise.all([first, second]);
  expect(drawn).toEqual(["hero_haze"]);
  expect(lost.mock.calls).toEqual([[true], [false]]);
});

it("gives the real reason when the hero can't be read afterwards", async () => {
  const first = stage.show(setup);
  loses();
  hero.mockRejectedValue(new Error("Deadlock is not installed."));
  returns();
  await expect(first).rejects.toThrow("Deadlock is not installed.");
});

it("says so too when his picture was already up", async () => {
  await stage.show(setup);
  loses();
  const reason = new Error("Deadlock is not installed.");
  hero.mockRejectedValue(reason);
  returns();
  await vi.waitFor(() => expect(lost.mock.calls).toEqual([[true], [false, reason]]));
  hero.mockImplementation(async () => empty());
  await stage.show(setup);
  expect(drawn).toEqual(["hero_atlas", "hero_atlas"]);
});
