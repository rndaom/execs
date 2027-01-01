// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SceneMotion } from "./motion";

const reduced = { matches: false };

beforeEach(() => {
  reduced.matches = false;
  vi.stubGlobal("matchMedia", () => reduced);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps one frame pending when a view change wakes the scene during a draw", () => {
  const draw = vi.fn(() => motion.wake());
  const motion: SceneMotion = new SceneMotion(() => true, draw);
  motion.wake();
  motion.wake();
  vi.advanceTimersByTime(16 * 5);
  expect(draw).toHaveBeenCalledTimes(5);
  motion.pause();
  vi.advanceTimersByTime(500);
  expect(draw).toHaveBeenCalledTimes(5);
});

it("draws every frame as motion slows, then rests until the next interaction", () => {
  const draw = vi.fn();
  const motion = new SceneMotion(() => false, draw);
  motion.wake();
  vi.advanceTimersByTime(16 * 240);
  expect(draw).toHaveBeenCalledTimes(240);
  const [step, live] = draw.mock.lastCall ?? [];
  expect(live).toBeGreaterThan(0);
  expect(live).toBeLessThan(step);
  vi.advanceTimersByTime(2000);
  expect(vi.getTimerCount()).toBe(0);
  motion.wake();
  vi.advanceTimersByTime(16);
  expect(draw).toHaveBeenLastCalledWith(0.016, 0.016, false);
});

it("finishes a transition with reduced motion, then stops drawing", () => {
  let busy = true;
  const draw = vi.fn();
  const motion = new SceneMotion(() => busy, draw);
  motion.wake();
  vi.advanceTimersByTime(16);
  reduced.matches = true;
  vi.advanceTimersByTime(512);
  expect(draw).toHaveBeenLastCalledWith(0.016, 0.016, true);
  busy = false;
  vi.advanceTimersByTime(16);
  expect(draw).toHaveBeenLastCalledWith(0.016, 0, true);
  expect(vi.getTimerCount()).toBe(0);
});
