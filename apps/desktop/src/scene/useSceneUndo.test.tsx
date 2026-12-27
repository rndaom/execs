// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TestUndo } from "./undo-test-helpers";
import type { Undone, UndoStep } from "./useSceneUndo";

let root: Root;
let steps: TestUndo;

const render = (profileId: string) =>
  act(async () =>
    root.render(
      <steps.Provider profileId={profileId}>
        <i />
      </steps.Provider>,
    ),
  );
/** A change that is made at once. */
const add = (label: string, answer: Undone = true, more: Partial<UndoStep> = {}) =>
  act(async () =>
    steps.add({ label, made: Promise.resolve(true), undo: async () => answer, ...more }),
  );
const undo = () => act(async () => void steps.press());
const slow = <T,>() => {
  let end!: (value: T) => void;
  const answer = new Promise<T>((resolve) => (end = resolve));
  return { answer, end: (value: T) => act(async () => end(value)) };
};

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
  steps = new TestUndo();
  await render("main");
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("useSceneUndo", () => {
  it("keeps only the newest step of a kind that can be taken back once", async () => {
    await add("first");
    await add("out", true, { key: "out", only: true });
    await add("in", true, { key: "in", only: true });
    await add("out again", true, { key: "out", only: true });
    await undo();
    expect(steps.label).toBe("in");
    await undo();
    expect(steps.label).toBe("first");
  });

  it("tells once why a step can't be taken back, and leaves the older ones", async () => {
    await add("first");
    await add("out", { gone: "It was removed since." });
    await undo();
    expect(steps.gone).toEqual(["out: It was removed since."]);
    expect(steps.label).toBe("first");
  });

  it("keeps a step that did not work now", async () => {
    await add("first");
    await add("second", false);
    await undo();
    expect(steps.label).toBe("second");
    expect(steps.gone).toEqual([]);
  });

  it("drops a change that was not made, and the older ones a final one stands on", async () => {
    await add("size");
    await add("old", true, { key: "hud" });
    await add("failed", true, { made: Promise.resolve(false) });
    expect(steps.label).toBe("old");
    await add("new", true, { key: "hud", made: Promise.resolve("final") });
    expect(steps.label).toBe("size");
  });

  it("waits until the change is made, and takes two back for two presses", async () => {
    const done: string[] = [];
    const made = slow<boolean>();
    const back = slow<boolean>();
    await add("first", true, {
      undo: async () => {
        done.push("first");
        return true;
      },
    });
    await add("second", true, {
      made: made.answer,
      undo: async () => {
        done.push("second");
        return back.answer;
      },
    });
    await act(async () => {
      void steps.press();
      void steps.press();
    });
    expect(steps.label).toBeNull();
    expect(done).toEqual([]);
    await made.end(true);
    expect(done).toEqual(["second"]);
    await back.end(true);
    expect(done).toEqual(["second", "first"]);
    expect(steps.label).toBeNull();
  });

  it("does not go on with the older one when the newer could not be taken back", async () => {
    const first = vi.fn(async () => true);
    const back = slow<boolean>();
    await add("first", true, { undo: first });
    await add("second", true, { undo: () => back.answer });
    await act(async () => {
      void steps.press();
      void steps.press();
    });
    await back.end(false);
    expect(first).not.toHaveBeenCalled();
    expect(steps.label).toBe("second");
  });

  it("takes back a move only once the setting before it is saved again", async () => {
    const move = vi.fn(async () => true);
    const back = slow<boolean>();
    await add("move", true, { undo: move });
    await add("setting", true, { made: undefined, undo: () => back.answer });
    await act(async () => {
      void steps.press();
      void steps.press();
    });
    expect(move).not.toHaveBeenCalled();
    await back.end(false);
    expect(move).not.toHaveBeenCalled();
    expect(steps.label).toBe("setting");
  });

  it("starts afresh for another profile", async () => {
    await add("first");
    await render("other");
    expect(steps.label).toBeNull();
  });
});
