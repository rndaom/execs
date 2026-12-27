import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { Ground, QUALITY } from "./yard";

/** Two triangles over four metres, as high as `height` says. */
function floor(height: (x: number, z: number) => number): number[] {
  const at = (x: number, z: number) => [x, height(x, z), z];
  const [a, b, c, d] = [at(-2, -2), at(2, -2), at(2, 2), at(-2, 2)] as number[][];
  return [a, c, b, a, d, c].flatMap((point) => point ?? []);
}

describe("Ground", () => {
  it("follows a slope", () => {
    const ground = new Ground(
      [0, 0, 0],
      floor((x) => x * 0.2),
    );
    expect(ground.height(0.3, 0.1)).toBeCloseTo(0.06, 3);
    expect(ground.height(-0.3, -0.2)).toBeCloseTo(-0.06, 3);
    const normal = ground.normal(0, 0, new THREE.Vector3());
    expect(normal.x / normal.y).toBeCloseTo(-0.2, 2);
    expect(normal.length()).toBeCloseTo(1, 5);
  });

  it("stands on the highest surface underfoot, not on the roof above", () => {
    const layers = [...floor(() => -0.1), ...floor(() => 0.05), ...floor(() => 3)];
    expect(new Ground([0, 0, 0], layers).height(0, 0)).toBeCloseTo(0.05, 4);
  });

  it("is flat where the map has a hole or a drop", () => {
    expect(new Ground([1, 2, 3], []).height(1, 3)).toBe(2);
    expect(
      new Ground(
        [0, 0, 0],
        floor(() => -5),
      ).height(0, 0),
    ).toBe(0);
  });

  it("tips a foot only so far", () => {
    const steep = new Ground(
      [0, 0, 0],
      floor((x) => x * 0.95),
    );
    const normal = steep.normal(0, 0, new THREE.Vector3());
    expect(normal.y).toBeGreaterThanOrEqual(0.859);
    expect(normal.length()).toBeCloseTo(1, 5);
  });
});

describe("QUALITY", () => {
  it("never looks worse a level up", () => {
    const { low, medium, high, ultra } = QUALITY;
    const steps = [low, medium, high, ultra];
    const water = ["plain", "world", "all"];
    for (let i = 1; i < steps.length; i++) {
      const [less, more] = [steps[i - 1], steps[i]];
      if (!less || !more) continue;
      expect(more.coarse).toBeLessThanOrEqual(less.coarse);
      expect(water.indexOf(more.water)).toBeGreaterThanOrEqual(water.indexOf(less.water));
      for (const key of ["shadows", "grass", "props", "shine", "samples"] as const) {
        expect(more[key]).toBeGreaterThanOrEqual(less[key]);
      }
      for (const key of ["detailed", "bumps", "reflections", "glows"] as const) {
        expect(Number(more[key])).toBeGreaterThanOrEqual(Number(less[key]));
      }
      expect(more).not.toEqual(less);
    }
  });
});
