// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Api } from "../lib/api";
import type { Tf2Install } from "../lib/bridge";
import { useTf2Install } from "./useTf2Install";

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => vi.unstubAllGlobals());

it("keeps a browsed folder listed and selected when the scan finishes later", async () => {
  const found = { path: "/steam/tf2" } as Tf2Install;
  const picked = { path: "/other/tf2" } as Tf2Install;
  let finishScan: (installs: Tf2Install[]) => void = () => {};
  const api = {
    getTf2Root: async () => null,
    getMissingTf2Root: async () => null,
    scanTf2Installs: () =>
      new Promise<Tf2Install[]>((resolve) => {
        finishScan = resolve;
      }),
    browseTf2Root: async () => picked,
  } as unknown as Api;
  const options = { setError: vi.fn(), setBusy: vi.fn(), onChanged: vi.fn() };
  let install!: ReturnType<typeof useTf2Install>;
  function Harness() {
    install = useTf2Install(api, options);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Harness)));
  await act(async () => install.browse());
  await act(async () => finishScan([found]));

  expect(install.scanning).toBe(false);
  expect(install.installs).toEqual([found, picked]);
  expect(install.selected).toBe(picked.path);
  await act(async () => root.unmount());
});
