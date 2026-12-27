import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  CLOSE,
  closeShot,
  heroShot,
  nearFigure,
  type PlaceCamera,
  type Shot,
  shoulderShot,
  squeeze,
  verticalFov,
  zoomOf,
} from "./framing";

const WIDE = 16 / 10;
function seen({ pos, look, fov }: Shot, at: THREE.Vector3, wide = WIDE) {
  const camera = new THREE.PerspectiveCamera(fov, wide, 0.05, 100);
  camera.position.copy(pos);
  camera.lookAt(look);
  camera.updateMatrixWorld();
  return at.clone().project(camera);
}

describe("one hero in full", () => {
  const spot = { pos: [2, 1, -3] as THREE.Vector3Tuple, yaw: 0 };
  const camera: PlaceCamera = { pos: [2.5, 2.2, 1.5], target: [2, 2, -3], fov: 32 };
  const [x, y, z] = spot.pos;

  it("stands whole and on the same line, however tall", () => {
    const feet: number[] = [];
    for (const height of [1.3, 1.85, 2.4, 3.4]) {
      const shot = heroShot(camera, spot, { height, width: 1 }, WIDE);
      const low = seen(shot, new THREE.Vector3(x, y, z));
      const high = seen(shot, new THREE.Vector3(x, y + height, z));
      expect(high.y).toBeLessThan(0.95);
      expect((high.y - low.y) / 2).toBeGreaterThan(0.6);
      feet.push(low.y);
    }
    expect(Math.max(...feet) - Math.min(...feet)).toBeLessThan(0.06);
  });

  it("leaves room for wide wings in a narrow window", () => {
    const shot = heroShot(camera, spot, { height: 1.8, width: 3 }, 0.9);
    const wing = seen(shot, new THREE.Vector3(x + 1.5, y + 1, z), 0.9);
    expect(Math.abs(wing.x)).toBeLessThan(1);
  });

  it("keeps a rider or a head that leans forward in the picture", () => {
    const shot = heroShot(camera, spot, { height: 1.4, width: 1, top: 2.6, front: 2 }, WIDE);
    const head = seen(shot, new THREE.Vector3(x, y + 2.6, z + 0.7));
    expect(head.y).toBeLessThan(1);
    expect(head.y).toBeGreaterThan(0.6);
  });

  it("keeps a foot that is set forward or down a slope in the picture", () => {
    const steps = [new THREE.Vector3(x, y, z), new THREE.Vector3(x, y - 0.1, z + 1.2)];
    const shot = heroShot(camera, spot, { height: 2.2, width: 1, steps }, WIDE);
    for (const step of steps) expect(seen(shot, step).y).toBeGreaterThan(-0.9);
    expect(seen(shot, new THREE.Vector3(x, y + 2.2, z)).y).toBeLessThan(0.95);
  });

  it("widens the lens rather than back into a wall", () => {
    const shot = heroShot(camera, spot, { height: 4, width: 1 }, WIDE);
    expect(shot.pos.distanceTo(new THREE.Vector3(...camera.pos))).toBeLessThan(2.5);
    expect(shot.fov).toBeGreaterThan(camera.fov);
  });
});

describe("over the shoulder", () => {
  it("looks past broad shoulders", () => {
    const enemy = new THREE.Vector3(0, 1.2, 9);
    for (const arm of [0.5, 0.9, 1.3]) {
      const size = { height: 2.6, width: 1, arm };
      const shot = shoulderShot({ pos: [0, 0, 0], yaw: 0 }, size, enemy, 90);
      const side = seen(shot, new THREE.Vector3(0.6, 1.2, 9)).x;
      expect(side).toBeLessThan(0);
      expect(seen(shot, new THREE.Vector3(-arm, 1.8, 0)).x).toBeLessThan(side);
    }
  });

  it("comes closer to the enemy without looking elsewhere", () => {
    const enemy = new THREE.Vector3(0, 1.2, 9);
    const shot = shoulderShot({ pos: [0, 0, 0], yaw: 0 }, { height: 1.85, width: 0.9 }, enemy, 90);
    const near = closeShot(shot);
    const over = enemy.clone().setY(2);
    expect(near.pos).toEqual(shot.pos);
    expect(seen(near, enemy).x).toBeCloseTo(0);
    expect(seen(near, over).y).toBeCloseTo(seen(shot, over).y * CLOSE);
    expect(zoomOf(shot.fov, shot.fov)).toBe(1);
    expect(zoomOf(shot.fov, near.fov)).toBeCloseTo(CLOSE);
    const half = zoomOf(shot.fov, (shot.fov + near.fov) / 2);
    expect(half).toBeGreaterThan(1.1);
    expect(half).toBeLessThan(CLOSE - 0.1);
  });

  it("shows the hero from behind, left of the middle, with the enemy in the middle", () => {
    for (const yaw of [0, 1.2, -2.5]) {
      const ahead = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
      const enemy = ahead.clone().multiplyScalar(10).setY(1.2);
      const shot = shoulderShot({ pos: [0, 0, 0], yaw }, { height: 1.85, width: 0.9 }, enemy, 90);
      const head = seen(shot, new THREE.Vector3(0, 1.7, 0), 16 / 9);
      expect(head.x).toBeGreaterThan(-0.4);
      expect(head.x).toBeLessThan(-0.15);
      expect(shot.pos.dot(ahead)).toBeLessThan(-2);
      expect(seen(shot, enemy).x).toBeCloseTo(0);
      expect(seen(shot, enemy).y).toBeCloseTo(0);
    }
  });
});

it("counts the field of view as the game does", () => {
  expect(verticalFov(90)).toBeCloseTo(73.74, 1);
  expect(squeeze(undefined)).toBe(1);
  expect(squeeze(0)).toBe(1);
  expect(squeeze(2.4)).toBeCloseTo(0.741, 2);
});

it("finds a figure under a ray, also from above", () => {
  const ray = new THREE.Ray(new THREE.Vector3(0, 1.5, 5), new THREE.Vector3(0, 0, -1));
  expect(nearFigure(ray, [0, 0, 0], 0.5, 1.8)).toBe(true);
  expect(nearFigure(ray, [1, 0, 0], 0.5, 1.8)).toBe(false);
  expect(nearFigure(ray, [0, 0, 9], 0.5, 1.8)).toBe(false);
  ray.origin.set(0, 4, 1);
  ray.direction.set(0, -3.8, -1.4).normalize();
  expect(nearFigure(ray, [0, 0, 0], 0.5, 1.8)).toBe(true);
});
