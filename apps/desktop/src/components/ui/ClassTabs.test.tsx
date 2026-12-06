// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClassTabs, type TabItem } from "./ClassTabs";

type BoxRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

let box: HTMLDivElement;
let root: Root;
let rootClientWidth: number;
let buttonRects: Record<string, BoxRect>;
let observerInstances: number;
let observerDisconnects: number;
let observedElements: Set<Element>;
let triggerResize: () => void;

function defineLayoutProps() {
  const strip = box.querySelector<HTMLElement>(".class-tabs");
  if (strip && !Object.hasOwn(strip, "clientWidth")) {
    Object.defineProperty(strip, "clientWidth", {
      configurable: true,
      get: () => rootClientWidth,
    });
  }
  for (const button of box.querySelectorAll<HTMLElement>(".class-tab")) {
    if (Object.hasOwn(button, "offsetLeft")) continue;
    Object.defineProperty(button, "offsetLeft", {
      configurable: true,
      get: () => buttonRects[button.id]?.left ?? 0,
    });
    Object.defineProperty(button, "offsetTop", {
      configurable: true,
      get: () => buttonRects[button.id]?.top ?? 0,
    });
    Object.defineProperty(button, "offsetWidth", {
      configurable: true,
      get: () => buttonRects[button.id]?.width ?? 0,
    });
    Object.defineProperty(button, "offsetHeight", {
      configurable: true,
      get: () => buttonRects[button.id]?.height ?? 0,
    });
  }
}

async function renderTabs(
  tabs: TabItem<"overview" | "visuals" | "engine">[],
  selected: "overview" | "visuals" | "engine",
  onSelect: (id: "overview" | "visuals" | "engine") => void = () => undefined,
) {
  await act(async () => {
    root.render(
      <ClassTabs
        tabs={tabs}
        selected={selected}
        label="Performance sections"
        idPrefix="perf"
        panelId="perf-panel"
        onSelect={onSelect}
      />,
    );
  });
  defineLayoutProps();
  // Re-run layout measurement once jsdom getters are attached on first render.
  await act(async () => {
    triggerResize();
  });
}

function stripEl() {
  const el = box.querySelector<HTMLElement>(".class-tabs");
  if (!el) throw new Error("Missing .class-tabs");
  return el;
}

function indicatorEl() {
  return box.querySelector<HTMLElement>(".class-tabs-indicator");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  observerInstances = 0;
  observerDisconnects = 0;
  observedElements = new Set();
  triggerResize = () => undefined;

  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        observerInstances += 1;
        triggerResize = () => callback([], this as unknown as ResizeObserver);
      }
      observe(target: Element) {
        observedElements.add(target);
      }
      disconnect() {
        observerDisconnects += 1;
        observedElements.clear();
      }
    },
  );

  rootClientWidth = 400;
  buttonRects = {
    "perf-overview": { left: 0, top: 0, width: 80, height: 40 },
    "perf-visuals": { left: 84, top: 0, width: 72, height: 40 },
    "perf-engine": { left: 160, top: 0, width: 120, height: 40 },
  };

  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

const BASE_TABS: TabItem<"overview" | "visuals" | "engine">[] = [
  { id: "overview", label: "Overview" },
  { id: "visuals", label: "Visuals" },
  { id: "engine", label: "Engine & pacing" },
];

describe("ClassTabs", () => {
  it("snaps initial indicator placement and glides on selection changes without recreating ResizeObserver", async () => {
    await act(async () => {
      root.render(
        <ClassTabs
          tabs={BASE_TABS}
          selected="overview"
          label="Performance sections"
          idPrefix="perf"
          panelId="perf-panel"
          onSelect={() => undefined}
        />,
      );
    });
    // Before jsdom geometry is defined, offsetWidth === 0 hides the indicator.
    expect(stripEl().getAttribute("data-indicator")).toBeNull();
    expect(indicatorEl()).toBeNull();

    defineLayoutProps();
    await act(async () => {
      triggerResize();
    });

    expect(stripEl().getAttribute("data-indicator")).toBe("true");
    expect(indicatorEl()?.getAttribute("data-ready")).toBe("false");
    expect(indicatorEl()?.style.transform).toBe("translate3d(0px, 39px, 0) scaleX(0.2)");

    const initialObservers = observerInstances;

    await act(async () => {
      root.render(
        <ClassTabs
          tabs={BASE_TABS}
          selected="engine"
          label="Performance sections"
          idPrefix="perf"
          panelId="perf-panel"
          onSelect={() => undefined}
        />,
      );
    });

    expect(indicatorEl()?.getAttribute("data-ready")).toBe("true");
    expect(indicatorEl()?.style.transform).toBe("translate3d(160px, 39px, 0) scaleX(0.3)");
    expect(observerInstances).toBe(initialObservers);
    expect(observerDisconnects).toBe(0);
  });

  it("synchronously snaps indicator when tab meta badges change without root resize", async () => {
    await renderTabs(BASE_TABS, "engine");
    expect(indicatorEl()?.style.transform).toBe("translate3d(160px, 39px, 0) scaleX(0.3)");

    // Simulate badges appearing on wrapped or fixed-width strip (rootClientWidth unchanged).
    buttonRects["perf-overview"] = { left: 0, top: 0, width: 100, height: 40 };
    buttonRects["perf-visuals"] = { left: 104, top: 0, width: 92, height: 40 };
    buttonRects["perf-engine"] = { left: 200, top: 0, width: 140, height: 40 };

    await act(async () => {
      root.render(
        <ClassTabs
          tabs={[
            { id: "overview", label: "Overview", meta: 1 },
            { id: "visuals", label: "Visuals", meta: 3 },
            { id: "engine", label: "Engine & pacing", meta: 1 },
          ]}
          selected="engine"
          label="Performance sections"
          idPrefix="perf"
          panelId="perf-panel"
          onSelect={() => undefined}
        />,
      );
    });

    expect(indicatorEl()?.getAttribute("data-ready")).toBe("false");
    expect(indicatorEl()?.style.transform).toBe("translate3d(200px, 39px, 0) scaleX(0.35)");
  });

  it("observes individual tab buttons and updates when a button resizes", async () => {
    await renderTabs(BASE_TABS, "visuals");

    const strip = stripEl();
    const buttons = Array.from(box.querySelectorAll<HTMLElement>(".class-tab"));
    expect(observedElements.has(strip)).toBe(true);
    for (const button of buttons) {
      expect(observedElements.has(button)).toBe(true);
    }

    buttonRects["perf-visuals"] = { left: 84, top: 0, width: 100, height: 40 };
    await act(async () => {
      triggerResize();
    });

    expect(indicatorEl()?.getAttribute("data-ready")).toBe("false");
    expect(indicatorEl()?.style.transform).toBe("translate3d(84px, 39px, 0) scaleX(0.25)");
  });

  it("clears indicator while hidden and snaps cleanly when revealed", async () => {
    await renderTabs(BASE_TABS, "visuals");
    expect(stripEl().getAttribute("data-indicator")).toBe("true");

    // Hide parent pane: offsetWidth drops to 0.
    buttonRects["perf-visuals"] = { left: 0, top: 0, width: 0, height: 0 };
    await act(async () => {
      triggerResize();
    });
    expect(stripEl().getAttribute("data-indicator")).toBeNull();
    expect(indicatorEl()).toBeNull();

    // Reveal again: snaps without animating from stale coordinates.
    buttonRects["perf-visuals"] = { left: 84, top: 0, width: 72, height: 40 };
    await act(async () => {
      triggerResize();
    });
    expect(stripEl().getAttribute("data-indicator")).toBe("true");
    expect(indicatorEl()?.getAttribute("data-ready")).toBe("false");
    expect(indicatorEl()?.style.transform).toBe("translate3d(84px, 39px, 0) scaleX(0.18)");
  });

  it("calls onSelect on click and maintains aria-selected and roving tabIndex", async () => {
    const onSelect = vi.fn();
    await renderTabs(BASE_TABS, "overview", onSelect);

    const overviewBtn = box.querySelector<HTMLButtonElement>("#perf-overview");
    const engineBtn = box.querySelector<HTMLButtonElement>("#perf-engine");
    expect(overviewBtn?.getAttribute("aria-selected")).toBe("true");
    expect(overviewBtn?.tabIndex).toBe(0);
    expect(engineBtn?.getAttribute("aria-selected")).toBe("false");
    expect(engineBtn?.tabIndex).toBe(-1);

    await act(async () => {
      engineBtn?.click();
    });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("engine");

    await renderTabs(BASE_TABS, "engine", onSelect);
    expect(overviewBtn?.getAttribute("aria-selected")).toBe("false");
    expect(overviewBtn?.tabIndex).toBe(-1);
    expect(engineBtn?.getAttribute("aria-selected")).toBe("true");
    expect(engineBtn?.tabIndex).toBe(0);
  });
});
