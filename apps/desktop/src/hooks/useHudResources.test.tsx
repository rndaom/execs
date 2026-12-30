// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../lib/api";
import type { HudSchemaView, HudStatePayload } from "../lib/bridge";
import { emptyHudState, PREVIEW_HUD_CATALOG, previewUnfitHudSchema } from "../lib/hud-ui";
import { HudPanel } from "../scene/panel/HudPanel";
import type { PanelHost } from "../scene/panel/host";
import { useHudOptions } from "../scene/panel/useHudOptions";
import { AppStatusProvider } from "./useAppStatus";
import { useHudResources } from "./useHudResources";

// The real reads, drafts, autosave and panel; only the app's own calls are replaced.

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const schema = (author: string): HudSchemaView => ({
  author,
  sections: [
    {
      name: "Look",
      controls: [
        {
          name: "enabled",
          label: "Hide outline",
          controlType: "checkbox",
          value: "false",
          choices: [],
        },
      ],
    },
  ],
});
const installed = (id = "rayshud", owner = "A", supported = true): HudStatePayload => ({
  ...emptyHudState(),
  profileId: owner,
  installed: { id, source: "local", hash: null, options: {} },
  schemaSupported: supported,
  catalogUnavailable: true,
});

let state: HudStatePayload;
let profileId: string;
let refreshKey: number;
let running: boolean;
let api: ReturnType<typeof makeApi>;
let root: Root;
let box: HTMLDivElement;

function makeApi() {
  return {
    getHudCatalog: vi.fn(async (_refresh: boolean) => ({
      entries: PREVIEW_HUD_CATALOG,
      warning: null as string | null,
    })),
    getHudState: vi.fn(async () => state),
    getHudStats: vi.fn(async (_refresh: boolean) => ({
      stats: { rayshud: { views: 12 } },
      warning: null as string | null,
    })),
    getHudSchema: vi.fn(async (_profile: string, id: string) => schema(id)),
    applyHudOptions: vi.fn(async (options: Record<string, string>) => {
      state = { ...state, installed: state.installed ? { ...state.installed, options } : null };
      return true;
    }),
    getHudBackups: vi.fn(async () => ({ backups: [], unreadable: [] })),
    listHudPreviews: vi.fn(async () => []),
    onHudInstallProgress: vi.fn(async () => () => {}),
    openExternal: vi.fn(async () => {}),
  };
}

const show = async () => {};
function Home() {
  const hud = useHudResources(api as unknown as Api, profileId, true, refreshKey);
  const onApplyOptions = async (take: () => Record<string, string> | null) => {
    const options = take();
    if (!hud.schema || !options) return false;
    await api.applyHudOptions(options);
    await hud.reloadLocal();
    return true;
  };
  const hudOptions = useHudOptions(profileId, hud.state.installed, hud.schema, onApplyOptions);
  const host = {
    api,
    hud: { show },
    hudOptions,
    blocked: null,
    onAside: () => {},
  } as unknown as PanelHost;
  return (
    <HudPanel
      host={host}
      pane={{
        profileId,
        saving: null,
        ...hud,
        onRetryLocal: hud.reloadLocal,
        onRefresh: () => hud.reload(true),
        onUse: async () => false,
        onUseCopy: async () => false,
        onUpdate: () => {},
        onMatch: () => {},
        onApplyOptions,
        onImportArchive: async () => false,
        onImportFolder: async () => false,
      }}
    />
  );
}

async function render() {
  await act(async () =>
    root.render(
      <AppStatusProvider value={{ error: null, setError: () => {}, busy: false, running }}>
        <Home />
      </AppStatusProvider>,
    ),
  );
}
const text = () => box.textContent ?? "";
async function click(name: string) {
  const button = [...box.querySelectorAll("button")].find(
    (entry) => entry.getAttribute("aria-label") === name || entry.textContent?.trim() === name,
  );
  if (!button) throw new Error(`No button ${name}: ${text()}`);
  await act(async () => button.click());
}
async function options() {
  await render();
  await click("Options");
}
const tabs = () => box.querySelector(".panel-tabs") !== null;
const outline = () => box.querySelector(".panel-choice-line");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  profileId = "A";
  state = installed();
  running = false;
  refreshKey = 1;
  api = makeApi();
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("reading the profile's HUD", () => {
  it("shows it and its options without the list of HUDs", async () => {
    api.getHudCatalog.mockRejectedValue(new Error("Catalog offline"));
    await render();
    expect(box.querySelector('[data-testid="hud-rows"]')?.textContent).toContain("rayshud");
    expect(text()).toContain("The list of HUDs didn't load.");
    await click("Options");
    expect(text()).toContain("HUD by rayshud");
    expect(text()).toContain("Updates couldn't be checked.");
    expect(api.getHudStats).toHaveBeenCalled();
  });

  it("does not wait for a slow list before showing the options", async () => {
    const catalog = deferred<Awaited<ReturnType<typeof api.getHudCatalog>>>();
    api.getHudCatalog.mockReturnValue(catalog.promise);
    await render();
    expect(box.querySelectorAll(".panel-card-wait")).not.toHaveLength(0);
    await click("Options");
    expect(text()).toContain("HUD by rayshud");
    await act(async () => catalog.resolve({ entries: PREVIEW_HUD_CATALOG, warning: null }));
  });

  it("replaces the options when another HUD was installed while the list was read", async () => {
    const catalog = deferred<Awaited<ReturnType<typeof api.getHudCatalog>>>();
    api.getHudCatalog.mockReturnValue(catalog.promise);
    await options();
    expect(text()).toContain("HUD by rayshud");
    state = installed("budhud");
    await act(async () => catalog.resolve({ entries: PREVIEW_HUD_CATALOG, warning: null }));
    expect(text()).toContain("HUD by budhud");
    expect(text()).not.toContain("HUD by rayshud");
  });

  it("says when it can't be read and offers no options until it can", async () => {
    await render();
    api.getHudState.mockRejectedValue(new Error("Profile read failed"));
    await click("Refresh");
    expect(text()).toContain("Profile read failed");
    expect(text()).not.toContain("The list of HUDs didn't load.");
    expect(tabs()).toBe(false);
    api.getHudState.mockImplementation(async () => state);
    await click("Try again");
    await click("Options");
    expect(text()).toContain("HUD by rayshud");
  });

  it("keeps the list and numbers it has through failed and partial refreshes", async () => {
    await render();
    api.getHudCatalog.mockRejectedValueOnce(new Error("Catalog timed out"));
    api.getHudStats.mockResolvedValueOnce({
      stats: { rayshud: { views: 12 } },
      warning: "partial",
    });
    await click("Views");
    await click("Refresh");
    const cards = () => box.querySelector('[data-testid="hud-cards"]')?.textContent;
    expect(cards()).toContain("rayshud");
    expect(cards()).toContain("12 views");
    expect(text()).toContain("The list of HUDs didn't load.");
    expect(text()).toContain("Some numbers didn't load.");
    api.getHudCatalog.mockResolvedValueOnce({
      entries: PREVIEW_HUD_CATALOG,
      warning: "1 HUD could not be refreshed.",
    });
    await click("Refresh");
    expect(text()).toContain("1 HUD could not be refreshed.");
    await click("Refresh");
    expect(box.querySelectorAll('[role="alert"]')).toHaveLength(0);
    expect(text()).not.toContain("could not be refreshed");
    expect(text()).not.toContain("didn't load");
  });

  it.each(["success", "failure"])(
    "clears one HUD's options before another's %s",
    async (outcome) => {
      await options();
      state = installed("budhud");
      const next = deferred<HudSchemaView>();
      api.getHudSchema.mockReturnValueOnce(next.promise);
      refreshKey += 1;
      await render();
      expect(text()).toContain("budhud");
      expect(outline()).toBeNull();
      await act(async () =>
        outcome === "success" ? next.resolve(schema("B")) : next.reject(new Error("B offline")),
      );
      expect(text()).toContain(outcome === "success" ? "HUD by B" : "B offline");
      expect(text()).not.toContain("HUD by rayshud");
      expect(api.getHudSchema).toHaveBeenLastCalledWith("A", "budhud");
    },
  );

  it("ignores options that arrive late, and shows none for a HUD without them", async () => {
    const old = deferred<HudSchemaView>();
    api.getHudSchema.mockReturnValueOnce(old.promise);
    await options();
    state = installed("budhud");
    refreshKey += 1;
    await render();
    await act(async () => old.resolve(schema("obsolete")));
    expect(text()).toContain("HUD by budhud");
    expect(text()).not.toContain("obsolete");
    state = installed("custom-hud", "A", false);
    refreshKey += 1;
    await render();
    expect(tabs()).toBe(false);
    expect(outline()).toBeNull();
  });

  it("treats options that aren't there as none, not as an error", async () => {
    state = installed("custom-hud");
    api.getHudSchema.mockResolvedValueOnce(null as unknown as HudSchemaView);
    await render();
    expect(tabs()).toBe(false);
    expect(box.querySelector('[role="alert"]')).toBeNull();
  });

  it("folds options that don't fit and keeps the rest; where none fit there are none", async () => {
    api.getHudSchema.mockResolvedValueOnce(previewUnfitHudSchema(3));
    await options();
    await click("34 options aren’t available for this version");
    const rows = box.querySelectorAll('[data-testid="hud-options-unavailable"] li');
    expect(rows).toHaveLength(34);
    expect(rows[0].textContent).toBe("Health buffcustomizations/colors.res: not in this HUD.");
    api.getHudSchema.mockResolvedValueOnce(previewUnfitHudSchema(0));
    refreshKey += 1;
    await render();
    expect(tabs()).toBe(false);
  });

  it("ignores what arrives late from another profile", async () => {
    const oldState = deferred<HudStatePayload>();
    const slowCatalog = deferred<Awaited<ReturnType<typeof api.getHudCatalog>>>();
    api.getHudState.mockReturnValueOnce(oldState.promise);
    api.getHudCatalog.mockReturnValueOnce(slowCatalog.promise);
    await render();
    profileId = "B";
    state = installed("budhud", "B");
    refreshKey += 1;
    await render();
    await click("Options");
    expect(text()).toContain("HUD by budhud");
    await act(async () => oldState.resolve(installed()));
    await act(async () => slowCatalog.resolve({ entries: PREVIEW_HUD_CATALOG, warning: null }));
    expect(text()).toContain("HUD by budhud");
    expect(text()).not.toContain("HUD by rayshud");
  });

  it("keeps a change while the options can't be read, and saves it once they can", async () => {
    vi.useFakeTimers();
    running = true;
    await options();
    await click("Hide outline");
    expect(outline()?.getAttribute("aria-label")).toMatch(/: On$/);
    api.getHudSchema.mockRejectedValueOnce(new Error("Schema offline"));
    refreshKey += 1;
    await render();
    expect(text()).toContain("Schema offline");
    running = false;
    await render();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(api.applyHudOptions).not.toHaveBeenCalled();
    await click("Try again");
    expect(outline()?.getAttribute("aria-label")).toMatch(/: On$/);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(api.applyHudOptions).toHaveBeenCalledWith({ enabled: "true" });
  });
});
