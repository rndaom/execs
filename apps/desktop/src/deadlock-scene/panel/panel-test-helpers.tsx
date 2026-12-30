import { act, type ReactNode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { vi } from "vitest";
import type { Api } from "../../lib/api";
import type { DeadlockProfileDetail } from "../../lib/bridge";
import { gameplayChange } from "../../lib/deadlock-gameplay-ui";
import { perfChange, perfFromParts, perfParts } from "../../lib/deadlock-perf-ui";
import { createPreviewApi } from "../../lib/preview-bridge";
import { TestUndo } from "../../scene/undo-test-helpers";
import { useConfigDraft } from "../useConfigDraft";
import type { DeadlockPanelHost } from "./host";

/** A Deadlock profile in the preview's bridge, with a panel or page drawn over it. */
export class TestHome {
  readonly box = document.createElement("div");
  readonly undo = new TestUndo();
  readonly onAside = vi.fn<DeadlockPanelHost["onAside"]>();
  readonly onNavigate = vi.fn<DeadlockPanelHost["onNavigate"]>();
  detail!: DeadlockProfileDetail;
  blocked: string | null = null;
  #root: Root = createRoot(this.box);
  #refresh = () => {};

  private constructor(readonly api: Api) {
    document.body.append(this.box);
  }

  static async open(
    Shown: (props: { host: DeadlockPanelHost }) => ReactNode,
    change?: (detail: DeadlockProfileDetail) => DeadlockProfileDetail,
  ): Promise<TestHome> {
    const home = new TestHome(createPreviewApi("deadlock-ready"));
    const detail = await home.api.getDeadlockProfileDetail();
    if (!detail) throw new Error("No Deadlock profile in the preview");
    home.detail = change ? change(detail) : detail;
    const Home = () => {
      const [, render] = useState(0);
      home.#refresh = () => render((count) => count + 1);
      return <Shown host={home.useHost()} />;
    };
    await act(async () =>
      home.#root.render(
        <home.undo.Provider>
          <Home />
        </home.undo.Provider>,
      ),
    );
    return home;
  }

  /** The profile is read again after each write, as Home does it. */
  readonly #write = async (action: () => Promise<unknown>): Promise<boolean> => {
    try {
      if ((await action()) === null) return false;
    } catch {
      return false;
    }
    this.detail = (await this.api.getDeadlockProfileDetail()) ?? this.detail;
    this.#refresh();
    return true;
  };

  useHost(): DeadlockPanelHost {
    const { detail, api } = this;
    const common = { profileId: detail.id, locked: false, save: this.#write };
    const gameplay = useConfigDraft({
      ...common,
      tab: "gameplay",
      seed: detail.gameplay,
      name: gameplayChange,
      write: api.setDeadlockGameplayConfig,
    });
    const performance = useConfigDraft({
      ...common,
      tab: "comfig",
      seed: detail.performance,
      split: perfParts,
      join: perfFromParts,
      name: perfChange,
      write: api.setDeadlockPerfConfig,
    });
    return {
      api,
      detail,
      stage: null,
      blocked: this.blocked,
      write: this.#write,
      undo: this.undo.add,
      gameplay,
      performance,
      onAside: this.onAside,
      onNavigate: this.onNavigate,
      onBack: () => {},
    } as unknown as DeadlockPanelHost;
  }

  /** Something else in the app wrote to the profile. */
  async reread(update: Partial<DeadlockProfileDetail>) {
    this.detail = { ...structuredClone(this.detail), ...update };
    await act(async () => this.#refresh());
  }

  async block(reason: string) {
    this.blocked = reason;
    await act(async () => this.#refresh());
  }

  button(name: string): HTMLButtonElement {
    const found = [...this.box.querySelectorAll("button")].find(
      (element) =>
        element.getAttribute("aria-label") === name ||
        (element.querySelector("b, .panel-choice-line") ?? element).textContent === name,
    );
    if (!found) throw new Error(`No button ${name}`);
    return found;
  }
  has(name: string): boolean {
    try {
      return Boolean(this.button(name));
    } catch {
      return false;
    }
  }
  async press(...names: string[]): Promise<void> {
    for (const name of names) await act(async () => this.button(name).click());
  }

  /** The word that a setting shows, or undefined where it isn't there. */
  picked(setting: string): string | undefined {
    return (
      this.box.querySelector(`[data-setting="${setting}"] .panel-choice-value`)?.textContent ??
      undefined
    );
  }
  /** Opens the choices of a setting and takes one; a click takes the other one of two. */
  async pick(setting: string, choice: string): Promise<void> {
    if (this.picked(setting) === choice) throw new Error(`${setting} is ${choice} already`);
    await this.press(setting);
    if (this.picked(setting) === choice) return;
    const options = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    const option = options.find(({ textContent }) => textContent === choice);
    if (!option) throw new Error(`No ${choice} for ${setting}`);
    await act(async () => option.click());
  }

  field(label: string): HTMLInputElement {
    const row = [...this.box.querySelectorAll("label")].find(
      (element) => element.querySelector("span")?.textContent === label,
    );
    const input = row?.querySelector("input");
    if (!input) throw new Error(`No field ${label}`);
    return input;
  }
  type = (label: string, value: string): Promise<void> =>
    act(async () => {
      const input = this.field(label);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

  settle = (ms = 1500): Promise<void> =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  async takeBack() {
    await act(async () => void this.undo.press());
    await this.settle();
  }

  async close() {
    await act(async () => this.#root.unmount());
    this.box.remove();
  }
}
