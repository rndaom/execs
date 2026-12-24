// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppFooter } from "../components/AppFooter";
import { ToastProvider } from "../components/ui/Toast";
import { createPreviewApi } from "../lib/preview-bridge";
import type { AppUpdateState } from "./useAppUpdate";

const openExternal = vi.hoisted(() => vi.fn());
vi.mock("../lib/bridge", async (original) => ({
  ...(await original<typeof import("../lib/bridge")>()),
  openExternal,
}));

let box: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

it("reports a link the system cannot open until one opens", async () => {
  openExternal.mockRejectedValueOnce(new Error("No browser found")).mockResolvedValue(undefined);
  const update = { checking: false, progress: null, checkMessage: null } as AppUpdateState;
  await act(async () =>
    root.render(
      <ToastProvider>
        <AppFooter api={createPreviewApi("settings-hud-installed")} update={update} pinned />
      </ToastProvider>,
    ),
  );
  const link = box.querySelector<HTMLButtonElement>('[data-testid="app-report-bug"]');
  await act(async () => link?.click());
  expect(box.querySelector('[data-testid="toast"]')?.textContent).toBe(
    "Could not open the link — No browser found",
  );
  await act(async () => link?.click());
  expect(box.querySelector('[data-testid="toast"]')).toBeNull();
});
