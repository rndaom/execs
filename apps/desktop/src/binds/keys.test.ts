import { describe, expect, it } from "vitest";
import { BIND_ACTIONS, TF2_KEY_NAMES } from "../lib/binds-ui";
import { bindWord, KEYBOARD, keyBeside, keysOffTheDrawing, MOUSE } from "./keys";

describe("the drawing", () => {
  it("has only keys that TF2 names, each once, in rows of the same width", () => {
    const keys = [...KEYBOARD.flat(), ...MOUSE].map(({ key }) => key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.filter((key) => !TF2_KEY_NAMES.has(key))).toEqual([]);
    for (const row of KEYBOARD)
      expect(row.reduce((sum, { width = 1, after = 0 }) => sum + width + after, 0)).toBe(15);
  });

  it("puts the keys beside it in the order of a keyboard", () => {
    expect(
      keysOffTheDrawing(["kp_5", "zzz", "pgdn", "w", "ins", "kp_end", "uparrow"]).map(
        ({ cap }) => cap,
      ),
    ).toEqual(["Ins", "PgDn", "Up", "Num 1", "Num 5", "zzz"]);
  });

  it("has words short enough for two lines of a key", () => {
    const long = BIND_ACTIONS.map(({ command }) => bindWord(command)).filter(
      (word) => word.split(" ").length > 3 || word.split(" ").some((part) => part.length > 8),
    );
    expect(long).toEqual([]);
  });
});

describe("keyBeside", () => {
  const box = (left: number, top: number, width = 10) => ({
    left,
    right: left + width,
    top,
    bottom: top + 10,
  });
  //  0 1 2
  //  3   4   (3 is as wide as two keys)
  //    5
  const boxes = [box(0, 0), box(12, 0), box(24, 0), box(0, 12, 22), box(24, 12), box(14, 24)];

  it("goes along the row and stops at its end", () => {
    expect(keyBeside(boxes, 0, "ArrowRight")).toBe(1);
    expect(keyBeside(boxes, 4, "ArrowLeft")).toBe(3);
    expect(keyBeside(boxes, 2, "ArrowRight")).toBe(-1);
  });

  it("goes to the nearest key of the next row", () => {
    expect(keyBeside(boxes, 2, "ArrowDown")).toBe(4);
    expect(keyBeside(boxes, 1, "ArrowDown")).toBe(3);
    expect(keyBeside(boxes, 5, "ArrowUp")).toBe(3);
    expect(keyBeside(boxes, 0, "ArrowUp")).toBe(-1);
  });
});
