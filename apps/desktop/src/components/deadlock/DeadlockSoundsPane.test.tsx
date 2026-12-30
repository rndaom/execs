// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useConfigDraft } from "../../deadlock-scene/useConfigDraft";
import type { Api } from "../../lib/api";
import type { DeadlockHitsoundConfig, DeadlockProfileDetail } from "../../lib/bridge";
import { DEADLOCK_HITSOUND_SLOTS, emptyHitsoundConfig } from "../../lib/deadlock-sounds-ui";
import { createPreviewApi } from "../../lib/preview-bridge";
import { DeadlockSoundsPane } from "./DeadlockSoundsPane";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
let root: Root;
let api: Api;
let detail: DeadlockProfileDetail;
const saved = vi.fn<(config: DeadlockHitsoundConfig) => void>();
const openMods = vi.fn();

beforeEach(async () => {
  saved.mockReset();
  openMods.mockReset();
  api = createPreviewApi("deadlock-sounds");
  const read = await api.getDeadlockProfileDetail();
  if (!read) throw new Error("no profile in the preview");
  detail = { ...read, hitsounds: emptyHitsoundConfig() };
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
});

function Shown({ running }: { running: boolean }) {
  const [hitsounds, setHitsounds] = useState(detail.hitsounds);
  const draft = useConfigDraft({
    profileId: detail.id,
    tab: "sounds",
    seed: hitsounds,
    locked: running,
    save: async (action) => Boolean(await action()),
    write: async (config: DeadlockHitsoundConfig) => {
      saved(config);
      setHitsounds(config);
      return { ...detail, hitsounds: config };
    },
    name: () => "sound",
  });
  return (
    <DeadlockSoundsPane
      api={api}
      detail={{ ...detail, hitsounds }}
      draft={draft}
      active
      running={running}
      busy={false}
      onInstallGameBanana={vi.fn()}
      onOpenInstalledMods={openMods}
    />
  );
}

const settle = (ms = 25) =>
  act(async () => {
    await new Promise((done) => setTimeout(done, ms));
  });
async function show(running = false) {
  await act(async () => root.render(<Shown running={running} />));
  await settle();
}
const at = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
async function click(target: HTMLElement | null | undefined) {
  if (!target) throw new Error("nothing to click");
  await act(async () => target.click());
  await settle();
}
const more = () => box.querySelector<HTMLElement>('button[aria-label="More"]');
const tab = (id: string) => click(box.querySelector<HTMLElement>(`[data-tab="${id}"]`));

describe("DeadlockSoundsPane", () => {
  it("shows every sound the game can play another one for", async () => {
    await show();
    for (const { kind } of DEADLOCK_HITSOUND_SLOTS) {
      expect(at(`deadlock-sounds-name-${kind}`)?.textContent).toBe("Default");
      await click(at(`deadlock-sounds-slot-${kind}`));
      expect(at(`sounds-assign-${kind}-default`)?.getAttribute("aria-pressed")).toBe("true");
      expect(at(`deadlock-sounds-edit-${kind}`)).toBeNull();
    }
  });

  it("lists GameBanana sound mods without the switch between sections", async () => {
    await show();
    await tab("mods");
    expect(at("mods-gb-section-mod")).toBeNull();
    expect(box.textContent).toContain("Heavy Melee Impact Overhaul");
    expect(box.textContent).toContain("Seven Storm Cloud Thunder Ultimate");
  });

  it("uses a comfig.app sound and a file, and saves both by itself", async () => {
    await show();
    const row = [...box.querySelectorAll('[data-testid^="sounds-row-"]')].find((entry) =>
      entry.textContent?.includes("Steel Drum"),
    );
    await click(row?.querySelector<HTMLElement>('[data-testid^="sounds-assign-body-"]'));

    expect(at("deadlock-sounds-name-body")?.textContent).toBe("Steel Drum");
    expect(at("deadlock-sounds-waveform-body")).not.toBeNull();

    await click(at("deadlock-sounds-slot-heavyMelee"));
    await click(at("sounds-import"));
    expect(at("deadlock-sounds-name-heavyMelee")?.textContent).toBe("custom-ding.wav");

    await settle(800);
    const expected = emptyHitsoundConfig();
    expected.body = {
      source: {
        kind: "custom",
        sha256: "02".repeat(32),
        name: "Steel Drum",
        from: `comfig:${"02".repeat(64)}`,
      },
      trimStartMs: 0,
      gainDb: 0,
      pitchPct: 100,
    };
    expected.heavyMelee = {
      source: { kind: "custom", sha256: "a".repeat(64), name: "custom-ding.wav" },
      trimStartMs: 0,
      gainDb: 0,
      pitchPct: 100,
    };
    expect(saved).toHaveBeenLastCalledWith(expected);

    await click(at("deadlock-sounds-slot-body"));
    await click(at("sounds-assign-body-default"));
    expect(at("deadlock-sounds-name-body")?.textContent).toBe("Default");
    await click(more());
    await click(at("deadlock-sounds-reset-all"));
    expect(at("deadlock-sounds-name-heavyMelee")?.textContent).toBe("Default");
  });

  it("plays and uses a GameBanana sound, knows it on the next visit and names its author", async () => {
    const mod = { id: 7, name: "Gong", author: "Ann", downloads: 5, file: 70, pack: "a_dir.vpk" };
    api.deadlockSoundMods = async () => [{ ...mod, sounds: ["parry"] }];
    const listen = vi.spyOn(api, "previewDeadlockSoundMod");
    const take = vi.spyOn(api, "importDeadlockSoundMod");
    const open = vi.fn(async () => {});
    api.openExternal = open;
    await show();
    expect(at("sounds-row-gamebanana:70:a_dir.vpk")).toBeNull();
    await click(at("deadlock-sounds-slot-parry"));
    const row = at("sounds-row-gamebanana:70:a_dir.vpk");
    expect(row?.textContent).toBe("GongAnn");
    await click(row?.querySelector<HTMLElement>(".sound-play"));
    expect(listen).toHaveBeenCalledWith(70, "a_dir.vpk", "parry");
    await click(row?.querySelector<HTMLElement>(".sound-use"));
    expect(take).toHaveBeenCalledWith(70, "a_dir.vpk", "parry", "Gong");
    await settle(800);
    const config = saved.mock.lastCall?.[0];
    expect(config?.parry.source).toMatchObject({ name: "Gong", from: "gamebanana:70:a_dir.vpk" });

    await act(async () => root.unmount());
    root = createRoot(box);
    detail = { ...detail, hitsounds: config ?? detail.hitsounds };
    await show();
    await click(at("deadlock-sounds-slot-parry"));
    expect(row && at("sounds-assign-parry-gamebanana:70:a_dir.vpk")?.ariaPressed).toBe("true");
    await click(box.querySelector<HTMLElement>(".sound-by"));
    expect(open).toHaveBeenCalledWith("https://gamebanana.com/sounds/7");
  });

  it("takes a sound file dropped on the sound it is for, and nothing else", async () => {
    await show();
    const drop = async (kind: string, name: string) => {
      const event = new Event("drop", { bubbles: true, cancelable: true });
      const file = { name, size: 4, arrayBuffer: async () => new ArrayBuffer(4) };
      Object.assign(event, { dataTransfer: { files: [file] } });
      await act(async () => at(`deadlock-sounds-slot-${kind}`)?.dispatchEvent(event));
      await settle();
    };
    await drop("parry", "notes.txt");
    expect(at("sounds-pick-error")?.textContent).toBe("Drop a .wav, .mp3, or .ogg audio file.");
    await drop("parry", "ping.wav");
    expect(at("deadlock-sounds-name-parry")?.textContent).toBe("ping.wav");
    expect(at("sounds-pick-error")).toBeNull();
  });

  it("says when its pack is off and leads to it", async () => {
    detail = {
      ...detail,
      mods: [{ ...detail.mods[0], id: "execs-deadlock-hitsounds", enabled: false }],
    };
    await show();
    expect(at("deadlock-sounds-disabled-warning")).not.toBeNull();
    await click(at("deadlock-sounds-disabled-warning")?.querySelector("button"));
    expect(openMods).toHaveBeenCalledOnce();
  });

  it("lets a sound be chosen while Deadlock runs and saves it once the game is closed", async () => {
    await show(true);
    await click(at("sounds-import"));
    await settle(800);
    expect(at("deadlock-sounds-name-body")?.textContent).toBe("custom-ding.wav");
    expect(saved).not.toHaveBeenCalled();
    await show(false);
    await settle(800);
    expect(saved).toHaveBeenCalledOnce();
  });
});
