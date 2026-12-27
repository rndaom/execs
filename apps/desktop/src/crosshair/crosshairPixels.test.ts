import { describe, expect, it } from "vitest";
import { crosshairThumbSize, isDark } from "./crosshairPixels";

const sprite = (width: number, height = width) => ({ width, height, rgba: [] });

describe("how large a crosshair is in game", () => {
  it("scales a weapon script's sprite and keeps small ones in a 64 px square", () => {
    expect(crosshairThumbSize(sprite(64), 32, false)).toBe(64);
    expect(crosshairThumbSize(sprite(64), 16, false)).toBe(32);
    expect(crosshairThumbSize(sprite(32), 32, false)).toBe(64);
    expect(crosshairThumbSize(sprite(128, 64), 32, false)).toBe(128);
  });

  it("gives a crosshair file the same square whatever its texture", () => {
    expect(crosshairThumbSize(sprite(64), 40, true)).toBe(80);
    // The 32 px picture takes half of its 64 px place.
    expect(crosshairThumbSize(sprite(32), 40, true)).toBe(160);
  });
});

describe("which ground a crosshair needs", () => {
  it("goes by its lightest solid pixel", () => {
    expect(isDark([0, 0, 0, 255])).toBe(true);
    expect(isDark([0, 0, 255, 255])).toBe(true);
    expect(isDark([90, 90, 90, 255])).toBe(true);
    expect(isDark([255, 0, 0, 255])).toBe(false);
    expect(isDark([200, 200, 200, 255, 0, 0, 0, 255])).toBe(false);
    // The faint edge of a dark line does not make it light.
    expect(isDark([0, 0, 0, 255, 255, 255, 255, 20])).toBe(true);
    expect(isDark([0, 0, 0, 60])).toBe(true);
  });

  it("leaves an empty picture on the usual one", () => {
    expect(isDark([])).toBe(false);
    expect(isDark([0, 0, 0, 0])).toBe(false);
  });
});
