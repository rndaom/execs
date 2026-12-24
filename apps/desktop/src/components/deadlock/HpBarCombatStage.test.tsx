// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stockHpBarConfig } from "../../lib/deadlock-hpbars-ui";
import { HpBarCombatStage } from "./HpBarCombatStage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sceneMounted = vi.hoisted(() => vi.fn());
vi.mock("./HpBarScene3D", async () => {
  const { useEffect } = await import("react");
  return {
    default: () => {
      useEffect(() => {
        sceneMounted();
      }, []);
      return null;
    },
  };
});

let box: HTMLDivElement;
let root: Root;

beforeEach(() => {
  sceneMounted.mockClear();
  vi.stubGlobal("WebGL2RenderingContext", class {});
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as never);
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function render(active: boolean) {
  await act(async () => {
    root.render(<HpBarCombatStage config={stockHpBarConfig()} demoSignal={null} active={active} />);
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

it("loads the 3D scene once HP Bars is first opened and keeps it", async () => {
  await render(false);
  expect(sceneMounted).not.toHaveBeenCalled();
  await render(true);
  expect(sceneMounted).toHaveBeenCalledOnce();
  await render(false);
  await render(true);
  expect(sceneMounted).toHaveBeenCalledOnce();
});
