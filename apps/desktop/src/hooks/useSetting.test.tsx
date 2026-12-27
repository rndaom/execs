// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../components/ui/Toast";
import { TestUndo } from "../scene/undo-test-helpers";
import { type Setting, useSetting } from "./useSetting";

type Values = Record<string, number>;
/** "other": the profile keeps what it had, which is no failure. */
type Outcome = "saved" | "failed" | "half" | "other";

let root: Root;
let undo: TestUndo;
let profile: Values;
let record: string;
/** Which thing in the profile the first setting is about. */
let thing: string;
let locked: boolean;
let keepFailed: boolean;
let ready: boolean;
let known: boolean;
let reread: boolean;
let refresh: () => void;
let size: Setting<Values>;
let sound: Setting<Values>;
/** Writes run one after another, each until the test ends it. */
let queue: Promise<unknown>;
let running: ((how: Outcome) => void) | null;
let written: Values[];

const write = (action: () => Promise<void>): Promise<boolean> => {
  const own = queue.then(async () => {
    try {
      await action();
      return true;
    } catch {
      return false;
    } finally {
      refresh();
    }
  });
  queue = own;
  return own;
};
const save = (names: string[]) => (take: () => { next: Values } | null) =>
  write(async () => {
    const going = take();
    if (!going) return;
    written.push(going.next);
    const how = await new Promise<Outcome>((resolve) => (running = resolve));
    running = null;
    if (how === "other") return;
    if (how === "failed") throw new Error("Not written.");
    const done = how === "half" ? names.slice(0, 1) : names;
    profile = { ...profile, ...Object.fromEntries(done.map((name) => [name, going.next[name]])) };
    if (how === "half") throw new Error("Only one part was written.");
  });
const pick = (names: string[]) => Object.fromEntries(names.map((name) => [name, profile[name]]));

/** Two settings of one profile, as two pages have them. */
function Page() {
  const [, render] = useState(0);
  refresh = () => render((count) => count + 1);
  size = useSetting({
    record: `${record} ${thing}`,
    seed: known ? pick(["a", "b"]) : null,
    ready,
    locked,
    reread,
    keepFailed,
    save: save(["a", "b"]),
    name: () => "size",
  });
  sound = useSetting({
    record,
    seed: pick(["c", "d"]),
    locked,
    keepFailed,
    save: save(["c", "d"]),
    name: () => "sound",
  });
  return null;
}
const render = () =>
  act(async () =>
    root.render(
      <ToastProvider>
        <undo.Provider profileId={record}>
          <Page />
        </undo.Provider>
      </ToastProvider>,
    ),
  );
const set = (of: () => Setting<Values>, name: string, value: number) =>
  act(async () => of().change((now) => ({ ...now, [name]: value })));
const press = () => act(async () => void undo.press());
const wait = () => act(async () => vi.advanceTimersByTimeAsync(701));
const end = (how: Outcome) => act(async () => running?.(how));
const shown = () => ({ ...size.value, ...sound.value });

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
  undo = new TestUndo();
  profile = { a: 0, b: 0, c: 0, d: 0 };
  record = "main";
  thing = "one";
  known = true;
  reread = false;
  locked = false;
  keepFailed = true;
  ready = true;
  queue = Promise.resolve();
  running = null;
  written = [];
  await render();
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a change", () => {
  it("wins when it goes back to the saved value while a save runs", async () => {
    await set(() => size, "a", 1);
    await wait();
    await set(() => size, "a", 0);
    await end("saved");
    expect(shown().a).toBe(0);
    await wait();
    await end("saved");
    expect(profile.a).toBe(0);
    expect(size.unsaved).toBe(false);
  });

  it("is a step at once, in the order of the changes and not of the saves", async () => {
    await set(() => size, "a", 1);
    expect(undo.label).toBe("size");
    await set(() => sound, "c", 1);
    await set(() => size, "b", 1);
    await press();
    expect(shown()).toEqual({ a: 1, b: 0, c: 1, d: 0 });
    await press();
    expect(shown()).toEqual({ a: 1, b: 0, c: 0, d: 0 });
    await wait();
    await end("saved");
    expect(profile).toEqual({ a: 1, b: 0, c: 0, d: 0 });
    expect(undo.label).toBe("size");
  });

  it("is kept through a failed save, with its step", async () => {
    await set(() => size, "a", 1);
    await wait();
    await end("failed");
    expect(shown().a).toBe(1);
    expect(size.failed).toBe(true);
    expect(undo.label).toBe("size");
    await press();
    expect(shown().a).toBe(0);
    expect(size.unsaved).toBe(false);
  });

  it("is not saved again by itself after a failed save, also when the profile is read again", async () => {
    await set(() => size, "a", 1);
    await wait();
    ready = false;
    await render();
    await end("failed");
    ready = true;
    await render();
    ready = false;
    await render();
    ready = true;
    await render();
    await wait();
    expect(written).toHaveLength(1);
    expect(shown().a).toBe(1);
    await act(async () => void size.flush());
    await end("saved");
    expect(profile.a).toBe(1);
  });

  it("goes with its step after a failed save where it can't simply be saved again", async () => {
    keepFailed = false;
    await render();
    await set(() => size, "a", 1);
    await wait();
    await set(() => size, "b", 1);
    await end("failed");
    expect(shown()).toMatchObject({ a: 0, b: 1 });
    await wait();
    expect(written.at(-1)).toEqual({ a: 0, b: 1 });
    await end("saved");
    await press();
    expect(shown().b).toBe(0);
    expect(undo.label).toBeNull();
  });

  it("does not reach another profile", async () => {
    locked = true;
    await render();
    await set(() => size, "a", 1);
    record = "other";
    profile = { a: 5, b: 5, c: 5, d: 5 };
    locked = false;
    await render();
    await wait();
    expect(shown().a).toBe(5);
    expect(written).toEqual([]);
    expect(undo.label).toBeNull();
  });
});

describe("Undo", () => {
  it("follows a save that runs with a write of the old value", async () => {
    await set(() => size, "a", 1);
    await wait();
    await press();
    expect(shown().a).toBe(0);
    await end("saved");
    await wait();
    await end("saved");
    expect(written).toEqual([
      { a: 1, b: 0 },
      { a: 0, b: 0 },
    ]);
    expect(profile.a).toBe(0);
    expect(undo.label).toBeNull();
  });

  it("takes two changes back for two quick presses", async () => {
    await set(() => size, "a", 1);
    await wait();
    await end("saved");
    await set(() => size, "a", 2);
    await wait();
    await end("saved");
    await act(async () => {
      void undo.press();
      void undo.press();
    });
    expect(shown().a).toBe(0);
    await wait();
    await end("saved");
    expect(profile.a).toBe(0);
  });

  it("offers the step again when the old value could not be written", async () => {
    await set(() => size, "a", 1);
    await wait();
    await end("saved");
    await press();
    expect(undo.label).toBeNull();
    await wait();
    await end("failed");
    expect(shown().a).toBe(1);
    expect(undo.label).toBe("size");
  });

  it("leaves what was changed outside since", async () => {
    await act(async () => size.change({ a: 1, b: 1 }));
    await wait();
    await end("saved");
    profile = { ...profile, b: 7 };
    await render();
    await press();
    expect(shown()).toMatchObject({ a: 0, b: 7 });
    await wait();
    await end("saved");

    await set(() => size, "a", 3);
    await wait();
    await end("saved");
    profile = { ...profile, a: 9 };
    await render();
    await press();
    expect(shown().a).toBe(9);
    expect(undo.gone).toEqual(["size: It was changed again since."]);
  });
});

/** Moves the pointer with a control under it, which changes the setting as it goes. */
const drag = (of: () => Setting<Values>, name: string, values: number[]) =>
  act(async () => {
    for (const value of values) {
      const move = () => of().change((now) => ({ ...now, [name]: value }));
      window.addEventListener("pointermove", move, { once: true });
      window.dispatchEvent(new Event("pointermove"));
    }
  });
const pointer = (type: "pointerdown" | "pointerup") =>
  act(async () => window.dispatchEvent(new Event(type)));

describe("a drag", () => {
  it("is one change that is saved once the pointer is let go", async () => {
    await pointer("pointerdown");
    await drag(() => size, "a", [1, 2]);
    await wait();
    await drag(() => size, "a", [3]);
    await wait();
    expect(written).toEqual([]);
    expect(size.unsaved).toBe(true);
    await pointer("pointerup");
    await wait();
    await end("saved");
    expect(written).toEqual([{ a: 3, b: 0 }]);
    await press();
    expect(shown().a).toBe(0);
    expect(undo.label).toBeNull();
  });

  it("is one change whatever parts it touches, but not with the click before it", async () => {
    await act(async () => size.change({ a: 0, b: 3 }));
    await pointer("pointerdown");
    await act(async () => {
      const values = [
        { a: 1, b: 1 },
        { a: 1, b: 2 },
        { a: 2, b: 2 },
      ];
      for (const value of values) {
        window.addEventListener("pointermove", () => size.change(value), { once: true });
        window.dispatchEvent(new Event("pointermove"));
      }
    });
    await pointer("pointerup");
    await press();
    expect(shown()).toMatchObject({ a: 0, b: 3 });
    await press();
    expect(shown()).toMatchObject({ a: 0, b: 0 });
    expect(undo.label).toBeNull();
  });

  it("is a change of its own right after another one", async () => {
    for (const values of [
      [1, 2],
      [3, 4],
    ]) {
      await pointer("pointerdown");
      await drag(() => size, "a", values);
      await pointer("pointerup");
    }
    await press();
    expect(shown().a).toBe(2);
    await press();
    expect(shown().a).toBe(0);
  });

  it("goes on as another change after one on another page", async () => {
    await pointer("pointerdown");
    await drag(() => size, "a", [1]);
    await set(() => sound, "c", 1);
    await drag(() => size, "a", [2]);
    await pointer("pointerup");
    await press();
    expect(shown()).toMatchObject({ a: 1, c: 1 });
    await press();
    expect(shown()).toMatchObject({ a: 1, c: 0 });
    await press();
    expect(shown()).toMatchObject({ a: 0, c: 0 });
  });
});

describe("a slider moved by the arrow keys", () => {
  const input = async (field: HTMLInputElement, update: Values) => {
    const change = () => size.change((now) => ({ ...now, ...update }));
    field.addEventListener("input", change, { once: true });
    await act(async () => void field.dispatchEvent(new Event("input", { bubbles: true })));
  };
  const field = (type: string) => {
    const made = Object.assign(document.createElement("input"), { type });
    document.body.append(made);
    fields.push(made);
    return made;
  };
  const fields: HTMLInputElement[] = [];
  afterEach(() => {
    for (const made of fields.splice(0)) made.remove();
  });

  it("is one change whatever parts it touches", async () => {
    const slider = field("range");
    slider.focus();
    await input(slider, { a: 1, b: 1 });
    await input(slider, { b: 2 });
    await input(slider, { b: 3 });
    expect(shown()).toMatchObject({ a: 1, b: 3 });
    await press();
    expect(shown()).toMatchObject({ a: 0, b: 0 });
    expect(undo.label).toBeNull();
  });

  it.each([
    ["another slider", async () => field("range").focus()],
    ["a click", async () => void window.dispatchEvent(new Event("pointerdown"))],
    ["a pause in which it is saved", () => wait()],
  ])("is another change after %s", async (_, between) => {
    const slider = field("range");
    slider.focus();
    await input(slider, { a: 1, b: 1 });
    await act(async () => void (await between()));
    await pointer("pointerup");
    slider.focus();
    await input(slider, { b: 2 });
    await press();
    expect(shown()).toMatchObject({ a: 1, b: 1 });
    await press();
    expect(shown()).toMatchObject({ a: 0, b: 0 });
  });

  it("leaves a text field as it is", async () => {
    const text = field("text");
    text.focus();
    await input(text, { a: 1, b: 1 });
    await input(text, { b: 2 });
    await press();
    expect(shown()).toMatchObject({ a: 1, b: 1 });
  });
});

describe("while the profile is read", () => {
  it("keeps a change unsaved until that is done", async () => {
    ready = false;
    known = false;
    await render();
    await set(() => size, "a", 1);
    await wait();
    expect(size.unsaved).toBe(true);
    expect(written).toEqual([]);
    ready = true;
    known = true;
    await render();
    await wait();
    await end("saved");
    expect(profile.a).toBe(1);
  });

  it("writes what a flush asks for as soon as it can", async () => {
    ready = false;
    await render();
    await set(() => size, "a", 1);
    let saved: boolean | null = null;
    await act(async () => void size.flush().then((answer) => (saved = answer)));
    expect(written).toEqual([]);
    ready = true;
    await render();
    await end("saved");
    expect(profile.a).toBe(1);
    expect(saved).toBe(true);
  });

  it("leaves a step for later, and takes it back then", async () => {
    await set(() => size, "a", 1);
    await wait();
    await end("saved");
    thing = "two";
    await render();
    known = false;
    thing = "one";
    await render();
    await press();
    expect(undo.label).toBe("size");
    expect(undo.gone).toEqual([]);
    known = true;
    await render();
    await press();
    await end("saved");
    expect(profile.a).toBe(0);
  });

  it("does not put a step of one thing on another", async () => {
    await set(() => size, "a", 1);
    await wait();
    await end("saved");
    thing = "two";
    await render();
    await press();
    expect(shown().a).toBe(1);
    expect(undo.gone).toEqual(["size: It was changed again since."]);
  });
});

it("offers a change again when what was made after taking it back can't be saved", async () => {
  keepFailed = false;
  await render();
  await set(() => size, "a", 1);
  await wait();
  await press();
  await set(() => size, "a", 2);
  await end("saved");
  await wait();
  await end("failed");
  expect(shown().a).toBe(1);
  expect(undo.label).toBe("size");
  await press();
  await end("saved");
  expect(profile.a).toBe(0);
  expect(undo.label).toBeNull();
});

it("shows what the profile kept where a save may keep something else", async () => {
  reread = true;
  await render();
  await set(() => size, "a", 1);
  await wait();
  await end("other");
  expect(shown().a).toBe(0);
  expect(size.unsaved).toBe(false);
});

it("saves what is taken back at once", async () => {
  await set(() => size, "a", 1);
  await wait();
  await end("saved");
  await press();
  expect(written.at(-1)).toEqual({ a: 0, b: 0 });
});

/** Numbers that look random and are the same every time. */
function dice(seed: number) {
  let state = seed + 1;
  return (sides: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * sides);
  };
}

describe("any order of changes, Undos and saves of two settings", () => {
  it.each(Array.from({ length: 40 }, (_, seed) => seed))(
    "ends with the same on screen and in the profile, and as the player made it (%i)",
    async (seed) => {
      const roll = dice(seed);
      // Each change with what it replaced, newest last.
      const made: { name: string; before: number }[] = [];
      const expected: Values = { ...profile };
      for (let turn = 0; turn < 50; turn += 1) {
        const move = roll(8);
        if (move < 3) {
          const name = ["a", "b", "c", "d"][roll(4)];
          const value = roll(4);
          if (expected[name] === value) continue;
          made.push({ name, before: expected[name] });
          expected[name] = value;
          await set(() => (name < "c" ? size : sound), name, value);
        } else if (move < 5) {
          const last = made.pop();
          if (!last) continue;
          expected[last.name] = last.before;
          await press();
        } else if (move === 5) {
          await act(async () => vi.advanceTimersByTimeAsync([200, 701][roll(2)]));
        } else if (running) await end("saved");
        expect(shown()).toEqual(expected);
      }
      for (let turn = 0; turn < 6; turn += 1) {
        await wait();
        await end("saved");
      }
      expect(shown()).toEqual(expected);
      expect(profile).toEqual(expected);
      expect(size.unsaved || sound.unsaved).toBe(false);
      expect(undo.label === null).toBe(made.length === 0);
    },
  );
});

describe("whatever fails, locks or is read in between", () => {
  it.each([...Array.from({ length: 60 }, (_, seed) => seed), 197, 201, 641])(
    "shows what the profile holds in the end, and Undo leads back to the start (%i)",
    async (seed) => {
      const roll = dice(1000 + seed);
      keepFailed = seed % 2 === 0;
      await render();
      const sets = [["a"], ["b"], ["a", "b"], ["c"], ["d"], ["c", "d"]];
      let changes = 0;
      const story: string[] = [];
      for (let turn = 0; turn < 60; turn += 1) {
        const move = roll(12);
        if (move < 4 && changes < 25) {
          const names = sets[roll(sets.length)];
          const values = Object.fromEntries(names.map((name) => [name, roll(4)]));
          const of = names[0] < "c" ? size : sound;
          changes += 1;
          story.push(`change ${JSON.stringify(values)}`);
          await act(async () => of.change((now) => ({ ...now, ...values })));
        } else if (move < 6 && !locked && thing === "one") {
          story.push(`undo ${undo.label}`);
          await press();
        } else if (move < 9) {
          const how = (["saved", "failed", "half"] as const)[roll(3)];
          if (running) story.push(how);
          else story.push("wait");
          if (running) await end(how);
          else await wait();
        } else {
          if (move === 9) locked = !locked;
          else if (move === 10) known = ready = !ready;
          // Settings are saved before the profile gets another one of these.
          else if (!running && !size.saving && !size.unsaved)
            thing = thing === "one" ? "two" : "one";
          story.push(`locked ${locked} ready ${ready} ${thing}`);
          await render();
        }
        // The other one holds the same, but nothing of the player's.
        if (thing === "two") {
          thing = "one";
          await render();
        }
      }
      locked = false;
      ready = known = true;
      await render();
      const settle = async () => {
        for (let turn = 0; turn < 8 && (size.unsaved || sound.unsaved || running); turn += 1) {
          await act(async () => {
            void size.flush();
            void sound.flush();
          });
          await end("saved");
        }
      };
      await settle();
      expect(size.unsaved || sound.unsaved, story.join(", ")).toBe(false);
      expect(shown(), story.join(", ")).toEqual(profile);
      for (let turn = 0; undo.label !== null && turn < 40; turn += 1) {
        story.push(`undo ${undo.label}`);
        await press();
        await settle();
      }
      expect(profile, story.join(", ")).toEqual({ a: 0, b: 0, c: 0, d: 0 });
      expect(shown(), story.join(", ")).toEqual(profile);
      expect(undo.gone, story.join(", ")).toEqual([]);
    },
  );
});
