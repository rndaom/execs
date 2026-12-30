// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSetting } from "../../hooks/useSetting";
import { TestUndo } from "../undo-test-helpers";
import { PanelChoice, PanelStep } from "./Choices";

let box: HTMLDivElement;
let root: Root;
const picked = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const find = <E extends HTMLElement>(selector: string) => {
  const found = document.querySelector<E>(selector);
  if (!found) throw new Error(`No ${selector}`);
  return found;
};
const click = (selector: string) => act(async () => find(selector).click());
const press = (selector: string, key: string) =>
  act(async () => {
    find(selector).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
const type = (text: string) =>
  act(async () => {
    const input = find<HTMLInputElement>("input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const pointer = (selector: string, event: string) =>
  act(async () => {
    find(selector).dispatchEvent(new MouseEvent(event, { bubbles: true }));
  });

const LINE = ".panel-choice-line";
const LESS = '[aria-label="Previous"]';
const MORE = '[aria-label="Next"]';

describe("PanelChoice", () => {
  const LEVELS = ["Off", "Low", "High"].map((label) => ({ id: label.toLowerCase(), label }));

  function Levels({ options = LEVELS, start = "low" }) {
    const [value, setValue] = useState(start);
    return (
      <PanelChoice
        label="Shadows"
        options={options}
        value={value}
        onPick={(next) => {
          picked(next);
          setValue(next);
        }}
      />
    );
  }

  it("steps through its choices, up to the last one", async () => {
    await act(async () => root.render(<Levels />));
    expect(find(LINE).getAttribute("aria-label")).toBe("Shadows: Low");
    await click(MORE);
    expect(find(LINE).getAttribute("aria-label")).toBe("Shadows: High");
    expect(find<HTMLButtonElement>(MORE).disabled).toBe(true);
    await press(LINE, "ArrowLeft");
    await press(LINE, "ArrowLeft");
    await press(LINE, "ArrowLeft");
    expect(picked.mock.calls.flat()).toEqual(["high", "low", "off"]);
    expect(find<HTMLButtonElement>(LESS).disabled).toBe(true);
  });

  it("shows all of them, with the keyboard on the one in use", async () => {
    await act(async () => root.render(<Levels />));
    await click(LINE);
    const options = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(options.map(({ textContent }) => textContent)).toEqual(["Off", "Low", "High"]);
    expect(document.activeElement).toBe(options[1]);
    await act(async () => options[1].click());
    expect(picked).not.toHaveBeenCalled();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    await click(LINE);
    await act(async () =>
      document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')[0].click(),
    );
    expect(picked).toHaveBeenCalledWith("off");
  });

  it("takes the other one of two with a click", async () => {
    await act(async () => root.render(<Levels options={LEVELS.slice(0, 2)} />));
    await click(LINE);
    await click(LINE);
    expect(picked.mock.calls.flat()).toEqual(["off", "low"]);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it("shows a value it does not know, and leads from it to the first", async () => {
    await act(async () => root.render(<Levels start="custom" />));
    expect(find(".panel-choice-value").textContent).toBe("custom");
    expect(find<HTMLButtonElement>(LESS).disabled).toBe(true);
    await click(MORE);
    expect(picked).toHaveBeenCalledWith("off");
  });
});

describe("PanelStep", () => {
  const undo = new TestUndo();
  const save = vi.fn(async (take: () => unknown) => {
    take();
    return true;
  });

  function Length({ step = 1 }) {
    const { value, change } = useSetting<{ length: number }>({
      record: "one",
      seed: SEED,
      locked: false,
      save,
      name: () => "length",
    });
    return (
      <PanelStep
        label="Length"
        value={value.length}
        min={0}
        max={20}
        step={step}
        onChange={(length) => {
          picked(length);
          change({ length });
        }}
      />
    );
  }
  const SEED = { length: 10 };
  const show = (step?: number) =>
    act(async () =>
      root.render(
        <undo.Provider>
          <Length step={step} />
        </undo.Provider>,
      ),
    );
  const text = () => find<HTMLInputElement>("input").value;
  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

  /** Holds for this many steps after the first moment, each drawn before the next. */
  const hold = async (steps: number) => {
    await wait(340);
    for (let count = 0; count < steps; count += 1) await wait(60);
  };

  it("goes on while an arrow is held, as one change", async () => {
    await show();
    await pointer(MORE, "pointerdown");
    await hold(4);
    await pointer(MORE, "pointerup");
    await click(MORE);
    await wait(1000);
    expect(text()).toBe("14");
    await act(async () => void undo.press());
    await wait(1000);
    expect(text()).toBe("10");
    expect(undo.label).toBeNull();
  });

  it("stops at its ends", async () => {
    await show();
    await pointer(MORE, "pointerdown");
    await hold(30);
    expect(text()).toBe("20");
    expect(picked).toHaveBeenCalledTimes(10);
    expect(find<HTMLButtonElement>(MORE).disabled).toBe(true);
  });

  it("takes what is typed once it is within the bounds", async () => {
    await show();
    await type("150");
    expect(find("input").getAttribute("aria-invalid")).toBe("true");
    expect(picked).not.toHaveBeenCalled();
    await type("15");
    expect(picked.mock.calls).toEqual([[15]]);
    await press("input", "ArrowDown");
    expect(text()).toBe("14");
  });

  it("changes nothing when its name is clicked, which belongs to the field", async () => {
    await show();
    await click("label .panel-choice-line");
    expect(picked).not.toHaveBeenCalled();
    expect(find<HTMLInputElement>("input").labels?.[0]).toBe(find("label"));
    expect(find<HTMLButtonElement>(LESS).labels).toHaveLength(0);
  });

  it("shows a value of its file as exact as it is", async () => {
    await act(async () =>
      root.render(
        <PanelStep label="Speed" value={0.875} min={0.1} max={10} step={0.1} onChange={picked} />,
      ),
    );
    expect(text()).toBe("0.875");
  });

  it("keeps its steps clean of rounding errors", async () => {
    await show(0.1);
    for (let count = 0; count < 3; count += 1) await click(MORE);
    expect(picked.mock.calls.flat()).toEqual([10.1, 10.2, 10.3]);
  });
});
