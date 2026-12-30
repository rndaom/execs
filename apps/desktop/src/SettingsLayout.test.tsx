// @vitest-environment jsdom
import { act, useEffect, useLayoutEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingsTab } from "./lib/settings-ui";
import { SettingsLayout } from "./SettingsLayout";
import type { View } from "./scene/stage";

let box: HTMLDivElement;
let root: Root;
let scrollTop: number;
let maximum: number;
let resize: () => void;
let heights: Record<string, number>;
const disconnect = vi.fn();
const mounted = vi.fn();
const unmounted = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        resize = () => callback([], this as unknown as ResizeObserver);
      }
      observe = vi.fn();
      disconnect = disconnect;
    },
  );
  heights = { launch: 0 };
  scrollTop = 0;
  maximum = 2000;
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

function Content({ tab }: { tab: string }) {
  useEffect(() => {
    mounted();
    return () => unmounted();
  }, []);
  useLayoutEffect(() => {
    // Model the browser clamping an outer scroll region when React hides a
    // tall pane and reveals a short one, before the parent's layout lifecycle.
    maximum = heights[tab] ?? 2000;
    scrollTop = Math.min(scrollTop, maximum);
  }, [tab]);
  return <input aria-label="Retained draft" defaultValue="original" />;
}

function viewport() {
  const element = box.querySelector<HTMLElement>('[data-testid="settings-scroll"]');
  if (!element) throw new Error("Missing scroll region");
  return element;
}

async function render(tab: SettingsTab, identity = "install:profile-a", page: "app" | null = null) {
  await act(async () => {
    root.render(
      <SettingsLayout
        tab={tab}
        page={page}
        scrollIdentity={identity}
        onTab={() => undefined}
        onView={() => undefined}
        onBack={() => undefined}
        onAppSettings={() => undefined}
        utility={<button type="button">App settings</button>}
      >
        <Content tab={page ?? tab} />
      </SettingsLayout>,
    );
  });
  if (!Object.hasOwn(viewport(), "scrollTop")) {
    Object.defineProperty(viewport(), "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.max(0, Math.min(value, maximum));
      },
    });
  }
}

async function scroll(position: number) {
  await act(async () => {
    viewport().scrollTop = position;
    viewport().dispatchEvent(new Event("scroll", { bubbles: true }));
  });
}

describe("pane scroll retention", () => {
  it("restores separate pane positions after a shorter pane clamps the scroll region", async () => {
    await render("binds");
    await scroll(840);
    await render("mods");
    expect(viewport().scrollTop).toBe(0);
    await scroll(320);
    await render("launch");
    expect(viewport().scrollTop).toBe(0);
    await render("binds");
    expect(viewport().scrollTop).toBe(840);
    await render("mods");
    expect(viewport().scrollTop).toBe(320);
  });

  it("resets customization positions for a different profile or confirmed install", async () => {
    await render("binds");
    await scroll(840);
    await render("mods");
    await scroll(320);
    await render("mods", "install:profile-b");
    expect(viewport().scrollTop).toBe(0);
    await render("binds", "install:profile-b");
    expect(viewport().scrollTop).toBe(0);
    await scroll(270);
    await render("binds", "other-install:profile-b");
    expect(viewport().scrollTop).toBe(0);
  });

  it("keeps account-owned Inventory and global App settings positions across profile changes", async () => {
    await render("inventory");
    await scroll(460);
    await render("binds");
    await render("binds", "install:profile-a", "app");
    await scroll(190);
    await render("binds", "install:profile-b", "app");
    expect(viewport().scrollTop).toBe(190);
    expect(box.querySelectorAll('[aria-current="page"]')).toHaveLength(0);
    await render("inventory", "install:profile-b");
    expect(viewport().scrollTop).toBe(460);
    expect(
      box.querySelector('[data-testid="settings-tab-inventory"]')?.getAttribute("aria-current"),
    ).toBe("page");
  });

  it("finishes restoration when delayed content grows without remounting drafts", async () => {
    await render("mods");
    const draft = box.querySelector<HTMLInputElement>("input");
    if (!draft) throw new Error("Missing draft");
    draft.value = "unsaved";
    await scroll(920);
    await render("launch");
    heights.mods = 80;
    await render("mods");
    expect(viewport().scrollTop).toBe(80);
    maximum = 1500;
    resize();
    expect(viewport().scrollTop).toBe(920);
    expect(box.querySelector("input")).toBe(draft);
    expect(draft.value).toBe("unsaved");
    expect(mounted).toHaveBeenCalledOnce();
    expect(unmounted).not.toHaveBeenCalled();
  });

  it("lets deliberate user input cancel a delayed scroll restoration", async () => {
    await render("mods");
    await scroll(920);
    await render("launch");
    heights.mods = 80;
    await render("mods");
    viewport().dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await scroll(40);
    maximum = 1500;
    resize();
    expect(viewport().scrollTop).toBe(40);
    await render("launch");
    await render("mods");
    expect(viewport().scrollTop).toBe(40);
  });

  it("marks panes with waiting changes with the execs dot", async () => {
    await act(async () => {
      root.render(
        <SettingsLayout
          tab="home"
          changed={new Set(["binds", "files"])}
          onTab={() => undefined}
          onView={() => undefined}
          onBack={() => undefined}
          onAppSettings={() => undefined}
        >
          <Content tab="home" />
        </SettingsLayout>,
      );
    });
    expect(box.querySelector('[data-testid="settings-tab-binds-changed"]')).not.toBeNull();
    expect(box.querySelector('[data-testid="settings-tab-files-changed"]')).not.toBeNull();
    expect(box.querySelector('[data-testid="settings-tab-comfig-changed"]')).toBeNull();
    expect(box.querySelector('[data-testid="settings-tab-binds"]')?.textContent).toContain(
      "has unsaved changes",
    );
  });

  it("releases its layout observer on unmount", async () => {
    await render("binds");
    await act(async () => root.render(null));
    expect(disconnect).toHaveBeenCalledOnce();
  });
});

describe("the frame around Home and the pages", () => {
  const onBack = vi.fn();
  const onAppSettings = vi.fn();
  function Frame({ from, page }: { from: SettingsTab; page: "app" | null }) {
    const [tab, setTab] = useState(from);
    const [view, setView] = useState<View>({ at: "team" });
    return (
      <SettingsLayout
        tab={tab}
        page={page}
        view={view}
        onTab={(next) => {
          setTab(next);
          if (["hud", "crosshair", "viewmodels", "comfig"].includes(next)) setView({ at: "eye" });
        }}
        onView={(next) => {
          setTab("home");
          setView(next);
        }}
        onBack={onBack}
        onAppSettings={onAppSettings}
      >
        <p>{tab}</p>
      </SettingsLayout>
    );
  }
  const show = (from: SettingsTab, page: "app" | null = null) =>
    act(async () => root.render(<Frame key={from} from={from} page={page} />));
  const list = () => box.querySelector<HTMLElement>(".frame-list");
  const opener = () => box.querySelector<HTMLButtonElement>('[data-testid="all-settings"]');
  const back = () => box.querySelector<HTMLButtonElement>('[data-testid="page-back"]');
  const click = (element: HTMLElement | null | undefined) => act(async () => element?.click());
  const word = (label: string) =>
    [...box.querySelectorAll<HTMLButtonElement>(".frame-row button")].find(
      (entry) => entry.textContent === label,
    );
  const words = () =>
    [...box.querySelectorAll(".frame-row button")].map((entry) => entry.textContent);
  const pressed = () =>
    [...box.querySelectorAll('.frame-row [aria-pressed="true"]')].map((entry) => entry.textContent);
  const press = (key: string) =>
    act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    });
  const pressEscape = () => press("Escape");
  const field = () => box.querySelector<HTMLInputElement>('.frame-list input[type="search"]');
  const find = (term: string) =>
    act(async () => {
      const input = field();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, term);
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const found = () =>
    [...box.querySelectorAll('[data-testid="settings-match"]')].map((entry) => entry.textContent);

  it("offers the same row on Home and on every page", async () => {
    await show("home");
    expect(words()).toEqual(["Team", "Your view", "All settings"]);
    expect(pressed()).toEqual(["Team"]);
    expect(back()).toBeNull();
    await click(word("Your view"));
    const everywhere = [
      "Team",
      "Your view",
      "HUD",
      "Crosshair",
      "Weapon",
      "Graphics",
      "All settings",
    ];
    expect(words()).toEqual(everywhere);
    await show("binds");
    expect(words()).toEqual(everywhere);
    expect(pressed()).toEqual(["All settings"]);
    await click(word("Crosshair"));
    expect(pressed()).toEqual(["Your view", "Crosshair"]);
  });

  it("opens a panel from its word and closes it with the same word", async () => {
    await show("home");
    await click(word("Your view"));
    await click(word("Weapon"));
    expect(box.querySelector("p")?.textContent).toBe("viewmodels");
    expect(pressed()).toEqual(["Your view", "Weapon"]);
    await click(word("Weapon"));
    expect(box.querySelector("p")?.textContent).toBe("home");
  });

  it("goes back Home from a page, to the place the player left", async () => {
    await show("home");
    await click(word("Your view"));
    await click(opener());
    await click(box.querySelector<HTMLElement>('[data-testid="settings-tab-binds"]'));
    expect(back()?.getAttribute("aria-label")).toBe("Back to Home");
    expect(document.activeElement).toBe(back());
    await click(back());
    expect(pressed()).toEqual(["Your view"]);
  });

  it("goes back from App settings to what was open before it", async () => {
    await show("files", "app");
    expect(back()?.getAttribute("aria-label")).toBe("Back to Files");
    await click(back());
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("opens the list over any page and gives the focus back on Escape", async () => {
    await show("binds");
    expect(list()?.hidden).toBe(true);
    opener()?.focus();
    await click(opener());
    expect(list()?.hidden).toBe(false);
    expect(document.activeElement).toBe(field());
    await pressEscape();
    expect(list()?.hidden).toBe(true);
    expect(document.activeElement).toBe(opener());
  });

  it("closes the list when the player clicks elsewhere or chooses", async () => {
    await show("home");
    await click(opener());
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });
    expect(list()?.hidden).toBe(true);
    await click(opener());
    await click(box.querySelector<HTMLElement>('[data-testid="settings-tab-hud"]'));
    expect(list()?.hidden).toBe(true);
    expect(pressed()).toEqual(["Your view", "HUD"]);
    expect(document.activeElement).toBe(word("HUD"));
  });

  it("finds a setting by name and opens where it is", async () => {
    await show("home");
    await click(opener());
    await find("damage");
    expect(found()).toEqual(["Damage numbersGameplay", "Combine damage numbersGameplay"]);
    await press("ArrowDown");
    expect(document.activeElement?.textContent).toBe("Damage numbersGameplay");
    await press("ArrowUp");
    await press("Enter");
    expect(list()?.hidden).toBe(true);
    expect(box.querySelector("p")?.textContent).toBe("gameplay");

    await click(opener());
    expect(field()?.value).toBe("");
    await find("reduce motion");
    await press("Enter");
    expect(onAppSettings).toHaveBeenCalledOnce();
  });

  it("clears the search with Escape before it closes the list", async () => {
    await show("home");
    await click(opener());
    await find("zzz");
    expect(list()?.textContent).toContain('Nothing found for "zzz".');
    await pressEscape();
    expect(field()?.value).toBe("");
    expect(list()?.hidden).toBe(false);
    await pressEscape();
    expect(list()?.hidden).toBe(true);
  });

  it("leaves a page with Escape and goes on at All settings", async () => {
    await show("binds");
    await pressEscape();
    expect(pressed()).toEqual(["Team"]);
    expect(document.activeElement).toBe(opener());
    onBack.mockClear();
    await show("binds", "app");
    await pressEscape();
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("marks All settings for a panel without a word in the row", async () => {
    await show("home");
    await click(word("Your view"));
    await click(opener());
    await click(box.querySelector<HTMLElement>('[data-testid="settings-tab-gameplay"]'));
    expect(back()).toBeNull();
    expect(words()).toHaveLength(7);
    expect(pressed()).toEqual(["Your view", "All settings"]);
    expect(document.activeElement).toBe(opener());
  });
});
