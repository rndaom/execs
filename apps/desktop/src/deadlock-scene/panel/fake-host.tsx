import { act, type ReactNode, useCallback, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { vi } from "vitest";
import { ToastProvider } from "../../components/ui/Toast";
import type { Api } from "../../lib/api";
import type { DeadlockProfileDetail, DeadlockSceneState } from "../../lib/bridge";
import type { ConfigDraft, DeadlockPanelHost } from "./host";

/** The last change of each group of settings, by the name Undo gives it. */
export type Changed = { group: string; name: string | undefined; next: unknown };

/** A panel with drafts that hold what is changed, and nothing behind them. */
export async function mountPanel(
  api: Api,
  detail: DeadlockProfileDetail,
  Shown: (props: { host: DeadlockPanelHost }) => ReactNode,
  more: Partial<DeadlockPanelHost> = {},
  scene: DeadlockSceneState | null = null,
) {
  const changes: Changed[] = [];
  const played: string[] = [];
  const spies = {
    again: vi.fn(async () => true),
    change: vi.fn(async () => true),
    remove: vi.fn(async () => true),
    install: vi.fn(async () => true),
    onNavigate: vi.fn(),
  };
  let host!: DeadlockPanelHost;
  function useDraft<T extends object>(group: string, seed: T): ConfigDraft<T> {
    const [draft, setDraft] = useState(seed);
    const now = useRef(seed);
    const replace = useCallback(
      (next: T, name?: string) => {
        changes.push({ group, name, next });
        now.current = next;
        setDraft(next);
      },
      [group],
    );
    const patch = useCallback(
      (update: Partial<T>, name?: string) => replace({ ...now.current, ...update }, name),
      [replace],
    );
    return { draft, unsaved: false, patch, replace, again: spies.again };
  }
  // What Home gives a panel stays the same function between renders, and so do these.
  const fixed: Partial<DeadlockPanelHost> = {
    portraitOf: () => undefined,
    onHero: () => {},
    onTry: () => {},
    onPlay: (moment) => played.push(moment),
    write: async (action) => {
      await action();
      return true;
    },
    undo: () => {},
    mods: {
      list: detail.mods,
      change: spies.change,
      remove: spies.remove,
      install: spies.install,
      importFile: async () => {},
    } as unknown as DeadlockPanelHost["mods"],
    onNavigate: spies.onNavigate,
    onBack: () => {},
  };
  function Host() {
    const [aside, setAside] = useState<ReactNode>(null);
    const onAside = useCallback((next: ReactNode) => setAside(next), []);
    host = {
      api,
      detail,
      scene,
      stage: null,
      hero: "hero_inferno",
      blocked: null,
      hpBars: useDraft("hpBars", detail.hpBars),
      crosshair: useDraft("crosshair", detail.crosshair),
      gameplay: useDraft("gameplay", detail.gameplay),
      performance: useDraft("performance", detail.performance),
      onAside,
      ...fixed,
      ...more,
    } as DeadlockPanelHost;
    return (
      <>
        <Shown host={host} />
        {aside}
      </>
    );
  }
  const box = document.createElement("div");
  document.body.appendChild(box);
  const root = createRoot(box);
  const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 10))));
  await act(async () =>
    root.render(
      <ToastProvider>
        <Host />
      </ToastProvider>,
    ),
  );
  await settle();
  const button = (name: string, within = "") => {
    const found = [...box.querySelectorAll<HTMLButtonElement>(`${within} button`)].find(
      (entry) =>
        (entry.getAttribute("aria-label") ?? entry.title) === name ||
        entry.textContent?.trim() === name,
    );
    if (!found) throw new Error(`no button "${name}" ${within}`);
    return found;
  };
  return {
    box,
    changes,
    played,
    spies,
    host: () => host,
    button,
    settle,
    click: async (name: string, within?: string) => {
      await act(async () => button(name, within).click());
      await settle();
    },
    /** Opens the choices of a setting and takes one. */
    pick: async (setting: string, choice: string) => {
      const row = `[data-setting="${setting}"]`;
      const line = box.querySelector<HTMLButtonElement>(`${row} .panel-choice-line`);
      if (!line) throw new Error(`no setting "${setting}"`);
      await act(async () => line.click());
      const options = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
      const option = options.find(({ textContent }) => textContent === choice);
      if (!option) throw new Error(`no "${choice}" for "${setting}"`);
      await act(async () => option.click());
      await settle();
    },
    /** Opens the colors of a setting, unless they are open, and takes one. */
    color: async (setting: string, name: string) => {
      const row = `[data-setting="${setting}"]`;
      const line = box.querySelector<HTMLButtonElement>(`${row} .panel-choice-line`);
      if (!line) throw new Error(`no color "${setting}"`);
      if (line.getAttribute("aria-expanded") !== "true") await act(async () => line.click());
      await act(async () => button(name, `[aria-label="${setting} choices"]`).click());
      await settle();
    },
    slide: async (label: string, value: number) => {
      const input = box.querySelector<HTMLInputElement>(`[data-setting="${label}"] input`);
      if (!input) throw new Error(`no slider "${label}"`);
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
          input,
          String(value),
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    },
    close: async () => {
      await act(async () => root.unmount());
      box.remove();
    },
  };
}
