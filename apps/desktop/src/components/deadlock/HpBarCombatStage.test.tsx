// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stockHpBarConfig } from "../../lib/deadlock-hpbars-ui";
import { HpBarCombatStage } from "./HpBarCombatStage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sceneMounted = vi.hoisted(() => vi.fn());
const loseContext = vi.fn();
vi.mock("./HpBarScene3D", async () => {
  const { useEffect } = await import("react");
  return {
    default: ({ onWebglUnavailable }: { onWebglUnavailable: () => void }) => {
      useEffect(() => {
        sceneMounted();
      }, []);
      return <button type="button" data-testid="lose-scene" onClick={onWebglUnavailable} />;
    },
  };
});

let box: HTMLDivElement;
let root: Root;

beforeEach(() => {
  sceneMounted.mockClear();
  loseContext.mockClear();
  vi.stubGlobal("WebGL2RenderingContext", class {});
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    getExtension: () => ({ loseContext }),
  } as never);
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

it("releases the context it used to check for WebGL", async () => {
  await render(true);
  expect(HTMLCanvasElement.prototype.getContext).toHaveBeenCalled();
  expect(loseContext).toHaveBeenCalledTimes(
    vi.mocked(HTMLCanvasElement.prototype.getContext).mock.calls.length,
  );
});

it("tries the 3D scene again when HP Bars is reopened after it failed", async () => {
  await render(true);
  await act(async () =>
    box.querySelector<HTMLButtonElement>('[data-testid="lose-scene"]')?.click(),
  );
  expect(box.querySelector('[data-testid="lose-scene"]')).toBeNull();
  await render(false);
  await render(true);
  expect(sceneMounted).toHaveBeenCalledTimes(2);
});
