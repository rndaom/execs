// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { OperationError } from "./OperationError";
import { type ToastApi, ToastProvider, useToast } from "./Toast";

afterEach(() => vi.unstubAllGlobals());

it("keeps errors on screen when Escape already closed something else", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let toast: ToastApi | undefined;
  function Capture() {
    toast = useToast();
    return null;
  }
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const onDismiss = vi.fn();
  await act(async () =>
    root.render(
      <ToastProvider>
        <Capture />
        <OperationError message="Could not save" onDismiss={onDismiss} />
      </ToastProvider>,
    ),
  );
  await act(async () => toast?.failSave("disk full", "Could not save Sounds"));
  const shown = () => box.querySelector('[data-testid="toast"]')?.textContent ?? "";
  const pressEscape = async (handled: boolean) => {
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    if (handled) event.preventDefault();
    await act(async () => document.body.dispatchEvent(event));
  };

  await pressEscape(true);
  expect(onDismiss).not.toHaveBeenCalled();
  expect(shown()).toContain("disk full");
  await pressEscape(false);
  expect(onDismiss).toHaveBeenCalledOnce();
  expect(shown()).not.toContain("disk full");
  await act(async () => root.unmount());
  box.remove();
});
