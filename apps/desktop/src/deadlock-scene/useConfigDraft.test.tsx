// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ToastProvider } from "../components/ui/Toast";
import { AUTOSAVE_DELAY_MS } from "../hooks/useAutosave";
import type { SettingOptions } from "../hooks/useSetting";
import type { DeadlockProfileDetail } from "../lib/bridge";
import {
  deadlockBindParts,
  deadlockBindsFromParts,
  emptyDeadlockBindsConfig,
} from "../lib/deadlock-binds-ui";
import { perfFromParts, perfParts } from "../lib/deadlock-perf-ui";
import { TestUndo } from "../scene/undo-test-helpers";
import type { ConfigDraft } from "./panel/host";
import { useConfigDraft } from "./useConfigDraft";

let root: Root;
let undo: TestUndo;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  root = createRoot(document.createElement("div"));
  undo = new TestUndo();
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const saved = () => act(async () => vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS + 50));

/** Changes one setting, takes it back after its save, and answers what was written. */
async function thereAndBack<T extends object>(
  seed: T,
  update: Partial<T>,
  options: Pick<SettingOptions<T>, "split" | "join"> = {},
): Promise<string[]> {
  const written: string[] = [];
  let draft: ConfigDraft<T> | undefined;
  function Page() {
    const [config, setConfig] = useState(seed);
    draft = useConfigDraft<T>({
      ...options,
      profileId: "main",
      tab: "gameplay",
      seed: config,
      locked: false,
      name: () => "setting",
      save: async (action) => {
        await action();
        return true;
      },
      write: async (next) => {
        // The app's core gets JSON, where a name without a value is no name.
        written.push(JSON.stringify(next));
        setConfig(JSON.parse(JSON.stringify(next)));
        return {} as DeadlockProfileDetail;
      },
    });
    return null;
  }
  await act(async () =>
    root.render(
      <ToastProvider>
        <undo.Provider profileId="main">
          <Page />
        </undo.Provider>
      </ToastProvider>,
    ),
  );
  await act(async () => draft?.patch(update));
  await saved();
  await act(async () => void undo.press());
  await saved();
  return written;
}

it("leaves out a setting again that was not set before", async () => {
  expect(await thereAndBack<{ cameraFov?: number }>({}, { cameraFov: 105 })).toEqual([
    '{"cameraFov":105}',
    "{}",
  ]);
});

it("leaves out a graphics setting again that was not set before", async () => {
  const seed = perfFromParts({ preset: "stock" });
  const written = await thereAndBack(
    seed,
    { overrides: { fogQuality: 0 } },
    { split: perfParts, join: perfFromParts },
  );
  expect(written).toHaveLength(2);
  expect(JSON.parse(written[0]).overrides).toEqual({ fogQuality: 0 });
  expect(JSON.parse(written[1])).toEqual(seed);
});

it("leaves out a bind again that was not set before", async () => {
  const seed = emptyDeadlockBindsConfig();
  const written = await thereAndBack(
    seed,
    { consoleBinds: { F1: "say hi" }, itemQuickCast: 1 },
    { split: deadlockBindParts, join: deadlockBindsFromParts },
  );
  expect(written).toHaveLength(2);
  expect(JSON.parse(written[0])).toMatchObject({
    consoleBinds: { F1: "say hi" },
    itemQuickCast: 1,
  });
  expect(JSON.parse(written[1])).toEqual(JSON.parse(JSON.stringify(seed)));
});
