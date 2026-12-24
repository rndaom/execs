// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { Api } from "../lib/api";
import { type DeadlockInstallState, useDeadlockInstall } from "./useDeadlockInstall";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("keeps a folder picked before the scan finishes", async () => {
  const picked = { path: "/manual" };
  const found = { path: "/steam" };
  let finish: (items: { path: string }[]) => void = () => {};
  const api = {
    getDeadlockRoot: async () => null,
    getMissingDeadlockRoot: async () => null,
    scanDeadlockInstalls: () =>
      new Promise<{ path: string }[]>((resolve) => {
        finish = resolve;
      }),
    browseDeadlockRoot: async () => picked,
  } as Api;
  const options = { enabled: true, setError: vi.fn(), setBusy: vi.fn() };
  let state: DeadlockInstallState | undefined;
  function Finder() {
    state = useDeadlockInstall(api, options);
    return null;
  }

  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Finder)));
  await act(async () => state?.browse());
  expect(state?.scanning).toBe(true);
  await act(async () => finish([found]));
  expect(state?.scanning).toBe(false);
  expect(state?.installs).toEqual([found, picked]);
  expect(state?.selected).toBe(picked.path);
  await act(async () => root.unmount());
});
