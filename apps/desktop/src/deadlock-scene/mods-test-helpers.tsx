import { act, type ReactNode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { vi } from "vitest";
import { ToastProvider } from "../components/ui/Toast";
import type { Api } from "../lib/api";
import type {
  DeadlockModView,
  DeadlockProfileDetail,
  DeadlockSceneMod,
  DeadlockSceneState,
  DeadlockSceneTouch,
} from "../lib/bridge";
import { createPreviewApi } from "../lib/preview-bridge";
import { useSceneUndo } from "../scene/useSceneUndo";
import type { DeadlockPanelHost } from "./panel/host";
import { RemoveMod } from "./RemoveMod";
import { useDeadlockMods } from "./useDeadlockMods";

export const HEROES = [
  { id: "hero_haze", name: "Haze", category: 33311 },
  { id: "hero_forge", name: "McGinnis", category: 33317 },
];

export function modView(id: string, more: Partial<DeadlockModView> = {}): DeadlockModView {
  return {
    id,
    name: id,
    source: { kind: "local", fileName: `${id}.vpk` },
    enabled: true,
    blobSha256: id,
    bytes: 1000,
    filesCount: 1,
    originalName: `${id}.vpk`,
    installedAt: 1,
    clientMismatch: false,
    conflictCount: 0,
    ...more,
  };
}

/** What each mod changes. Mods share the files of a kind that both change for the same hero. */
export function sceneOf(
  mods: readonly DeadlockModView[],
  touches: Record<string, DeadlockSceneTouch[]>,
): DeadlockSceneState {
  const of = (id: string) => touches[id] ?? [];
  return {
    available: true,
    heroes: HEROES,
    places: [],
    mods: mods.map(
      ({ id, name, enabled }): DeadlockSceneMod => ({
        id,
        name,
        enabled,
        touches: of(id),
        shares: mods.flatMap((other) =>
          other.id === id
            ? []
            : of(id).flatMap((touch) => {
                const same = of(other.id).find(
                  ({ kind, hero }) => kind === touch.kind && hero === touch.hero,
                );
                return same
                  ? [{ ...touch, id: other.id, files: Math.min(touch.files, same.files) }]
                  : [];
              }),
        ),
      }),
    ),
  };
}

/** The preview's profile with its real mods hook and Undo, and a panel or page over them. */
export class TestMods {
  readonly box = document.createElement("div");
  readonly gone: string[] = [];
  readonly onTry = vi.fn<DeadlockPanelHost["onTry"]>();
  readonly onNavigate = vi.fn();
  detail!: DeadlockProfileDetail;
  host!: DeadlockPanelHost;
  undo!: ReturnType<typeof useSceneUndo>;
  blocked: string | null = null;
  #root: Root = createRoot(this.box);
  #refresh = () => {};
  #aside: ReactNode = null;
  /** The same in every render, as Home's is. */
  readonly #onAside = (next: ReactNode) => {
    this.#aside = next;
    this.#refresh();
  };

  private constructor(
    readonly api: Api,
    readonly touches: Record<string, DeadlockSceneTouch[]>,
  ) {
    document.body.append(this.box);
  }

  static async open(
    Shown: (props: { host: DeadlockPanelHost; test: TestMods }) => ReactNode = () => null,
    touches: Record<string, DeadlockSceneTouch[]> = {},
    prepare?: (api: Api) => Promise<unknown>,
  ): Promise<TestMods> {
    const test = new TestMods(createPreviewApi("deadlock-mods"), touches);
    await prepare?.(test.api);
    vi.spyOn(test.api, "deadlockSceneState").mockImplementation(async () =>
      sceneOf(test.detail.mods, touches),
    );
    await test.#read();
    const Home = () => {
      const [, render] = useState(0);
      test.#refresh = () => render((count) => count + 1);
      const host = test.useHost();
      return (
        <>
          <Shown host={host} test={test} />
          {test.#aside}
          <RemoveMod mods={host.mods} blocked={host.blocked} />
        </>
      );
    };
    await act(async () =>
      test.#root.render(
        <ToastProvider>
          <Home />
        </ToastProvider>,
      ),
    );
    await test.settle();
    return test;
  }

  async #read() {
    const detail = await this.api.getDeadlockProfileDetail();
    if (!detail) throw new Error("No Deadlock profile in the preview");
    this.detail = detail;
    this.#refresh();
  }

  readonly #save = async (action: () => Promise<unknown>): Promise<boolean> => {
    try {
      if ((await action()) === null) return false;
    } catch {
      return false;
    }
    await this.#read();
    return true;
  };

  useHost(): DeadlockPanelHost {
    const { api, detail } = this;
    this.undo = useSceneUndo(detail.id, (label, reason) => this.gone.push(`${label}: ${reason}`));
    const mods = useDeadlockMods({
      api,
      detail,
      undo: this.undo,
      save: this.#save,
      onInstall: async (id, fileIds, section) => {
        for (const fileId of fileIds) {
          let stopped = false;
          await this.#save(async () => {
            const done = await api.installDeadlockGameBananaMod(id, fileId, section, detail.id);
            stopped = done.kind === "cancelled";
            return done;
          });
          if (stopped) return "superseded";
        }
        return true;
      },
      onImport: async () => {
        await this.#save(() => api.importDeadlockModDialog(detail.id));
      },
    });
    this.host = {
      api,
      detail,
      scene: sceneOf(detail.mods, this.touches),
      stage: null,
      hero: "hero_haze",
      portraitOf: () => undefined,
      write: this.#save,
      undo: () => {},
      blocked: this.blocked,
      mods,
      onTry: this.onTry,
      onNavigate: this.onNavigate,
      onHero: () => {},
      onPlay: () => {},
      onBack: () => {},
      onAside: this.#onAside,
    } as unknown as DeadlockPanelHost;
    return this.host;
  }

  /** The names of the mods that are on, in the order they win. */
  get on() {
    return this.detail.mods.filter(({ enabled }) => enabled).map(({ id }) => id);
  }
  get order() {
    return this.detail.mods.map(({ id }) => id);
  }

  settle = (ms = 10) =>
    act(async () => {
      await new Promise((done) => setTimeout(done, ms));
    });
  run = async (action: (host: DeadlockPanelHost) => unknown, ms?: number) => {
    await act(async () => void action(this.host));
    await this.settle(ms);
  };
  async takeBack() {
    await act(async () => void this.undo.undo());
    await this.settle();
  }

  button(name: string, within: ParentNode = document): HTMLButtonElement {
    const found = [...within.querySelectorAll("button")].find(
      (element) =>
        element.getAttribute("aria-label") === name ||
        (element.querySelector("b") ?? element).textContent === name,
    );
    if (!found) throw new Error(`No button ${name}`);
    return found;
  }
  press = async (name: string, within?: ParentNode) => {
    await act(async () => this.button(name, within).click());
    await this.settle();
  };

  async close() {
    await act(async () => this.#root.unmount());
    this.box.remove();
  }
}
