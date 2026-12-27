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

const openLibrary = (box: HTMLElement) =>
  act(async () =>
    [...box.querySelectorAll<HTMLButtonElement>(".panel-tabs button")]
      .find((tab) => tab.textContent === "Sound library")
      ?.click(),
  );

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
    expect(box.textContent).toContain("Boost · not for TF2's own");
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
  vi.stubGlobal("__TAURI_INTERNALS__", {});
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
    expect(box.querySelector('[data-testid="sounds-retired-source"]')?.textContent).toContain(
      "It still plays",
    );
    expect(box.querySelector('[data-testid^="sounds-row-community:"]')).toBeNull();
    await openLibrary(box);
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="sounds-choose-file"]')?.click(),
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
      expect(section?.textContent).toContain("Volume");
    }
    expect(box.querySelector('[data-testid="sounds-hit-play"]')?.getAttribute("aria-label")).toBe(
      "Play Bubble Pop (hit sound, Community pack · saved by execs)",
    );
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="sounds-hit-play"]')?.click(),
    );
    expect(hitsoundBytes).toHaveBeenLastCalledWith({ kind: "installed", slot: "hit" });
    const boost = [
      ...box.querySelectorAll<HTMLButtonElement>('[data-testid="sounds-hit"] .panel-pick button'),
    ];
    expect(boost.map((button) => button.textContent)).toEqual(["Off", "+6 dB", "+12 dB"]);
    expect(boost.every((button) => button.disabled)).toBe(true);
    expect(box.textContent).toContain("Boost · can't change for this sound");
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
    const panel = box.querySelector('[data-testid="sounds-source-conflicts"]');
    expect(panel?.textContent).toContain("tf/custom/other-hits.vpk → sound/ui/hitsound.wav");
    expect(panel?.textContent).toContain("tf/custom/creator/sound/ui/killsound.wav");
    expect(panel?.textContent).toContain("so TF2 may play theirs");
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
    expect(box.querySelector('[data-testid="sounds-saved-hit"]')?.textContent).toContain(
      "Hit sound “Quack” is saved, but Notes plays.",
    );
    expect(box.querySelector('[data-testid="sounds-hit-name"]')?.textContent).toBe("Notes");
    expect(onSave).not.toHaveBeenCalled();

    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="sounds-use-saved-hit"]')?.click(),
    );
    expect(box.querySelector('[data-testid="sounds-hit-name"]')?.textContent).toBe("Quack");
    expect(box.querySelector('[data-testid="sounds-saved-hit"]')).toBeNull();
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

it("browses for the slot that asked and keeps focus on the chosen sound", async () => {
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
    const searchBox = () => box.querySelector<HTMLInputElement>('input[type="search"]');
    // The pane opens on the two slots; the library waits on its own tab.
    const slots = box.querySelector<HTMLElement>('[data-testid="sounds-view-sounds"]');
    const library = box.querySelector<HTMLElement>('[data-testid="sounds-view-library"]');
    expect(slots?.hidden).toBe(false);
    expect(library?.hidden).toBe(true);
    expect(searchBox()).toBeNull();

    await act(async () => word("Browse sounds for kills").click());
    expect(slots?.hidden).toBe(true);
    expect(library?.hidden).toBe(false);
    expect(word("Sound library").getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(searchBox());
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

    // The other slot's choice is named on its row.
    await act(async () => word("Hit sound").click());
    expect(box.querySelector('[data-testid="sounds-row-stock:1"]')?.textContent).toContain(
      "your kill sound",
    );

    const search = searchBox();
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

it("stars comfig.app sounds into Favorites and filters by source", async () => {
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
    expect(
      box.querySelector(`[data-testid="sounds-row-comfig:${"c".repeat(128)}"]`)?.textContent,
    ).toContain("made as a kill sound");
    await click(`sounds-favorite-${bell}`);
    expect(JSON.parse(window.localStorage.getItem("execs.sounds.favorites") ?? "[]")).toEqual([
      bell,
    ]);
    await show("Favorites 1");
    expect(rows()).toEqual([`sounds-row-${bell}`]);
    await show("comfig.app");
    expect(rows()).toHaveLength(2);
    await show("TF2's own");
    expect(rows().every((id) => id?.startsWith("sounds-row-stock:"))).toBe(true);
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
  const root = createRoot(box);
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
  const preview = () => box.querySelector(".sound-preview");
  const output = () => preview()?.querySelector("output")?.textContent;
  const link = (name: string) =>
    [...(preview()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
      (button) => button.textContent === name,
    );
  try {
    await render();
    expect(output()).toBe("50%");
    expect(link("Stop")?.disabled).toBe(true);
    const slider = preview()?.querySelector<HTMLInputElement>("input");
    if (!slider) throw new Error("Missing preview volume");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(slider, "20");
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(output()).toBe("20%");
    await act(async () => link("Mute")?.click());
    expect(output()).toBe("0%");
    expect(JSON.parse(window.localStorage.getItem("execs.sounds.preview") ?? "{}")).toEqual({
      volume: 20,
      muted: true,
    });
    await act(async () => root.unmount());
    const again = createRoot(box);
    await act(async () =>
      again.render(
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
    expect(output()).toBe("0%");
    await act(async () => again.unmount());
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
    expect(
      box.querySelector('fieldset[aria-label="Choosing for"] [aria-pressed="true"]')?.textContent,
    ).toBe("Kill sound");
    const note = box.querySelector('[data-testid="sounds-gamebanana-added"]')?.textContent;
    expect(note).toContain("Added 2 sounds from “Oof pack”.");
    expect(note).toContain("1 file couldn't be used.");
    const row = box.querySelector('[data-testid="sounds-row-own:t2"]');
    expect(row?.textContent).toContain("From GameBanana");
    expect(row?.textContent).not.toContain("Your file");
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

it("saves game and music volume with the profile and keeps an exact saved level", async () => {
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
  const slide = (name: string) =>
    [...box.querySelectorAll(".panel-slide")].find((entry) => entry.textContent?.startsWith(name));
  const slider = (name: string) => slide(name)?.querySelector("input");
  try {
    await act(async () =>
      root.render(
        <AppStatusProvider value={{ error: null, setError: vi.fn(), busy: false, running: false }}>
          <SoundsPane
            api={api}
            profileId="A"
            record={null}
            layer="vanilla"
            // What TF2's own options saved into config.cfg.
            effective={{ volume: "0.015000", snd_musicvolume: "0.300000" }}
            managedText=""
            onSave={saving(onSave)}
            onRemove={() => {}}
          />
        </AppStatusProvider>,
      ),
    );
    expect(slider("Game volume")?.value).toBe("2");
    expect(slider("Music volume")?.value).toBe("30");
    expect(onSave).not.toHaveBeenCalled();

    const music = slider("Music volume");
    if (!music) throw new Error("music volume slider missing");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(music, "10");
      music.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(slide("Music volume")?.textContent).toContain("10%");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 800)));
    expect(onSave).toHaveBeenCalledOnce();
    const [text, pack] = onSave.mock.calls[0] ?? [];
    expect(pack).toBeNull();
    // The untouched game volume keeps TF2's exact level; music takes the slider.
    expect(text).toContain("volume 0.015\n");
    expect(text).toContain("snd_musicvolume 0.1\n");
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
  const inspect = vi
    .fn()
    .mockResolvedValueOnce({
      durationMs: 400,
      peaks: [90, 90, 90],
      suggestedTrimStartMs: 0,
      suggestedTrimEndMs: 400,
    })
    .mockReturnValue(new Promise(() => {}));
  const pane = await renderSounds({ inspectTf2HitsoundWaveform: inspect }, {});
  const handle = () => pane.find<HTMLButtonElement>("sounds-hit-waveform-handle-end");
  try {
    const use = (hash: string) =>
      act(async () =>
        pane.find<HTMLButtonElement>(`sounds-assign-hit-comfig:${hash.repeat(128)}`)?.click(),
      );
    await use("b");
    expect(handle()?.disabled).toBe(false);
    await use("c");
    expect(inspect).toHaveBeenCalledTimes(2);
    expect(handle()?.disabled).toBe(true);
  } finally {
    await pane.close();
  }
});

it("stops an added sound before a new file replaces it, and frees it on leaving", async () => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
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
    await openLibrary(pane.box);
    await act(async () => pane.find<HTMLButtonElement>("sounds-choose-file")?.click());
    await act(async () => button("Preview one.wav (Your file)")?.click());
    expect(button("Stop one.wav (Your file)")).not.toBeNull();
    await act(async () => pane.find<HTMLButtonElement>("sounds-choose-file")?.click());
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
    await act(async () => pane.find<HTMLButtonElement>("sounds-remove")?.click());
    expect(onRemove).not.toHaveBeenCalled();
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[data-testid="sounds-remove-confirm"]')?.click(),
    );
    expect(onRemove).toHaveBeenCalledOnce();
  } finally {
    await pane.close();
  }
});
