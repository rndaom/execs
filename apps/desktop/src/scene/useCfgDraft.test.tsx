// @vitest-environment jsdom
import { act, useMemo } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../components/ui/Toast";
import { AppStatusProvider } from "../hooks/useAppStatus";
import { AutosavePending } from "../hooks/useAutosave";
import { cfgLines } from "../lib/cfg-lines";
import { seedGameplay, VIEWMODEL_FOV_MAX } from "../lib/gameplay-ui";
import type { CfgDraft, PanelHost } from "./panel/host";
import { TestUndo } from "./undo-test-helpers";
import { useCfgDraft } from "./useCfgDraft";

let root: Root;
let box: HTMLDivElement;
let cfg: CfgDraft;
/** What `config.cfg` sets. */
const inherited = { viewmodel_fov: "54", cl_flipviewmodels: "1" };
let undo: TestUndo;
const save = vi.fn(async (_text: string, _scope: string, _unset: string[]) => {});
const write: PanelHost["write"] = async (action) => (await action()) !== null;
const pending = vi.fn();

function Draft({ profile, text }: { profile: string; text: string }) {
  const seeded = useMemo(() => seedGameplay(text, inherited), [text]);
  const lines = useMemo(() => cfgLines(text, "viewmodels"), [text]);
  cfg = useCfgDraft(profile, "viewmodels", seeded, lines, true, write, save, () => "viewmodel");
  return null;
}

/** The profile as it was just read: its viewmodel FOV, with TF2 running or not. */
async function render(fov: number | null, { running = false, profile = "A" } = {}) {
  const line = fov === null ? "" : `viewmodel_fov ${fov}\n`;
  await act(async () =>
    root.render(
      <ToastProvider>
        <AppStatusProvider value={{ running, busy: false, error: null, setError: () => {} }}>
          <AutosavePending.Provider value={pending}>
            <undo.Provider>
              <Draft profile={profile} text={`cl_crosshair_file myreticle\n${line}`} />
            </undo.Provider>
          </AutosavePending.Provider>
        </AppStatusProvider>
      </ToastProvider>,
    ),
  );
}
const move = (viewmodel_fov: number) => act(async () => cfg.patch({ viewmodel_fov }));
const wait = () => act(async () => vi.advanceTimersByTimeAsync(701));
const fov = () => cfg.draft.viewmodel_fov;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  save.mockClear();
  pending.mockClear();
  undo = new TestUndo();
  box = document.createElement("div");
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("cfg settings that save themselves", () => {
  it("writes the settings of other scopes as they were read", async () => {
    await render(32);
    await move(40);
    await wait();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toContain("cl_crosshair_file myreticle\n");
    expect(save.mock.calls[0][0]).toContain("viewmodel_fov 40\n");
  });

  it("takes newly read values without saving the old ones back", async () => {
    await render(32, { running: true });
    await render(33);
    await render(34);
    await wait();
    expect(fov()).toBe(34);
    expect(save).not.toHaveBeenCalled();
    expect(pending.mock.calls.some(([, value]) => value)).toBe(false);
  });

  it("keeps a change made while TF2 runs and saves it once afterwards", async () => {
    await render(32, { running: true });
    await move(40);
    await render(32, { running: true });
    await wait();
    expect(fov()).toBe(40);
    expect(save).not.toHaveBeenCalled();
    await render(32);
    await render(40);
    await wait();
    expect(save).toHaveBeenCalledTimes(1);
    expect(pending.mock.calls.at(-1)?.[1]).toBe(false);
  });

  it("keeps a newer change when an older save is read back", async () => {
    await render(32);
    await move(40);
    await wait();
    await move(48);
    await render(40);
    expect(fov()).toBe(48);
    await wait();
    expect(save.mock.calls.at(-1)?.[0]).toContain("viewmodel_fov 48\n");
  });

  it("takes its lines out again when there were none before", async () => {
    await render(null);
    expect(fov()).toBe(54);
    await move(60);
    await move(70);
    await wait();
    expect(save.mock.calls[0][2]).toEqual([]);
    await render(70);
    await act(async () => void undo.press());
    expect(fov()).toBe(60);
    await act(async () => void undo.press());
    expect(fov()).toBe(54);
    expect(cfg.draft.cl_flipviewmodels).toBe(1);
    await wait();
    expect(save.mock.lastCall?.[2]).toEqual([
      "viewmodel_fov",
      "tf_use_min_viewmodels",
      "r_drawviewmodel",
      "r_drawtracers_firstperson",
      "cl_flipviewmodels",
    ]);
  });

  it("never saves one profile's change to another", async () => {
    await render(32, { running: true });
    await move(40);
    await render(24, { profile: "B" });
    await wait();
    expect(fov()).toBe(24);
    expect(save).not.toHaveBeenCalled();
  });

  it("saves nothing for a value TF2 would not take differently", async () => {
    await render(VIEWMODEL_FOV_MAX);
    await move(200);
    expect(cfg.unsaved).toBe(false);
    await wait();
    expect(save).not.toHaveBeenCalled();
  });
});
