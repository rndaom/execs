// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TidyReport } from "../lib/bridge";
import { useStartupTidy } from "./useStartupTidy";

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => vi.unstubAllGlobals());

it("shows the report when the app turns busy during the tidy-up", async () => {
  const done = {} as TidyReport;
  let finish: (report: TidyReport) => void = () => {};
  const api = {
    runAutomaticTidyUp: vi.fn(
      () =>
        new Promise<TidyReport | null>((resolve) => {
          finish = resolve;
        }),
    ),
  };
  let report: TidyReport | null = null;
  function Harness({ busy }: { busy: boolean }) {
    report = useStartupTidy(api, { ready: true, running: false, busy }, () => {}).report;
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Harness, { busy: false })));
  await act(async () => root.render(createElement(Harness, { busy: true })));
  await act(async () => finish(done));
  expect(report).toBe(done);
  expect(api.runAutomaticTidyUp).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
});
