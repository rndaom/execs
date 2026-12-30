import { expect, it } from "vitest";
import { PITCH_STYLES, pitchStyleOf } from "./hitsound-ui";

it("names a pitch by its two values, and any other pair Custom", () => {
  for (const style of PITCH_STYLES) expect(pitchStyleOf(style)).toBe(style.id);
  expect(pitchStyleOf({ pitchMin: 80, pitchMax: 100 })).toBe("custom");
});
