// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ToastProvider } from "./components/ui/Toast";
import { AppStatusProvider } from "./hooks/useAppStatus";
import type { Api } from "./lib/api";
import { SoundsPane } from "./SoundsPane";
import { TestUndo } from "./scene/undo-test-helpers";

type Save = ComponentProps<typeof SoundsPane>["onSave"];
/** Hands over the text and the sound pack of a save when it begins. */
const saving =
  (save: (text: string, pack: unknown) => Promise<boolean>): Save =>
  async (take) => {
    const going = take();
    return going ? save(going.text, going.pack) : true;
  };

it("retries a failed stock read and offers comfig.app but not the retired TF2Hitsounds pack", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "Audio",
    class {
      pause = vi.fn();
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
    },
  );
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const stock = vi
    .fn()
    .mockRejectedValueOnce(new Error("Game archive unavailable"))
    .mockResolvedValue(["hitsound"]);
  const api = {
    comfigHitsoundIndex: async () => [
      { name: "Bell", hash: "b".repeat(128), kind: "hit", order: 0 },
    ],
    listStockHitsounds: stock,
    getHitsoundSources: async () => ({ hits: {}, incomplete: [] }),
  } as unknown as Api;
  try {
    await act(async () =>
      root.render(
        <AppStatusProvider value={{ error: null, setError: vi.fn(), busy: false, running: false }}>
          <SoundsPane
            api={api}
            profileId="A"
            record={null}
            layer="vanilla"
            effective={{}}
            managedText=""
            onSave={async () => {}}
            onRemove={() => {}}
          />
        </AppStatusProvider>,
      ),
    );
    expect(
      box.querySelector(`[data-testid="sounds-row-comfig:${"b".repeat(128)}"]`),
    ).not.toBeNull();
    expect(box.querySelector('[data-testid^="sounds-row-community:"]')).toBeNull();
    expect(box.textContent).not.toContain("TF2Hitsounds");
    expect(box.textContent).toContain("Game archive unavailable");
    // Nothing to boost or to trim, so neither card has more to it.
    expect(box.querySelector('[aria-label="Hit sound options"]')).toBeNull();
    const retry = () =>
      [...box.querySelectorAll("button")].find((button) =>
        button.textContent?.includes("Try again"),
      );
    await act(async () => retry()?.click());
    expect(box.querySelector('[data-testid="sounds-stock-error"]')).toBeNull();
    expect(stock).toHaveBeenCalledTimes(2);
    expect(box.querySelector('[data-testid="sounds-row-stock:0"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    box.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps a retired TF2Hitsounds sound playable without offering its catalog", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "Audio",
    class {
      pause = vi.fn();
      play = vi.fn(async () => {});
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
    },
  );
  vi.stubGlobal(
    "AudioContext",
    class {
      state = "running";
    },
  );
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const hitsoundBytes = vi.fn(() => new Promise<ArrayBuffer>(() => {}));
  const api = {
    comfigHitsoundIndex: async () => [],
    listStockHitsounds: async () => ["hitsound"],
    pickHitsoundFile: async () => ({
      token: "a".repeat(32),
      name: "Own Pop.wav",
      converted: false,
      info: {
        formatTag: 1,
        channels: 1,
        sampleRate: 44100,
        bitsPerSample: 16,
        dataBytes: 2,
        durationMs: 1,
      },
    }),
    hitsoundBytes,
    getHitsoundSources: async () => ({ hits: {}, incomplete: [] }),
  } as unknown as Api;
  try {
    await act(async () =>
      root.render(
        <ToastProvider>
          <AppStatusProvider
            value={{ error: null, setError: vi.fn(), busy: false, running: false }}
          >
            <SoundsPane
              api={api}
              profileId="A"
              record={{ hit: { name: "Bubble Pop", source: "community" } }}
              layer="vanilla"
              effective={{}}
              managedText=""
              onSave={async () => {}}
              onRemove={() => {}}
            />
          </AppStatusProvider>
        </ToastProvider>,
      ),
    );
    expect(box.querySelector('[data-testid^="sounds-row-community:"]')).toBeNull();
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="sounds-import"]')?.click(),
    );
    const own = box.querySelector(
      '[data-testid="sounds-row-own:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]',
    );
    if (!own) throw new Error("Own WAV row did not load");
    const buttons = [...own.querySelectorAll("button")];
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Preview Own Pop.wav (Your file)",
      "Use Own Pop.wav (Your file) for hits",
      "Favorite Own Pop.wav (Your file)",
    ]);
    expect(buttons[2].disabled).toBe(false);
    for (const button of buttons) {
      expect(button.tabIndex).toBe(0);
      button.focus();
      expect(document.activeElement).toBe(button);
    }
    await act(async () => buttons[0].click());
    expect(buttons[0].getAttribute("aria-label")).toBe("Stop Own Pop.wav (Your file)");
    for (const [slot, title] of [
      ["hit", "Hit sound"],
      ["kill", "Kill sound"],
    ]) {
      const section = box.querySelector(`[data-testid="sounds-${slot}"]`);
      expect(section?.getAttribute("aria-label")).toBe(title);
      expect(section?.querySelector(`[aria-label="${title} volume"]`)).not.toBeNull();
    }
    expect(box.querySelector('[data-testid="sounds-hit-play"]')?.getAttribute("aria-label")).toBe(
      "Play Bubble Pop (hit sound, Community pack · saved by execs)",
    );
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="sounds-hit-play"]')?.click(),
    );
    expect(hitsoundBytes).toHaveBeenLastCalledWith({ kind: "installed", slot: "hit" });
    expect(box.querySelector('[aria-label="Hit sound options"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    box.remove();
    vi.unstubAllGlobals();
  }
});

it("discloses competing mounted sound paths without claiming a playback winner", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "Audio",
    class {
      pause = vi.fn();
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
    },
  );
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const api = {
    comfigHitsoundIndex: async () => [],
    listStockHitsounds: async () => ["hitsound"],
    getHitsoundSources: async () => ({
      hits: {
        "sound/ui/hitsound.wav": [
          { pack: "other-hits.vpk", member: "sound/ui/hitsound.wav", kind: "vpk" },
        ],
        "sound/ui/killsound.wav": [
          { pack: "creator", member: "sound/ui/killsound.wav", kind: "loose" },
        ],
      },
      incomplete: ["Could not inspect unreadable.vpk"],
    }),
  } as unknown as Api;
  try {
    await act(async () =>
      root.render(
        <AppStatusProvider value={{ error: null, setError: vi.fn(), busy: false, running: false }}>
          <SoundsPane
            api={api}
            profileId="A"
            record={{ sourceChanged: true, hit: { name: "my hit", source: "file" } }}
            layer="vanilla"
            effective={{}}
            managedText=""
            onSave={async () => {}}
            onRemove={() => {}}
          />
        </AppStatusProvider>,
      ),
    );
    expect(box.querySelector('[data-testid="sounds-conflict-hit"]')?.textContent).toBe(
      "other-hits.vpk has its own hit sound, so TF2 may play that one.",
    );
    expect(box.querySelector('[data-testid="sounds-conflict-kill"]')?.textContent).toBe(
      "creator has its own kill sound, so TF2 may play that one.",
    );
    expect(box.textContent).toContain(
      "Some packs couldn't be checked: Could not inspect unreadable.vpk",
    );
    expect(box.querySelector('[data-testid="sounds-source-changed"]')?.textContent).toContain(
      "A sound file was changed outside execs",
    );
    expect(box.querySelector('[data-testid="sounds-hit-name"]')?.textContent).toBe("my hit");
  } finally {
    await act(async () => root.unmount());
    box.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps the selected sound visible after an autosave failure", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "Audio",
    class {
      pause = vi.fn();
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
    },
  );
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const onSave = vi.fn(async (_text: string, _pack: unknown) => false);
  const api = {
    comfigHitsoundIndex: async () => [],
    listStockHitsounds: async () => ["hitsound"],
    getHitsoundSources: async () => ({ hits: {}, incomplete: [] }),
  } as unknown as Api;
  try {
    await act(async () =>
      root.render(
        <AppStatusProvider value={{ error: null, setError: vi.fn(), busy: false, running: false }}>
          <SoundsPane
            api={api}
            profileId="A"
            record={null}
            layer="vanilla"
            effective={{}}
            managedText=""
            onSave={saving(onSave)}
            onRemove={() => {}}
          />
        </AppStatusProvider>,
      ),
    );
    await act(async () =>
      box
        .querySelector('[data-testid="sounds-assign-hit-stock:1"]')
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 800)));
    expect(onSave).toHaveBeenCalledOnce();
    expect(box.querySelector('[data-testid="sounds-hit-name"]')?.textContent).toBe("Electro");
  } finally {
    await act(async () => root.unmount());
    box.remove();
    vi.unstubAllGlobals();
  }
});

it("shows a dormant saved WAV and restores it without rewriting the sound pack", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "Audio",
    class {
      pause = vi.fn();
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
    },
  );
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const onSave = vi.fn(async (_text: string, _pack: unknown) => true);
  const api = {
    comfigHitsoundIndex: async () => [],
    listStockHitsounds: async () => ["hitsound"],
    getHitsoundSources: async () => ({ hits: {}, incomplete: [] }),
  } as unknown as Api;
  try {
    await act(async () =>
      root.render(
        <AppStatusProvider value={{ error: null, setError: vi.fn(), busy: false, running: false }}>
          <SoundsPane
            api={api}
            profileId="A"
            record={{ hit: { name: "quack", source: "community" } }}
            layer="vanilla"
            effective={{ tf_dingalingaling_effect: "2" }}
            managedText=""
            onSave={saving(onSave)}
            onRemove={() => {}}
          />
        </AppStatusProvider>,
      ),
    );
    const quack = () => box.querySelector<HTMLElement>('[data-testid="sounds-assign-hit-saved"]');
    expect(quack()?.textContent).toBe("Quack");
    expect(quack()?.ariaPressed).toBe("false");
    expect(box.querySelector('[data-testid="sounds-hit-name"]')?.textContent).toBe("Notes");
    expect(onSave).not.toHaveBeenCalled();

    await act(async () => quack()?.click());
    expect(box.querySelector('[data-testid="sounds-hit-name"]')?.textContent).toBe("Quack");
    expect(quack()?.ariaPressed).toBe("true");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 800)));
    expect(onSave).toHaveBeenCalledOnce();
    expect(onSave.mock.calls[0]?.[1]).toBeNull();
    expect(onSave.mock.calls[0]?.[0]).toContain("tf_dingalingaling_effect 0");
  } finally {
    await act(async () => root.unmount());
    box.remove();
    vi.unstubAllGlobals();
  }
});

it("chooses for the card in use and keeps focus on the chosen sound", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "Audio",
    class {
      pause = vi.fn();
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
    },
  );
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const api = {
    comfigHitsoundIndex: async () => [],
    listStockHitsounds: async () => ["hitsound"],
    getHitsoundSources: async () => ({ hits: {}, incomplete: [] }),
  } as unknown as Api;
  const button = (testId: string) => {
    const found = box.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
    if (!found) throw new Error(`Missing ${testId}`);
    return found;
  };
  try {
    await act(async () =>
      root.render(
        <AppStatusProvider value={{ error: null, setError: vi.fn(), busy: false, running: false }}>
          <SoundsPane
            api={api}
            profileId="A"
            record={null}
            layer="vanilla"
            effective={{}}
            managedText=""
            onSave={async () => true}
            onRemove={() => {}}
          />
        </AppStatusProvider>,
      ),
    );
    const word = (name: string) => {
      const found = [...box.querySelectorAll<HTMLButtonElement>("button")].find(
        (entry) => (entry.getAttribute("aria-label") ?? entry.textContent) === name,
      );
      if (!found) throw new Error(`Missing ${name}`);
      return found;
    };
    const heading = () => box.querySelector(".sound-library h2")?.textContent;
    expect(heading()).toBe("Choose a hit sound");
    await act(async () => word("Choose a kill sound").click());
    expect(heading()).toBe("Choose a kill sound");
    expect(box.querySelector('[data-testid="sounds-assign-hit-stock:1"]')).toBeNull();
    const use = button("sounds-assign-kill-stock:1");
    expect(use.getAttribute("aria-label")).toBe("Use Electro (TF2's own) for kills");
    use.focus();
    await act(async () => use.click());
    expect(box.querySelector('[data-testid="sounds-kill-name"]')?.textContent).toBe("Electro");
    expect(use.getAttribute("aria-pressed")).toBe("true");
    // Choosing does not disable the button, so keyboard focus stays in place.
    expect(document.activeElement).toBe(use);
    expect(box.querySelector('[data-testid="sounds-hit-name"]')?.textContent).not.toBe("Electro");

    // Anything on the other card brings the library back to it; both sounds are marked.
    await act(async () => word("Lower on big hits").click());
    expect(heading()).toBe("Choose a hit sound");
    expect(box.querySelector('[data-testid="sounds-row-stock:1"]')?.textContent).toBe(
      "ElectroKill",
    );

    const search = box.querySelector<HTMLInputElement>('input[type="search"]');
    if (!search) throw new Error("Missing search");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        search,
        "zzz",
      );
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(box.textContent).toContain('Nothing found for "zzz".');
  } finally {
    await act(async () => root.unmount());
    box.remove();
    vi.unstubAllGlobals();
  }
});

it("stars comfig.app sounds into Favorites", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.removeItem("execs.sounds.favorites");
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const bell = `comfig:${"b".repeat(128)}`;
  const api = {
    comfigHitsoundIndex: async () => [
      { name: "Bell", hash: "b".repeat(128), kind: "hit", order: 0 },
      { name: "Horn", hash: "c".repeat(128), kind: "kill", order: 1 },
    ],
    listStockHitsounds: async () => ["hitsound"],
    getHitsoundSources: async () => ({ hits: {}, incomplete: [] }),
  } as unknown as Api;
  const click = async (testId: string) =>
    act(async () => box.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.click());
  const show = async (filter: string) =>
    act(async () =>
      [...box.querySelectorAll<HTMLButtonElement>('nav[aria-label="Show"] button')]
        .find((button) => button.textContent === filter)
        ?.click(),
    );
  const rows = () =>
    [...box.querySelectorAll('[data-testid="sounds-library"] > li[data-testid]')].map((row) =>
      row.getAttribute("data-testid"),
    );
  try {
    await act(async () =>
      root.render(
        <AppStatusProvider value={{ error: null, setError: vi.fn(), busy: false, running: false }}>
          <SoundsPane
            api={api}
            profileId="A"
            record={null}
            layer="vanilla"
            effective={{}}
            managedText=""
            onSave={async () => true}
            onRemove={() => {}}
          />
        </AppStatusProvider>,
      ),
    );
    await click(`sounds-favorite-${bell}`);
    expect(JSON.parse(window.localStorage.getItem("execs.sounds.favorites") ?? "[]")).toEqual([
      bell,
    ]);
    await show("Favorites");
    expect(rows()).toEqual([`sounds-row-${bell}`]);
    await show("Yours");
    expect(rows()).toEqual([]);
    expect(box.querySelector('[data-testid="sounds-empty"]')?.textContent).toContain("Import one");
  } finally {
    await act(async () => root.unmount());
    box.remove();
    window.localStorage.removeItem("execs.sounds.favorites");
    vi.unstubAllGlobals();
  }
});

it("remembers the preview level and mute", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.removeItem("execs.sounds.preview");
  const box = document.createElement("div");
  document.body.append(box);
  let root = createRoot(box);
  const api = {
    comfigHitsoundIndex: async () => [],
    listStockHitsounds: async () => ["hitsound"],
    getHitsoundSources: async () => ({ hits: {}, incomplete: [] }),
  } as unknown as Api;
  const render = () =>
    act(async () =>
      root.render(
        <AppStatusProvider value={{ error: null, setError: vi.fn(), busy: false, running: false }}>
          <SoundsPane
            api={api}
            profileId="A"
            record={null}
            layer="vanilla"
            effective={{}}
            managedText=""
            onSave={async () => true}
            onRemove={() => {}}
          />
        </AppStatusProvider>,
      ),
    );
  const levels = () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].map(
      (item) => `${item.textContent}${item.getAttribute("aria-checked") === "true" ? " on" : ""}`,
    );
  const open = () =>
    act(async () =>
      box.querySelector<HTMLButtonElement>('button[aria-label="Preview volume"]')?.click(),
    );
  const pick = (name: string) =>
    act(async () =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')]
        .find((item) => item.textContent === name)
        ?.click(),
    );
  try {
    await render();
    await open();
    expect(levels()).toEqual(["25%", "50% on", "75%", "100%", "Muted"]);
    await pick("25%");
    expect(levels()).toEqual([]);
    await open();
    await pick("Muted");
    expect(JSON.parse(window.localStorage.getItem("execs.sounds.preview") ?? "{}")).toEqual({
      volume: 25,
      muted: true,
    });
    // A level from before is kept, also when it is none of the four.
    window.localStorage.setItem(
      "execs.sounds.preview",
      JSON.stringify({ volume: 40, muted: false }),
    );
    await act(async () => root.unmount());
    root = createRoot(box);
    await render();
    await open();
    expect(levels()).toEqual(["25%", "40% on", "50%", "75%", "100%", "Muted"]);
    await pick("40%");
    await act(async () => root.unmount());
  } finally {
    box.remove();
    window.localStorage.removeItem("execs.sounds.preview");
    vi.unstubAllGlobals();
  }
});

it("lists a GameBanana kill sound once, aimed at its slot, without saving anything", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "Audio",
    class {
      pause = vi.fn();
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
    },
  );
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const api = {
    comfigHitsoundIndex: async () => [],
    listStockHitsounds: async () => ["hitsound"],
    getHitsoundSources: async () => ({ hits: {}, incomplete: [] }),
  } as unknown as Api;
  const info = {
    formatTag: 2,
    channels: 1,
    sampleRate: 22050,
    bitsPerSample: 4,
    dataBytes: 2048,
    durationMs: 200,
  };
  const incoming = {
    key: 1,
    slot: "kill" as const,
    title: "Oof pack",
    sounds: [
      { token: "t1", name: "Oof pack · oof.wav", info, converted: false },
      { token: "t2", name: "Oof pack · loud/oof.wav", info, converted: true },
    ],
    skipped: 1,
    truncated: false,
  };
  const onSave = vi.fn(async () => true);
  const handled = vi.fn();
  const pane = (value: typeof incoming | null) => (
    <AppStatusProvider value={{ error: null, setError: vi.fn(), busy: false, running: false }}>
      <SoundsPane
        api={api}
        profileId="A"
        record={null}
        layer="vanilla"
        effective={{}}
        managedText=""
        onSave={saving(onSave)}
        onRemove={() => {}}
        incoming={value}
        onIncomingHandled={handled}
      />
    </AppStatusProvider>
  );
  try {
    await act(async () => root.render(pane(incoming)));
    expect(handled).toHaveBeenCalledWith(1);
    expect(box.querySelector(".sound-library h2")?.textContent).toBe("Choose a kill sound");
    const note = box.querySelector('[data-testid="sounds-gamebanana-added"]')?.textContent;
    expect(note).toContain("Added 2 sounds from “Oof pack”.");
    expect(note).toContain("1 file couldn't be used.");
    const row = box.querySelector('[data-testid="sounds-row-own:t2"]');
    expect(row?.querySelector(".sound-use")?.getAttribute("title")).toContain("From GameBanana");
    expect(box.querySelector('[data-testid="sounds-assign-kill-own:t1"]')).not.toBeNull();
    // Arriving in the library is not a choice: nothing is saved.
    expect(onSave).not.toHaveBeenCalled();

    // The same handoff does not replace a file added since.
    await act(async () => root.render(pane({ ...incoming })));
    expect(box.querySelectorAll('[data-testid^="sounds-row-own:"]')).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    box.remove();
    vi.unstubAllGlobals();
  }
});

async function renderSounds(api: Partial<Api>, props: Partial<ComponentProps<typeof SoundsPane>>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "Audio",
    class {
      pause = vi.fn();
      play = vi.fn(async () => {});
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
    },
  );
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const full = {
    comfigHitsoundIndex: async () => [
      { name: "Bell", hash: "b".repeat(128), kind: "hit", order: 0 },
      { name: "Chime", hash: "c".repeat(128), kind: "hit", order: 1 },
    ],
    listStockHitsounds: async () => ["hitsound"],
    getHitsoundSources: async () => ({ hits: {}, incomplete: [] }),
    ...api,
  } as unknown as Api;
  const undo = new TestUndo();
  const render = (next: Partial<ComponentProps<typeof SoundsPane>>) =>
    act(async () =>
      root.render(
        <AppStatusProvider value={{ error: null, setError: vi.fn(), busy: false, running: false }}>
          <undo.Provider profileId="A">
            <SoundsPane
              api={full}
              profileId="A"
              record={null}
              layer="vanilla"
              effective={{}}
              managedText=""
              onSave={saving(async () => true)}
              onRemove={() => {}}
              {...next}
            />
          </undo.Provider>
        </AppStatusProvider>,
      ),
    );
  await render(props);
  return {
    box,
    render,
    undo,
    find: <T extends Element = HTMLElement>(id: string) =>
      box.querySelector<T>(`[data-testid="${id}"]`),
    close: async () => {
      await act(async () => root.unmount());
      box.remove();
      vi.unstubAllGlobals();
    },
  };
}

it("installs a sound picked over a dormant boosted one without its boost", async () => {
  const onSave = vi.fn(async (_text: string, _pack: unknown) => true);
  const pane = await renderSounds(
    {},
    {
      record: {
        hit: { name: "Loud", source: "comfig", hash: "a".repeat(128), boost: 12, trimStartMs: 40 },
      },
      effective: { tf_dingalingaling_effect: "2" },
      onSave: saving(onSave),
    },
  );
  try {
    const use = `sounds-assign-hit-comfig:${"b".repeat(128)}`;
    await act(async () => pane.find<HTMLButtonElement>(use)?.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 800)));
    expect(onSave).toHaveBeenCalledOnce();
    expect(onSave.mock.calls[0]?.[1]).toMatchObject({
      hit: { change: "install", pick: { kind: "comfig", name: "Bell" }, boost: 0 },
    });
  } finally {
    await pane.close();
  }
});

it("gives a saved comfig.app sound back as it was, also without its list", async () => {
  const hit = {
    name: "Bell",
    source: "comfig" as const,
    hash: "b".repeat(128),
    boost: 6,
    trimStartMs: 40,
  };
  const onSave = vi.fn(async (_text: string, _pack: unknown) => true);
  const props = {
    record: { hit },
    effective: { tf_dingalingaling: "1", tf_dingalingaling_effect: "0" },
    onSave: saving(onSave),
  };
  const listed = await renderSounds({}, props);
  expect(listed.find("sounds-assign-hit-saved")).toBeNull();
  await act(async () => listed.find(`sounds-assign-hit-comfig:${"c".repeat(128)}`)?.click());
  await act(async () => listed.find(`sounds-assign-hit-comfig:${hit.hash}`)?.click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 800)));
  expect(onSave).not.toHaveBeenCalled();
  await listed.close();

  const alone = await renderSounds({ comfigHitsoundIndex: async () => Promise.reject() }, props);
  expect(alone.find("sounds-assign-hit-saved")).not.toBeNull();
  await alone.close();
});

it("treats a picked sound as saved once the profile holds it", async () => {
  const hash = "b".repeat(128);
  const onSave = vi.fn(async (_text: string, _pack: unknown) => true);
  const saved = {
    record: { hit: { name: "Bell", source: "comfig" as const, hash, boost: 0 } },
    effective: { tf_dingalingaling: "1" },
    onSave: saving(onSave),
  };
  const pane = await renderSounds({}, { onSave: saving(onSave) });
  try {
    await act(async () =>
      pane.find<HTMLButtonElement>(`sounds-assign-hit-comfig:${hash}`)?.click(),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 800)));
    expect(onSave).toHaveBeenCalledOnce();
    await pane.render(saved);

    await act(async () =>
      pane.box
        .querySelector<HTMLButtonElement>('[data-testid="sounds-kill"] [role="switch"]')
        ?.click(),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 800)));
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(onSave.mock.calls[1]?.[1]).toBeNull();

    const effective = { ...saved.effective, tf_dingalingaling_lasthit: "1" };
    await pane.render({ ...saved, effective });
    await pane.render({ ...saved, effective, record: null });
    expect(pane.find("sounds-hit-name")?.textContent).not.toBe("Bell");
  } finally {
    await pane.close();
  }
});

it("does not offer a trim on the previous sound's waveform", async () => {
  const inspect = vi.fn((pick: { kind: string; name?: string }) =>
    pick.name === "Chime"
      ? new Promise<never>(() => {})
      : Promise.resolve({
          durationMs: 400,
          peaks: [90, 90, 90],
          suggestedTrimStartMs: 0,
          suggestedTrimEndMs: 400,
        }),
  );
  const pane = await renderSounds({ inspectTf2HitsoundWaveform: inspect }, {});
  const handle = () => pane.find<HTMLButtonElement>("sounds-hit-waveform-end");
  try {
    const use = (hash: string) =>
      act(async () =>
        pane.find<HTMLButtonElement>(`sounds-assign-hit-comfig:${hash.repeat(128)}`)?.click(),
      );
    await use("b");
    expect(handle()?.disabled).toBe(false);
    await use("c");
    expect(inspect).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Chime" }));
    expect(handle()?.disabled).toBe(true);
  } finally {
    await pane.close();
  }
});

it("stops an added sound before a new file replaces it, and frees it on leaving", async () => {
  const create = vi.spyOn(URL, "createObjectURL");
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  create.mockReturnValueOnce("blob:one").mockReturnValueOnce("blob:two");
  revoke.mockImplementation(() => {});
  const info = {
    formatTag: 1,
    channels: 1,
    sampleRate: 44100,
    bitsPerSample: 16,
    dataBytes: 2,
    durationMs: 1,
  };
  const file = (name: string, token: string) => ({ token, name, converted: false, info });
  const pickHitsoundFile = vi
    .fn()
    .mockResolvedValueOnce(file("one.wav", "1"))
    .mockResolvedValueOnce(file("two.wav", "2"));
  const pane = await renderSounds(
    { pickHitsoundFile, hitsoundBytes: async () => new ArrayBuffer(2) },
    {},
  );
  const button = (label: string) =>
    pane.box.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  try {
    await act(async () => pane.find<HTMLButtonElement>("sounds-import")?.click());
    await act(async () => button("Preview one.wav (Your file)")?.click());
    expect(button("Stop one.wav (Your file)")).not.toBeNull();
    await act(async () => pane.find<HTMLButtonElement>("sounds-import")?.click());
    expect(revoke).toHaveBeenCalledWith("blob:one");
    expect(pane.box.querySelector('button[aria-label^="Stop "]')).toBeNull();
    await act(async () => button("Preview two.wav (Your file)")?.click());
  } finally {
    await pane.close();
  }
  expect(revoke).toHaveBeenCalledWith("blob:two");
  create.mockRestore();
  revoke.mockRestore();
});

const settled = () => act(async () => new Promise((resolve) => setTimeout(resolve, 800)));

it("takes a chosen sound back to the comfig.app sound it replaced", async () => {
  const bell = { name: "Bell", source: "comfig" as const, hash: "b".repeat(128), boost: 0 };
  const chime = { ...bell, name: "Chime", hash: "c".repeat(128) };
  const onSave = vi.fn(async (_text: string, _pack: unknown) => true);
  const effective = { tf_dingalingaling: "1" };
  const pane = await renderSounds({}, { record: { hit: bell }, effective, onSave: saving(onSave) });
  try {
    await act(async () =>
      pane.find<HTMLButtonElement>(`sounds-assign-hit-comfig:${chime.hash}`)?.click(),
    );
    await settled();
    await pane.render({ record: { hit: chime }, effective, onSave: saving(onSave) });
    expect(pane.undo.label).toBe("Hit sound");
    await act(async () => void pane.undo.press());
    expect(pane.find("sounds-hit-name")?.textContent).toBe("Bell");
    await settled();
    expect(onSave.mock.calls[1]?.[1]).toMatchObject({
      hit: { change: "install", pick: { kind: "comfig", hash: bell.hash } },
    });
    expect(pane.undo.label).toBeNull();
  } finally {
    await pane.close();
  }
});

it("lists GameBanana's sounds with their authors and knows a saved one again", async () => {
  const quake = {
    id: 21865,
    name: "Quake III Arena hit indicator",
    author: "KillerExe_01",
    downloads: 9,
    file: 7,
    path: "ui/hitsound.wav",
    sound: "hit" as const,
  };
  const oof = { ...quake, id: 8, name: "Oof", author: "Ann", file: 8, sound: "kill" as const };
  const from = "gamebanana:7:ui/hitsound.wav";
  const saved = { name: quake.name, source: "file" as const, token: "1", from, boost: 0 };
  const onSave = vi.fn(async (_text: string, _pack: unknown) => true);
  const effective = { tf_dingalingaling: "1" };
  const pane = await renderSounds(
    { tf2SoundMods: async () => [quake, oof] },
    { effective, onSave: saving(onSave) },
  );
  const card = () => pane.find("sounds-hit")?.querySelector(".sound-by");
  try {
    expect(pane.find(`sounds-row-${from}`)?.querySelector("i")?.textContent).toBe("KillerExe_01");
    const other = pane.find("sounds-row-gamebanana:8:ui/hitsound.wav");
    expect(other?.querySelector("i")?.textContent).toBe("kill sound, Ann");
    expect(card()).toBeNull();
    await act(async () => pane.find(`sounds-assign-hit-${from}`)?.click());
    expect(card()?.textContent).toBe("KillerExe_01");
    await settled();
    expect(onSave.mock.calls[0]?.[1]).toMatchObject({
      hit: { change: "install", pick: { kind: "gamebanana", file: 7, path: "ui/hitsound.wav" } },
      kill: { change: "keep" },
    });

    await pane.render({ record: { hit: saved }, effective, onSave: saving(onSave) });
    expect(pane.find("sounds-assign-hit-saved")).toBeNull();
    expect(pane.find(`sounds-assign-hit-${from}`)?.ariaPressed).toBe("true");
    expect(card()?.textContent).toBe("KillerExe_01");

    await act(async () => pane.find(`sounds-assign-hit-comfig:${"b".repeat(128)}`)?.click());
    await settled();
    const bell = { name: "Bell", source: "comfig" as const, hash: "b".repeat(128), boost: 0 };
    await pane.render({ record: { hit: bell }, effective, onSave: saving(onSave) });
    await act(async () => void pane.undo.press());
    await settled();
    expect(onSave.mock.calls[2]?.[1]).toMatchObject({
      hit: { change: "install", pick: { kind: "gamebanana", file: 7 } },
    });
  } finally {
    await pane.close();
  }
});

it("offers no Undo after a file was replaced that execs can't bring back", async () => {
  const old = { name: "old.wav", source: "file" as const, token: "1", boost: 0 };
  const effective = { tf_dingalingaling: "1" };
  const pane = await renderSounds({}, { record: { hit: old }, effective });
  try {
    await act(async () =>
      pane.find<HTMLButtonElement>(`sounds-assign-hit-comfig:${"b".repeat(128)}`)?.click(),
    );
    await settled();
    expect(pane.undo.label).toBeNull();
  } finally {
    await pane.close();
  }
});

it("lets go of the older sounds with one that can't come back, but not of the volume", async () => {
  const bell = { name: "Bell", source: "comfig" as const, hash: "b".repeat(128), boost: 0 };
  const own = { name: "old.wav", source: "file" as const, boost: 0 };
  const effective = { tf_dingalingaling: "1" };
  const pane = await renderSounds({}, { record: { hit: own }, effective });
  const pick = (hash: string) =>
    act(async () => pane.find<HTMLButtonElement>(`sounds-assign-hit-comfig:${hash}`)?.click());
  try {
    await act(async () =>
      pane.box
        .querySelector<HTMLButtonElement>('[data-testid="sounds-kill"] [role="switch"]')
        ?.click(),
    );
    await settled();
    const kill = pane.undo.label;
    await act(async () =>
      pane.box.querySelector<HTMLElement>('[aria-label="Choose a hit sound"]')?.click(),
    );
    expect(kill).not.toBeNull();
    await pick(bell.hash);
    // Until it is written, the player's own file is still there.
    expect(pane.undo.label).toBe("Hit sound");
    await settled();
    await pane.render({ record: { hit: bell }, effective });
    expect(pane.undo.label).toBe(kill);
    await pick("c".repeat(128));
    expect(pane.undo.label).toBe("Hit sound");
    await act(async () => void pane.undo.press());
    expect(pane.find("sounds-hit-name")?.textContent).toBe("Bell");
    expect(pane.undo.label).toBe(kill);
  } finally {
    await pane.close();
  }
});

it("asks before it deletes the saved files", async () => {
  const onRemove = vi.fn();
  const pane = await renderSounds(
    {},
    { record: { hit: { name: "Pop", source: "file" } }, onRemove },
  );
  try {
    await act(async () =>
      pane.box.querySelector<HTMLButtonElement>('button[aria-label="More"]')?.click(),
    );
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[data-testid="sounds-remove"]')?.click(),
    );
    expect(onRemove).not.toHaveBeenCalled();
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[data-testid="sounds-remove-confirm"]')?.click(),
    );
    expect(onRemove).toHaveBeenCalledOnce();
  } finally {
    await pane.close();
  }
});

it("leaves TF2's own volumes to TF2 unless the profile already sets them", async () => {
  const onSave = vi.fn(async (_text: string, _pack: unknown, _unset: string[]) => true);
  const save: Save = async (take) => {
    const going = take();
    return going ? onSave(going.text, going.pack, going.unset) : true;
  };
  const effective = { volume: "0.015000", snd_musicvolume: "0.300000" };
  const pane = await renderSounds({}, { effective, onSave: save });
  const use = (index: number) =>
    act(async () => pane.find<HTMLButtonElement>(`sounds-assign-hit-stock:${index}`)?.click());
  try {
    await use(1);
    await settled();
    expect(onSave.mock.calls[0]?.[2]).toEqual(["volume", "snd_musicvolume"]);
    await pane.render({ effective, onSave: save, managedText: "snd_musicvolume 0.3\n" });
    await use(2);
    await settled();
    expect(onSave.mock.calls[1]?.[0]).toContain("snd_musicvolume 0.3\n");
    expect(onSave.mock.calls[1]?.[2]).toEqual(["volume"]);
  } finally {
    await pane.close();
  }
});

it("keeps boost, trim and a repeat delay in the menu of their card", async () => {
  const onSave = vi.fn(async (_text: string, _pack: unknown) => true);
  const pane = await renderSounds(
    {
      inspectTf2HitsoundWaveform: async () => ({
        durationMs: 400,
        peaks: [4, 90, 4],
        suggestedTrimStartMs: 60,
        suggestedTrimEndMs: 300,
      }),
    },
    {
      record: { hit: { name: "Bell", source: "comfig", hash: "b".repeat(128), boost: 0 } },
      effective: { tf_dingalingaling: "1", tf_dingalingaling_repeat_delay: "0.15" },
      onSave: saving(onSave),
    },
  );
  const choose = async (name: string) => {
    await act(async () =>
      pane.box.querySelector<HTMLButtonElement>('[aria-label="Hit sound options"]')?.click(),
    );
    const items = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
    await act(async () => items.find((item) => item.textContent?.startsWith(name))?.click());
  };
  try {
    await choose("Boost +6 dB");
    await choose("Trim silence");
    await choose("Play on every hit");
    await settled();
    const [text, pack] = onSave.mock.calls.at(-1) ?? [];
    expect(pack).toMatchObject({ hit: { boost: 6, trimStartMs: 60, trimEndMs: 300 } });
    expect(text).toContain("tf_dingalingaling_repeat_delay 0\n");
    // With no delay left there is nothing to take back.
    await choose("nothing");
    expect(document.querySelector('[role="menu"]')?.textContent).not.toContain("every hit");
  } finally {
    await pane.close();
  }
});
