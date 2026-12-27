import { describe, expect, it } from "vitest";
import { fileCrosshairSize, resolveGameSize } from "./crosshair-size";

it("draws a cl_crosshair_file sprite as a 2 × scale square whatever its texture", () => {
  expect(fileCrosshairSize(32)).toBe(64);
  expect(fileCrosshairSize(24.4)).toBe(48);
  expect(fileCrosshairSize(24.5)).toBe(50);
});

describe("the size TF2 draws at", () => {
  const monitor = { width: 2560, height: 1440 };
  const saved = { width: 1920, height: 1080 };
  const size = (launchOptions: string, from: typeof saved | null = saved) =>
    resolveGameSize({ launchOptions, saved: from, monitor });

  it("prefers launch options, then TF2's setting, then the screen", () => {
    expect(size("-novid -w 1280 -h 720")).toEqual({ width: 1280, height: 720 });
    expect(size("")).toEqual(saved);
    expect(size("", null)).toEqual(monitor);
  });

  it("ignores nonsense", () => {
    expect(size("-w abc")).toEqual(saved);
    expect(size("-w 5 -h 5", { width: 0, height: 0 })).toEqual(monitor);
    expect(resolveGameSize({ launchOptions: "", saved: null, monitor: null })).toEqual({
      width: 1920,
      height: 1080,
    });
  });

  it("ignores a wrapper's own sizes before %command%", () => {
    // gamescope's -W/-H are its output size; TF2 itself gets no size here.
    expect(size("gamescope -w 1600 -h 900 -W 2560 -H 1440 -f -- %command%")).toEqual(saved);
    expect(size("gamescope -W 2560 -H 1440 -- %command% -w 1280 -h 720")).toEqual({
      width: 1280,
      height: 720,
    });
  });
});
