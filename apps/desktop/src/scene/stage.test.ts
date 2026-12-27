import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  behind,
  blockers,
  closeUp,
  type Extent,
  fillFor,
  roomFor,
  sameWorn,
  underRay,
  upright,
  type Worn,
  wideShot,
} from "./stage";

const at = (x: number, z: number, radius = 0.4) => ({ x, z, radius });

describe("blockers", () => {
  const camera = { x: 0, z: 0 };
  const subject = at(0, 4);

  it("finds who stands in front and leaves the rest", () => {
    const others = [at(0, 2), at(0, 6), at(2.5, 3), at(-2, 4), at(0, -2)];
    expect(blockers(camera, subject, others)).toEqual([0]);
  });

  it("counts someone who only nearly covers the subject", () => {
    expect(blockers(camera, subject, [at(0.75, 3.2)])).toEqual([0]);
  });

  it("counts someone the camera stands inside", () => {
    expect(blockers(camera, subject, [at(0.3, 0)])).toEqual([0]);
  });

  it("works from any side", () => {
    expect(blockers({ x: 8, z: 4 }, subject, [at(4, 4), at(4, 6)])).toEqual([0]);
  });
});

describe("underRay", () => {
  const people = [at(0, 6), at(0, 3), at(3, 3)].map((p) => ({ ...p, y: 0, height: 1.9 }));
  const eyes = new THREE.Vector3(0, 1.5, 0);

  it("lists everyone under the pointer, nearest first", () => {
    expect(underRay(eyes, new THREE.Vector3(0, 0, 1), people)).toEqual([1, 0]);
  });

  it("misses over their heads, behind the camera and straight down", () => {
    expect(underRay(eyes, new THREE.Vector3(0, 0.6, 1), people)).toEqual([]);
    expect(underRay(eyes, new THREE.Vector3(0, 0, -1), people)).toEqual([]);
    expect(underRay(eyes, new THREE.Vector3(0, -1, 0), people)).toEqual([]);
  });
});

describe("behind", () => {
  const camera = new THREE.Vector3(0, 1.3, 4);
  const at = (x: number, z: number) => ({ x, z, radius: 0.5, y: 0, height: 2 });
  const rifle: [THREE.Vector3, THREE.Vector3][] = [
    [new THREE.Vector3(0, 1.4, 0.3), new THREE.Vector3(1, 1.4, 0.6)],
  ];

  it("finds only those the weapon is seen against", () => {
    const others = [at(1.4, -1), at(-1.5, 0), at(3, -1), at(0.3, 2.5)];
    expect([...behind(camera, rifle, others)]).toEqual([0]);
  });

  it("finds one behind the middle of a long weapon, but not one it passes over", () => {
    const long: typeof rifle = [[new THREE.Vector3(-3, 1.4, 0), new THREE.Vector3(3, 1.4, 0)]];
    expect([...behind(camera, long, [at(0.3, -2)])]).toEqual([0]);
    expect([...behind(camera, long, [{ ...at(0.3, -2), height: 1 }])]).toEqual([]);
    expect(behind(camera, [], [at(0, 0)]).size).toBe(0);
  });
});

describe("fillFor", () => {
  const cube = (v: number) => Array.from({ length: 6 }, () => [v, v, v] as THREE.Vector3Tuple);

  it("lifts whoever stands in the shade, within reason", () => {
    const [bright = 0, dim = 0, dark = 0] = fillFor(
      [cube(0.4), cube(0.2), cube(0)],
      [true, false, false],
    );
    expect(bright).toBe(1);
    expect(dim).toBeGreaterThan(1.2);
    expect(dark).toBe(2.2);
  });

  it("leaves a place without light data alone", () => {
    expect(fillFor([], [])).toEqual([]);
  });
});

describe("upright", () => {
  it("turns the picture over and gives soft edges their full colour", () => {
    const bottom = [100, 50, 0, 128, 0, 0, 0, 0];
    const top = [10, 20, 30, 255, 1, 2, 3, 255];
    const out = Array.from(upright(new Uint8Array([...bottom, ...top]), 2));
    expect(out.slice(0, 8)).toEqual(top);
    expect(out.slice(8)).toEqual([199, 100, 0, 128, 0, 0, 0, 0]);
  });
});

describe("sameWorn", () => {
  const worn: Worn = { item: 13, look: { kind: "mod", id: "a" }, rev: 1 };

  it("compares the weapon, the look and the revision", () => {
    expect(sameWorn(worn, { ...worn, look: { kind: "mod", id: "a" } })).toBe(true);
    expect(sameWorn(worn, { ...worn, look: { kind: "mod", id: "b" } })).toBe(false);
    expect(sameWorn(worn, { ...worn, look: { kind: "stock" } })).toBe(false);
    expect(sameWorn(worn, { ...worn, item: 23 })).toBe(false);
    expect(sameWorn(worn, { ...worn, rev: 2 })).toBe(false);
  });

  it("does not mind the order of the mods in a look", () => {
    const look = (on: string[], off: string[]): Worn => ({
      ...worn,
      look: { kind: "with", on, off },
    });
    expect(sameWorn(look(["a", "b"], ["c"]), look(["b", "a", "a"], ["c"]))).toBe(true);
    expect(sameWorn(look(["a"], ["b"]), look(["b"], ["a"]))).toBe(false);
    expect(sameWorn(look(["a", "b"], []), look(["a b"], []))).toBe(false);
  });
});

describe("closeUp", () => {
  const usual: Extent = { top: 2.08, reach: 0.4, near: 0.3 };
  const tallEars: Extent = { top: 2.6, reach: 0.4, near: 0.3 };
  const slope = Math.tan((18 * Math.PI) / 180);

  /** How high up the picture a point is: -1 is the bottom edge and 1 the top. */
  const up = (shot: ReturnType<typeof closeUp>, y: number, ahead: number) => {
    const tilt = Math.atan2(shot.look - shot.eye, shot.away);
    const angle = Math.atan2(y - shot.eye, shot.away - ahead) - tilt;
    return Math.tan(angle) / slope;
  };

  it("keeps heads and feet in the picture at any size", () => {
    for (const wide of [0.8, 960 / 640, 1920 / 1080, 2.4])
      for (const figure of [
        usual,
        tallEars,
        { top: 1.8, reach: 0.4, near: 0.3 },
        { top: 3.4, reach: 0.4, near: 0.3 },
      ]) {
        const shot = closeUp(figure, 1.06, wide);
        expect(up(shot, figure.top, 0.35)).toBeLessThan(0.99);
        expect(up(shot, 0, 0.35)).toBeGreaterThan(-0.99);
      }
  });

  it("stands further back for a taller figure and no nearer than usual for a short one", () => {
    const { away } = closeUp(usual, 1.06, 1.5);
    expect(closeUp(tallEars, 1.06, 1.5).away).toBeGreaterThan(away * 1.15);
    expect(closeUp({ top: 1, reach: 0, near: 0 }, 1.06, 1.5).away).toBeCloseTo(away, 1);
  });

  it("keeps the end of a long weapon clear of the edge", () => {
    for (const wide of [960 / 640, 1280 / 800, 1920 / 1080])
      for (const reach of [1.1, 1.55, 1.8]) {
        const { away, over } = closeUp({ top: 2, reach, near: 0.9 }, 1.06, wide);
        // The figure's place is at 70% of the picture's width.
        const x = 0.7 + (reach - over) / (2 * slope * wide * (away - 0.9));
        expect(x).toBeLessThan(0.965);
      }
  });

  it("shows both ends of a weapon that points at the list", () => {
    for (const wide of [960 / 640, 1280 / 800, 1920 / 1080])
      for (const reach of [0.9, 1.2, 1.5]) {
        const left = { reach, near: 0.9 };
        const { away, over } = closeUp({ top: 1.95, reach: 0, near: -0.4, left }, 1.06, wide);
        const at = (x: number, z: number) => 0.7 + (x - over) / (2 * slope * wide * (away - z));
        expect(at(-reach, 0.9)).toBeGreaterThan(0.44);
        expect(at(0.5, 0)).toBeLessThan(0.965);
      }
  });

  it("moves over only for a weapon that would leave the picture", () => {
    expect(closeUp(usual, 1.06, 1.5).over).toBe(0);
    expect(closeUp({ top: 2.08, reach: 1.7, near: 0.8 }, 1.06, 1.5).over).toBeGreaterThan(0.3);
  });
});

describe("roomFor", () => {
  const usual: Extent = { top: 2.08, reach: 0.4, near: 0.3 };
  const tallEars: Extent = { top: 2.6, reach: 0.3, near: 0.3 };

  it("follows an installed look both ways", () => {
    expect(roomFor(usual, tallEars, false)).toEqual(tallEars);
    expect(roomFor(tallEars, usual, false)).toEqual(usual);
  });

  it("leaves the picture alone for a small difference", () => {
    expect(roomFor(usual, { top: 2.05, reach: 0.3, near: 0.3 }, false)).toBe(usual);
  });

  it("widens once for looks that are only tried", () => {
    const both = roomFor(usual, tallEars, true);
    expect(both).toEqual({ top: 2.6, reach: 0.4, near: 0.3 });
    expect(roomFor(both, usual, true)).toBe(both);
    expect(roomFor(both, tallEars, true)).toBe(both);
  });

  it("makes room on the left while a weapon that points there is tried", () => {
    const plain = { top: 2, reach: 0.8, near: 0.7 };
    const shoulder = { top: 1.95, reach: 0, near: -0.4, left: { reach: 1, near: 0.9 } };
    const both = roomFor(plain, shoulder, true);
    expect(both).toEqual({ ...plain, left: shoulder.left });
    expect(roomFor(both, plain, true)).toBe(both);
    expect(roomFor(both, plain, false)).toBe(plain);
  });
});

describe("wideShot", () => {
  it("fits what stands beside the Engineer into the space next to the list", () => {
    for (const wide of [960 / 640, 1920 / 1080]) {
      const { away, over } = wideShot(-1.6, 2.15, wide, 20);
      const half = Math.tan((18 * Math.PI) / 180) * wide * away;
      // The Engineer's place is at 70% of the picture's width.
      expect(0.7 + (-1.6 - over) / (2 * half)).toBeGreaterThan(0.38);
      expect(0.7 + (2.15 - over) / (2 * half)).toBeLessThan(1);
    }
  });

  it("never stands further back than the place allows", () => {
    expect(wideShot(-6, 6, 1.5, 7).away).toBe(7);
  });
});
