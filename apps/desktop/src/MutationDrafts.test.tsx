// @vitest-environment jsdom
// biome-ignore-all lint/suspicious/noExplicitAny: Fault-injected IPC models disk snapshots without touching player files.
import { act, useMemo } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "./components/ui/Toast";
import { AppStatusProvider } from "./hooks/useAppStatus";
import { SettingsHost } from "./SettingsHost";

// The scene needs a graphics card, and pixel decoding is a browser boundary. The
// panel, draft, host, queue and toast are real.
vi.mock("./crosshair/useCrosshairImport", () => ({
  useCrosshairImport: ({ onImage }: { onImage: (pixels: number[], label: string) => void }) => ({
    pick: async () => onImage([1, 2, 3, 255], "fixture"),
    reading: false,
    error: null,
  }),
}));
vi.mock("./scene/ScenePane", async () => {
  const { CrosshairPanel } = await import("./scene/panel/CrosshairPanel");
  const { useCrosshairSetting } = await import("./crosshair/useCrosshairSetting");
  const { cfgLines } = await import("./lib/cfg-lines");
  const { seedGameplay } = await import("./lib/gameplay-ui");
  type Host = import("./scene/panel/host").PanelHost;
  type Props = import("react").ComponentProps<typeof import("./scene/ScenePane").default>;
  return {
    default: ({
      api,
      detail,
      managedText,
      effective,
      cfgReady,
      writeCfg,
      packPreviews,
      writeFor,
      panes,
    }: Props) => {
      const seeded = useMemo(() => seedGameplay(managedText, effective), [managedText, effective]);
      const crosshair = useCrosshairSetting({
        profileId: detail.id,
        record: detail.crosshair ?? null,
        settings: seeded,
        lines: useMemo(() => cfgLines(managedText, "crosshair"), [managedText]),
        packPreviews,
        ready: cfgReady,
        api,
        write: writeFor("crosshair"),
        writeCfg,
      });
      const host = {
        api,
        detail,
        crosshair,
        write: writeFor("crosshair"),
        ready: cfgReady,
        blocked: null,
        scene: null,
        weapon: null,
        memory: { cls: "scout", held: {} },
        aim: { show: () => {} },
      } as unknown as Host;
      return <CrosshairPanel host={host} pane={panes.crosshair} />;
    },
  };
});

let root: Root;
let box: HTMLDivElement;
let detail: any;
let comfig: any;
let cfg: string;
let api: any;
let props: any;
const path = "tf/cfg/execs_gameplay.cfg";
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "Audio",
    class {
      pause = vi.fn();
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  localStorage.clear();
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  cfg = 'tf_dingaling_volume 0.75\ntf_dingalingaling 1\ncl_crosshair_file ""\n';
  detail = {
    id: "A",
    layer: "vanilla",
    files: [{ path }],
    launchOptions: "",
    crosshair: { id: "execs-crosshairs", shape: "cross", assignments: {} },
    hitsound: { hit: { name: "own.wav", source: "file", token: "a".repeat(32), boost: 0 } },
  };
  comfig = { preset: "medium", modules: {}, addons: [] };
  api = {
    getActiveProfileDetail: vi.fn(async () => detail),
    getFilesContext: vi.fn(async () => ({
      profileId: detail.id,
      root: "fixture",
      layer: detail.layer,
    })),
    readProfileFile: vi.fn(async () => ({ path, text: cfg })),
    getComfigState: vi.fn(async () => comfig),
    getStockCrosshairSprites: vi.fn(async () => ({})),
    getCrosshairContentSources: vi.fn(async () => ({ hits: {}, incomplete: [] })),
    getCrosshairSourceStatus: vi.fn(async () => ({ state: "none" })),
    getGameResolution: vi.fn(async () => null),
    getPackCrosshairPreviews: vi.fn(async () => ({})),
    comfigHitsoundIndex: async () => [],
    listStockHitsounds: vi.fn(async () => []),
    getHitsoundSources: vi.fn(async () => ({ hits: {}, incomplete: [] })),
    pickHitsoundFile: vi.fn(async () => ({
      token: "b".repeat(32),
      name: "Next sound.wav",
      converted: false,
      info: {
        formatTag: 1,
        channels: 1,
        sampleRate: 44100,
        bitsPerSample: 16,
        dataBytes: 2,
        durationMs: 1,
      },
    })),
    writeManagedCfg: vi.fn(async (_path: string, text: string) => {
      cfg = text;
      return detail;
    }),
    applyCrosshairs: vi.fn(async (shape, assignments, _pixels, color, library, design) => {
      detail = {
        ...detail,
        crosshair: {
          id: "execs-crosshairs",
          shape,
          assignments,
          color,
          library: Object.fromEntries(
            Object.entries(library).map(([name, asset]: any) => [name, asset.format]),
          ),
          design,
        },
      };
      return detail;
    }),
    applyHitsounds: vi.fn(async (hit: any) => {
      if (hit.change === "install") {
        detail = {
          ...detail,
          hitsound: {
            hit: {
              ...detail.hitsound.hit,
              boost: hit.boost,
              ...(hit.pick.kind === "file"
                ? { name: hit.pick.name, source: "file", token: hit.pick.token }
                : {}),
            },
          },
        };
      }
      return detail;
    }),
    applyHitsoundsWithSettings: vi.fn(
      async (_path: string, text: string, _id: string, hit: any) => {
        cfg = text;
        const apply = api.applyHitsounds.getMockImplementation();
        return apply(hit);
      },
    ),
    setComfigPreset: vi.fn(async (preset: string) => {
      comfig = { ...comfig, preset };
      return detail;
    }),
    setComfigModules: vi.fn(async (modules: any) => {
      comfig = { ...comfig, modules };
      return detail;
    }),
    setComfigAddons: vi.fn(async (addons: any) => {
      comfig = { ...comfig, addons };
      return detail;
    }),
  };
  props = {
    api,
    tab: "crosshair",
    running: false,
    externalBusy: false,
    refreshKey: 1,
    bindSyncRequest: null,
    bindSyncChanges: {},
    onBindSyncHandled: vi.fn(),
    onBusyChange: vi.fn(),
    onPendingChange: vi.fn(),
    onError: vi.fn(),
  };
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function render(changes: any = {}) {
  Object.assign(props, changes);
  await act(async () =>
    root.render(
      <ToastProvider>
        <AppStatusProvider
          value={{ running: false, busy: false, error: null, setError: props.onError }}
        >
          <SettingsHost {...props} />
        </AppStatusProvider>
      </ToastProvider>,
    ),
  );
  // Home is loaded when it is first shown.
  await act(async () => void (await import("./scene/ScenePane")));
}
function element<T extends HTMLElement = HTMLElement>(selector: string): T {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`Missing ${selector}`);
  return found;
}
const resolve = <T extends HTMLElement>(target: string | T) =>
  typeof target === "string" ? element<T>(target) : target;
async function click(target: string | HTMLElement) {
  await act(async () => resolve(target).click());
}
async function input(target: string | HTMLInputElement, value: string) {
  await act(async () => {
    const field = resolve(target);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function elapsed() {
  await act(async () => vi.advanceTimersByTimeAsync(701));
}
async function importImage() {
  await act(async () => {
    const field = element<HTMLInputElement>('.panel input[type="file"]');
    Object.defineProperty(field, "files", {
      configurable: true,
      value: [new File(["png"], "fixture.png", { type: "image/png" })],
    });
    field.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function press(name: string) {
  // The last one: TF2's own dot goes by the same name as the shape.
  const button = [...box.querySelectorAll("button")]
    .filter((entry) => entry.getAttribute("aria-label") === name || entry.textContent === name)
    .at(-1);
  if (!button) throw new Error(`Missing button ${name}`);
  await act(async () => button.click());
}
const image = (call: number) => api.applyCrosshairs.mock.calls[call][4]["png-fixture"]?.bytes;

describe("crosshair writes through the real host outcome contract", () => {
  beforeEach(() => {
    props.tab = "home";
  });

  it.each(["before write", "after write"])("keeps new pixels after a failure %s", async (phase) => {
    await render();
    await importImage();
    const apply = api.applyCrosshairs.getMockImplementation();
    api.applyCrosshairs.mockImplementationOnce(async (...args: any[]) => {
      if (phase === "after write") await apply(...args);
      throw new Error("injected write failure");
    });
    await elapsed();
    expect(element('[data-testid="toast"]').textContent).toContain("injected write failure");
    expect(props.onPendingChange).toHaveBeenLastCalledWith(true);
    await press("Try again");
    await elapsed();
    expect(api.applyCrosshairs).toHaveBeenCalledTimes(2);
    expect(image(0)).toEqual([1, 2, 3, 255]);
    expect(image(1)).toEqual([1, 2, 3, 255]);
    expect(props.onPendingChange).toHaveBeenLastCalledWith(false);
  });

  it("keeps new pixels when the host refuses before the native command", async () => {
    await render();
    await importImage();
    api.getActiveProfileDetail.mockResolvedValueOnce({ ...detail, id: "elsewhere" });
    await elapsed();
    expect(api.applyCrosshairs).not.toHaveBeenCalled();
    await press("Try again");
    await elapsed();
    expect(image(0)).toEqual([1, 2, 3, 255]);
  });

  it("saves what is added while an older save is on its way", async () => {
    const pending = deferred<any>();
    const apply = api.applyCrosshairs.getMockImplementation();
    api.applyCrosshairs.mockImplementationOnce(async (...args: any[]) => {
      await pending.promise;
      return apply(...args);
    });
    await render();
    await press("Dot");
    await elapsed();
    await importImage();
    await elapsed();
    expect(api.applyCrosshairs).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(null));
    await elapsed();
    expect(image(0)).toBeUndefined();
    expect(image(1)).toEqual([1, 2, 3, 255]);
  });

  it("does not send one profile's unsaved pixels from another profile", async () => {
    await render();
    await importImage();
    detail = { ...detail, id: "B" };
    await render({ refreshKey: 2 });
    expect(document.querySelector('[aria-label="Fixture"]')).toBeNull();
    await press("Dot");
    await elapsed();
    // Only the shape's own pixels travel; nothing from profile A.
    expect(Object.keys(api.applyCrosshairs.mock.calls[0][4])).toEqual(["shape-dot"]);
    expect(api.applyCrosshairs.mock.calls[0][2]).toBeUndefined();
  });
});

describe("sound acknowledgements through the real host", () => {
  /** Rows of the hit sound, by their label. */
  const slide = (label: string) => {
    const row = [
      ...document.querySelectorAll<HTMLLabelElement>('[data-testid="sounds-hit"] .panel-slide'),
    ].find((entry) => entry.querySelector("span")?.textContent === label);
    const field = row?.querySelector("input");
    if (!field) throw new Error(`Missing ${label}`);
    return field;
  };
  const choice = (label: string) => {
    const found = [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[data-testid="sounds-hit"] .panel-pick button',
      ),
    ].find((entry) => entry.textContent === label);
    if (!found) throw new Error(`Missing ${label}`);
    return found;
  };
  it.each(["volume", "pitch", "boost", "source"])(
    "saves a newer %s edit after an older boost lands",
    async (field) => {
      const pending = deferred<any>();
      const apply = api.applyHitsoundsWithSettings.getMockImplementation();
      api.applyHitsoundsWithSettings.mockImplementationOnce(async (...args: any[]) => {
        await pending.promise;
        return apply(...args);
      });
      if (field === "source") vi.stubGlobal("__TAURI_INTERNALS__", {});
      await render({ tab: "sounds" });
      await click(choice("+6 dB"));
      await elapsed();
      expect(api.applyHitsoundsWithSettings).toHaveBeenCalledTimes(1);
      if (field === "volume") await input(slide("Volume"), "40");
      if (field === "pitch") await click(choice("Lower"));
      if (field === "boost") await click(choice("+12 dB"));
      if (field === "source") {
        await act(async () =>
          [...document.querySelectorAll<HTMLElement>(".panel-tabs button")]
            .find((tab) => tab.textContent === "Sound library")
            ?.click(),
        );
        await click('[data-testid="sounds-choose-file"]');
        await click(`[data-testid="sounds-assign-hit-own:${"b".repeat(32)}"]`);
      }
      await act(async () => pending.resolve(null));
      if (field === "volume") expect(slide("Volume").value).toBe("40");
      if (field === "pitch") expect(choice("Lower").getAttribute("aria-pressed")).toBe("true");
      if (field === "boost") expect(choice("+12 dB").getAttribute("aria-pressed")).toBe("true");
      if (field === "source")
        expect(element('[data-testid="sounds-hit-name"]').textContent).toBe("Next sound.wav");
      await elapsed();
      expect(api.writeManagedCfg).toHaveBeenCalledTimes(
        field === "volume" || field === "pitch" ? 1 : 0,
      );
      expect(api.applyHitsoundsWithSettings).toHaveBeenCalledTimes(
        field === "volume" || field === "pitch" ? 1 : 2,
      );
      if (field === "volume") expect(cfg).toContain("tf_dingaling_volume 0.4\n");
      if (field === "pitch") expect(cfg).toContain("tf_dingaling_pitchmindmg 130\n");
      if (field === "boost") expect(api.applyHitsoundsWithSettings.mock.calls[1][3].boost).toBe(12);
      if (field === "source")
        expect(api.applyHitsoundsWithSettings.mock.calls[1][3].pick).toEqual({
          kind: "file",
          token: "b".repeat(32),
          name: "Next sound.wav",
        });
      expect(props.onPendingChange).toHaveBeenLastCalledWith(false);
    },
  );

  it("keeps a failed boost retryable and discards its draft on a profile switch", async () => {
    api.applyHitsoundsWithSettings.mockRejectedValueOnce(new Error("pack refused"));
    await render({ tab: "sounds" });
    await click(choice("+6 dB"));
    await elapsed();
    expect(props.onPendingChange).toHaveBeenLastCalledWith(true);
    await render({ running: true });
    await render({ running: false });
    await elapsed();
    expect(api.applyHitsoundsWithSettings).toHaveBeenCalledTimes(2);
    await render({ running: true });
    await input(slide("Volume"), "40");
    detail = { ...detail, id: "B", hitsound: null };
    cfg = "tf_dingaling_volume 0.9\n";
    await render({ refreshKey: 2 });
    expect(slide("Volume").value).toBe("90");
    await render({ running: false });
    await elapsed();
    expect(api.writeManagedCfg).not.toHaveBeenCalled();
  });
});
