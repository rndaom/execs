// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { DotBackdrop } from "./DotBackdrop";

afterEach(() => {
  delete document.documentElement.dataset.motion;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("stops following the pointer when Reduced motion is applied after it opens", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const context = new Proxy({}, { get: () => () => {}, set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 800, 600),
  );
  const frame = vi.fn((_: FrameRequestCallback) => 0);
  vi.stubGlobal("requestAnimationFrame", frame);
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(<DotBackdrop />));
  const move = (x: number) =>
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: x, clientY: 500 }));

  frame.mockClear();
  move(600);
  move(620);
  expect(frame).toHaveBeenCalled();

  document.documentElement.dataset.motion = "reduce";
  frame.mockClear();
  move(640);
  move(660);
  expect(frame).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  box.remove();
});
