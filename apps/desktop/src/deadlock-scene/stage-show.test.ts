// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
const place = vi.fn<(id: string) => Promise<ArrayBuffer>>();
const drawn: string[] = [];
const places: string[] = [];
const lost = vi.fn();
let canvas: HTMLCanvasElement;
let stage: Stage;

beforeEach(() => {
  drawn.length = places.length = 0;
  lost.mockReset();
  hero.mockReset().mockImplementation(async () => empty());
  place.mockReset().mockImplementation(async () => empty());
  type Shown = { setup: Setup; placeId: string };
  const drawing = Stage.prototype as unknown as { shown: Shown; change(next: Shown): void };
  vi.spyOn(drawing, "change").mockImplementation(function (this: typeof drawing, next) {
    this.shown = next;
    drawn.push(next.setup.hero);
    places.push(next.placeId);
  });
  canvas = document.createElement("canvas");
  stage = new Stage(canvas, { hero, place });
  stage.onLost = lost;
});
afterEach(() => {
  stage.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const loses = () => canvas.dispatchEvent(new Event("webglcontextlost"));
const returns = () => canvas.dispatchEvent(new Event("webglcontextrestored"));

it("keeps the same place across skin changes and reloads it when its files change", async () => {
  const first = { ...setup, placeRev: "one" };
  await stage.show(first);
  await stage.show({ ...first, rev: 1 });
  expect(hero).toHaveBeenCalledTimes(2);
  expect(place).toHaveBeenCalledTimes(1);
  await stage.show({ ...first, rev: 1, placeRev: "two" });
  expect(hero).toHaveBeenCalledTimes(2);
  expect(place).toHaveBeenCalledTimes(2);
});

it("checks the place again when its files are unknown", async () => {
  await stage.show(setup);
  await stage.show({ ...setup, rev: 1 });
  expect(place).toHaveBeenCalledTimes(2);
});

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

describe("a place with another to use instead", () => {
  const eye: Setup = { ...setup, view: { at: "eye" }, instead: "hideout" };
  const slowly = () => {
    let end = { done: (_: ArrayBuffer) => {}, fail: (_: Error) => {} };
    place.mockImplementation((id) =>
      id === "midtown"
        ? new Promise((done, fail) => (end = { done, fail }))
        : Promise.resolve(empty()),
    );
    return () => end;
  };

  it("is waited for when it comes soon", async () => {
    await stage.show(eye);
    expect(places).toEqual(["midtown"]);
  });

  it("comes later when it takes long, and nobody waits for it again until then", async () => {
    vi.useFakeTimers();
    const end = slowly();
    const first = stage.show(eye);
    await vi.advanceTimersByTimeAsync(900);
    expect(places).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    await first;
    const second = stage.show({ ...eye, hero: "hero_lash" });
    await vi.advanceTimersByTimeAsync(20);
    await second;
    expect(places).toEqual(["hideout", "hideout"]);
    end().done(empty());
    await vi.advanceTimersByTimeAsync(50);
    expect(places).toEqual(["hideout", "hideout", "midtown"]);
    expect(drawn.at(-1)).toBe("hero_lash");
  });

  it("is given up for these files once it fails", async () => {
    const end = slowly();
    const first = stage.show(eye);
    end().fail(new Error("damaged"));
    await first;
    await stage.show({ ...eye, hero: "hero_lash" });
    expect(places).toEqual(["hideout", "hideout"]);
    const asked = () => place.mock.calls.filter(([id]) => id === "midtown").length;
    expect(asked()).toBe(1);
    place.mockImplementation(async () => empty());
    await stage.show({ ...eye, rev: 1 });
    expect(asked()).toBe(2);
    expect(places.at(-1)).toBe("midtown");
  });

  it("is never read where its pictures would have to be unpacked", async () => {
    Object.assign(stage, { bptc: false });
    await stage.show({ ...eye, insteadRev: "one" });
    await stage.show({ ...eye, rev: 1, insteadRev: "one" });
    expect(place.mock.calls.map(([id]) => id)).toEqual(["hideout"]);
    await stage.show({ ...eye, rev: 1, insteadRev: "two" });
    expect(places).toEqual(["hideout", "hideout", "hideout"]);
    expect(place.mock.calls.map(([id]) => id)).toEqual(["hideout", "hideout"]);
  });
});
