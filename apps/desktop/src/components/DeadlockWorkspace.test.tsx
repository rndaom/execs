// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { act, type ComponentProps, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pass } from "../clock-test-helpers";
import { AUTOSAVE_DELAY_MS } from "../hooks/useAutosave";
import { useFilesExitGuard } from "../hooks/useFilesExitGuard";
import { READ_AGAIN_MS } from "../hooks/useReadOnReturn";
import { ChecksContext, createChecksStore } from "../lib/checks";
import { createFilesDraftStore } from "../lib/files-drafts";
import { createPreviewApi } from "../lib/preview-bridge";
import { createSettingsDraftStore } from "../lib/settings-drafts";
import { DeadlockWorkspace } from "./DeadlockWorkspace";
import { ToastProvider } from "./ui/Toast";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
let root: Root;

const SAMPLE_INSTALL = {
  path: "/home/user/.local/share/Steam/steamapps/common/Deadlock",
  clientVersion: "6895",
};

beforeEach(() => {
  vi.useFakeTimers();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }) as DOMRect;
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
  Reflect.deleteProperty(document, "elementFromPoint");
});

const flushUi = () => pass(40);

/** Coming back to execs, long enough after the last read of the profile. */
async function comeBack() {
  const now = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => now() + READ_AGAIN_MS);
  await act(async () => window.dispatchEvent(new Event("focus")));
}

const click = async (selector: string) => {
  await act(async () => document.querySelector<HTMLElement>(selector)?.click());
  await flushUi();
};

/** The list of the test that runs. */
let checks = createChecksStore();
beforeEach(() => {
  checks = createChecksStore();
});

async function show(
  api: ReturnType<typeof createPreviewApi>,
  props: Partial<ComponentProps<typeof DeadlockWorkspace>> = {},
) {
  await act(async () =>
    root.render(
      <ChecksContext.Provider value={checks}>
        <ToastProvider>
          <DeadlockWorkspace
            api={api}
            install={SAMPLE_INSTALL}
            running={false}
            busy={false}
            error={null}
            onDismissError={() => {}}
            gameSwitcher={<div />}
            appSettingsOpen={false}
            onLaunch={() => {}}
            onChangeInstall={() => {}}
            onOpenAppSettings={() => {}}
            onCloseAppSettings={() => {}}
            {...props}
          />
        </ToastProvider>
      </ChecksContext.Provider>,
    ),
  );
  await flushUi();
}

/** Long enough for a change to be saved by itself. */
const SAVED = AUTOSAVE_DELAY_MS + 150;

const button = (name: string) =>
  [...box.querySelectorAll<HTMLButtonElement>("button")].find(
    (entry) => (entry.getAttribute("aria-label") ?? entry.textContent?.trim()) === name,
  );

async function press(name: string) {
  const found = button(name);
  if (!found) throw new Error(`no button "${name}"`);
  await act(async () => found.click());
  await flushUi();
}

const shownTabs = () =>
  [...box.querySelectorAll<HTMLButtonElement>(".page-bar button, .page-top nav button")].filter(
    (entry) => !entry.closest("[hidden]"),
  );

async function pageTab(name: string) {
  await act(async () =>
    shownTabs()
      .find((tab) => tab.textContent?.startsWith(name))
      ?.click(),
  );
  await flushUi();
}

/** A setting on the page that is open; a bind can have the same name. */
const setting = (name: string) =>
  [
    ...box.querySelectorAll<HTMLButtonElement>(
      `button[data-setting="${name}"], [data-setting="${name}"] button`,
    ),
  ].find((entry) => !entry.closest("[hidden]")) ?? null;

const frame = () => box.querySelector<HTMLElement>(".scene-frame");

/** Leaves a change on Gameplay that Deadlock's folder refused. */
async function failToSave(api: ReturnType<typeof createPreviewApi>) {
  vi.spyOn(api, "setDeadlockGameplayConfig").mockRejectedValue(new Error("The disk is full."));
  await act(async () => setting("Invert look")?.click());
  await pass(SAVED);
}

describe("DeadlockWorkspace", () => {
  it("turns the mods on again from the list and switches profiles via header menu", async () => {
    const api = createPreviewApi("deadlock-gameinfo-mismatch");
    const resetGi = vi.spyOn(api, "resetDeadlockProfileGameinfoToStock");
    const switchProfile = vi.spyOn(api, "switchDeadlockProfile");

    await show(api, { initialTab: "mods", initialModsTask: "installed" });

    await click('[data-testid="to-check"]');
    await click('[data-check="gameinfo:off"] [data-choice="repair"]');
    expect(box.querySelector('[data-testid="check-said"]')?.textContent).toBe("Mods are on");
    expect(box.querySelector('[data-check="gameinfo:off"]')).toBeNull();
    expect(box.querySelector('[data-check="gameinfo:misfit"]')?.textContent).toContain(
      "1 line of yours doesn't fit gameinfo.gi",
    );

    // What is left is put in by hand.
    await click('[data-check="gameinfo:misfit"] [data-choice="open"]');
    expect(box.querySelector('[data-testid="checks"]')).toBeNull();
    expect(box.querySelector(".files-open h2")?.textContent).toBe("gameinfo.gi");
    const files = await api.getDeadlockCfgFiles();
    expect(files.find(({ path }) => path === "gameinfo.gi")?.text).toContain('"r_farz"');

    // Switch to Vanilla profile via header profile menu
    await act(async () => {
      box
        .querySelector<HTMLButtonElement>('[data-testid="deadlock-profile-switch-dl-vanilla"]')
        ?.click();
    });
    await flushUi();
    expect(switchProfile).toHaveBeenCalledWith("dl-vanilla");

    // Return to Main profile and verify stock reset button isn't called unexpectedly
    await act(async () => {
      box
        .querySelector<HTMLButtonElement>('[data-testid="deadlock-profile-switch-dl-main"]')
        ?.click();
    });
    await flushUi();
    expect(resetGi).toHaveBeenCalledTimes(0);
  });

  it("loads Deadlock GameBanana listings under Mods -> Browse and installs multiple files + reopening Files", async () => {
    const api = createPreviewApi("deadlock-browse");
    const installSpy = vi.spyOn(api, "installDeadlockGameBananaMod");

    await show(api, { initialTab: "mods", initialModsTask: "browse" });

    expect(box.querySelector('[data-testid="mods-gb-card-900003"]')).not.toBeNull();
    expect(box.querySelector('[data-testid="mods-gb-installed-900001"]')).not.toBeNull();
    // Already-installed Deadlock cards expose Files… alongside Manage so companion uploads remain reachable.
    expect(
      box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-files-900001"]')?.textContent,
    ).toBe("Files");
    expect(
      box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-manage-900001"]')?.textContent,
    ).toBe("Manage");

    const installBtn = box.querySelector<HTMLButtonElement>(
      '[data-testid="mods-gb-card-900003"] [data-testid="mods-gb-install-900003"]',
    );
    await act(async () => installBtn?.click());
    await flushUi();

    const file = (id: number) =>
      document.querySelector<HTMLButtonElement>(`[data-testid="scene-file-${id}"]`);
    // Select both the primary skin and companion voicelines uploads.
    for (const id of [9_000_031, 9_000_032]) await act(async () => file(id)?.click());
    const confirmBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="scene-get-several"]',
    );
    expect(confirmBtn?.textContent).toBe("Install 2 files");
    await act(async () => confirmBtn?.click());
    await pass(950);
    expect(installSpy).toHaveBeenNthCalledWith(1, 900_003, 9_000_031, "mod", "dl-main");
    expect(installSpy).toHaveBeenNthCalledWith(2, 900_003, 9_000_032, "mod", "dl-main");
    // Neither of the two is left behind as still running.
    const message = () => box.querySelector('[data-testid="toast"]')?.textContent;
    for (let turn = 0; turn < 40 && message(); turn += 1) await pass(100);
    await pass(500);
    expect(message()).toBeUndefined();

    // The files of the card that is installed now are marked as such.
    await click('[data-testid="mods-gb-files-900003"]');
    for (const id of [9_000_031, 9_000_032]) expect(file(id)?.textContent).toContain("Installed");
  });

  it("goes back to the card when a mod's download is stopped", async () => {
    const api = createPreviewApi("deadlock-browse");
    vi.spyOn(api, "installDeadlockGameBananaMod").mockResolvedValue({ kind: "cancelled" });
    await show(api, { initialTab: "mods", initialModsTask: "browse" });
    await click('[data-testid="mods-gb-install-900003"]');
    await flushUi();
    await click('[data-testid="scene-file-9000031"]');
    await click('[data-testid="scene-get-several"]');
    await pass(950);
    expect(box.querySelector('[data-testid="toast"]')).toBeNull();
    expect(box.textContent).not.toContain("could not be installed");
    expect(box.querySelector('[data-testid="mods-gb-install-900003"]')).not.toBeNull();
    expect(
      (await api.getDeadlockProfileDetail())?.mods.some(
        (mod) => mod.source.kind === "gameBanana" && mod.source.id === 900_003,
      ),
    ).toBe(false);
  });

  it.each(["install", "dismiss"])(
    "holds the next download until the first archive's choices close (%s)",
    async (answer) => {
      const api = createPreviewApi("deadlock-browse");
      const install = vi.spyOn(api, "installDeadlockGameBananaMod");
      let ready = () => {};
      install.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => {
          ready = resolve;
        });
        return {
          kind: "chooseVpks",
          stagingId: "first",
          archiveName: "variants.zip",
          displayName: "Clean Minimap Icons",
          entries: ["Blue", "Red"].map((title) => ({
            title,
            archivePath: `${title}.vpk`,
            bytes: 200,
            filesCount: 1,
          })),
        };
      });
      install.mockResolvedValue({ kind: "cancelled" });
      const cancel = vi.spyOn(api, "cancelDeadlockDownload");
      const profile = await api.getDeadlockProfileDetail();
      if (!profile) throw new Error("Missing preview profile");
      const confirm = vi.spyOn(api, "confirmDeadlockStagedMod").mockResolvedValue(profile);
      const dismiss = vi.spyOn(api, "cancelDeadlockStagedMod").mockResolvedValue(undefined);
      await show(api, { initialTab: "mods", initialModsTask: "browse" });
      await click('[data-testid="mods-gb-install-900002"]');
      expect(install).toHaveBeenCalledOnce();
      expect(button("Cancel Clean Minimap Icons")?.disabled).toBe(false);
      await click('[data-testid="mods-gb-install-900005"]');
      await click('[data-testid="mods-gb-install-900006"]');
      const queue = () => box.querySelector('[data-testid="deadlock-downloads"]');
      expect(queue()?.querySelectorAll("li")).toHaveLength(3);
      expect(box.querySelector('[data-testid="mods-gb-working-900005"]')?.textContent).toContain(
        "Queued",
      );
      await click('[data-testid="mods-gb-cancel-900005"]');
      expect(queue()?.textContent).not.toContain("Minimal Hero Portraits");
      await click('[data-testid="mods-gb-install-900007"]');
      expect(cancel).not.toHaveBeenCalled();
      expect(install).toHaveBeenCalledOnce();
      await act(async () => ready());
      await pass(100);
      const modal = document.querySelector('[data-testid="deadlock-vpk-choice"]');
      await click('[data-testid="deadlock-queued"] [aria-label="Cancel Sharp Tactical Cursor"]');
      expect(queue()?.querySelectorAll("li")).toHaveLength(2);
      expect(cancel).not.toHaveBeenCalled();
      const dismissButton = [...(modal?.querySelectorAll("button") ?? [])].find(
        (b) => b.textContent === "Cancel" && !b.hasAttribute("aria-label"),
      );
      expect(dismissButton?.disabled).toBe(false);
      await click('[data-testid="deadlock-vpk-entry-0"]');
      expect(
        modal?.querySelector('[data-testid="deadlock-vpk-entry-0"]')?.getAttribute("aria-pressed"),
      ).toBe("true");
      expect(install).toHaveBeenCalledOnce();
      if (answer === "install") {
        await click('[data-testid="deadlock-vpk-install-selected"]');
        expect(confirm).toHaveBeenCalledWith("first", ["Blue.vpk"], "dl-main");
      } else {
        await act(async () => dismissButton?.click());
        expect(dismiss).toHaveBeenCalledWith("first");
      }
      await pass(200);
      expect(install).toHaveBeenCalledTimes(2);
      expect(install).toHaveBeenLastCalledWith(900_006, 9_000_061, "mod", "dl-main");
      expect(queue()).toBeNull();
    },
  );

  it("prompts for .vpk selection when an imported Deadlock archive contains multiple .vpk files", async () => {
    const api = createPreviewApi("deadlock-mods");
    vi.spyOn(api, "importDeadlockModDialog").mockResolvedValue({
      kind: "chooseVpks",
      stagingId: "stage-123",
      archiveName: "mcginnis_bundle.rar",
      displayName: "Engineer as McGinnis",
      entries: [
        {
          archivePath: "Blue/pak01_dir.vpk",
          title: "Engineer as McGinnis — Blue",
          bytes: 18_150_000,
          filesCount: 221,
          builtForClient: "6895",
        },
        {
          archivePath: "Red/pak01_dir.vpk",
          title: "Engineer as McGinnis — Red",
          bytes: 18_410_000,
          filesCount: 221,
          builtForClient: "6895",
        },
        {
          archivePath: "Voicelines/pak02_dir.vpk",
          title: "Engineer as McGinnis — Voicelines",
          bytes: 8_680_000,
          filesCount: 140,
          builtForClient: "6895",
        },
      ],
    });
    const confirmStagedSpy = vi.spyOn(api, "confirmDeadlockStagedMod");

    await show(api, { initialTab: "mods", initialModsTask: "installed" });

    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-mods-import"]')?.click();
    });
    await flushUi();

    const picker = document.querySelector('[data-testid="deadlock-vpk-choice"]');
    expect(picker?.textContent).toContain("Engineer as McGinnis — Blue");
    expect(picker?.textContent).toContain("Blue/pak01_dir.vpk");
    await act(async () => {
      picker?.querySelector<HTMLInputElement>('[data-testid="deadlock-vpk-entry-0"]')?.click();
      picker?.querySelector<HTMLInputElement>('[data-testid="deadlock-vpk-entry-2"]')?.click();
    });
    await flushUi();
    await act(async () => {
      picker
        ?.querySelector<HTMLButtonElement>('[data-testid="deadlock-vpk-install-selected"]')
        ?.click();
    });
    await flushUi();
    expect(confirmStagedSpy).toHaveBeenCalledWith(
      "stage-123",
      ["Blue/pak01_dir.vpk", "Voicelines/pak02_dir.vpk"],
      "dl-main",
    );
  });

  it("lints Deadlock cfg files cleanly, toggles Problems, and blocks citadel_* file creation", async () => {
    const api = createPreviewApi("deadlock-files");
    const saveCfg = vi.spyOn(api, "saveDeadlockCfgFile");

    await show(api, { initialTab: "files" });

    expect(box.querySelector('[data-testid="deadlock-file-autoexec.cfg"]')).not.toBeNull();
    expect(
      box.querySelector('[data-testid="deadlock-file-user_convars_0_slot0.vcfg"]'),
    ).not.toBeNull();
    expect(box.querySelector('[data-testid="deadlock-file-citadel_audio.cfg"]')).not.toBeNull();
    expect(box.querySelector('[data-testid="deadlock-files-findings"]')).toBeNull();

    await act(async () => {
      box
        .querySelector<HTMLButtonElement>('[data-testid="deadlock-files-problems-toggle"]')
        ?.click();
    });
    expect(box.querySelector('[data-testid="deadlock-files-findings"]')?.textContent).toContain(
      "No issues here.",
    );

    // Selecting a live read-only Deadlock config hides Save/Delete and shows Read-only
    await act(async () => {
      box
        .querySelector<HTMLButtonElement>('[data-testid="deadlock-file-user_convars_0_slot0.vcfg"]')
        ?.click();
    });
    expect(box.querySelector('[data-testid="deadlock-file-save"]')).toBeNull();
    expect(box.querySelector('[data-testid="deadlock-file-delete"]')).toBeNull();
    expect(box.querySelector('[data-testid="deadlock-settings-files"]')?.textContent).toContain(
      "Read-only",
    );

    // Switching back to editable autoexec.cfg restores editor controls
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-file-autoexec.cfg"]')?.click();
    });
    expect(box.querySelector('[data-testid="deadlock-file-save"]')).not.toBeNull();

    // Creating a protected citadel_* file is rejected inline in the left rail
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-files-new"]')?.click();
    });
    const input = box.querySelector<HTMLInputElement>('[data-testid="deadlock-new-cfg-name"]');
    expect(input).not.toBeNull();
    await act(async () => {
      if (input) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(input, "citadel_bad.cfg");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await flushUi();
    expect(box.querySelector('[data-testid="deadlock-new-cfg-error"]')).not.toBeNull();
    expect(saveCfg).not.toHaveBeenCalled();
  });

  it("locks Deadlock write actions while running and shows Guide and App settings utilities", async () => {
    const api = createPreviewApi("deadlock-locked");
    const openAppSettings = vi.fn();

    await show(api, {
      running: true,
      initialTab: "mods",
      initialModsTask: "installed",
      onOpenAppSettings: openAppSettings,
    });

    expect(
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-mods-import"]')?.disabled,
    ).toBe(true);
    expect(
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-mods-list"] [role="switch"]')
        ?.disabled,
    ).toBe(true);
    expect(box.querySelector('[data-testid="deadlock-guide-open"]')).not.toBeNull();
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-app-settings"]')?.click();
    });
    expect(openAppSettings).toHaveBeenCalledOnce();
  });

  it("saves a picked sound by itself and lists the sound pack in Mods", async () => {
    const api = createPreviewApi("deadlock-sounds");
    const save = vi.spyOn(api, "setDeadlockHitsoundsConfig");
    await show(api, { initialTab: "sounds" });
    expect(box.querySelector('[data-testid="deadlock-sounds-pane"]')).not.toBeNull();

    await click('[data-testid="sounds-import"]');
    await pass(SAVED);
    expect(save).toHaveBeenCalled();

    await click('[data-testid="deadlock-sounds-pane"] .page-actions button');
    await click('[data-testid="deadlock-sounds-open-mods"]');
    expect(box.textContent).toContain("execs Custom Sounds");
  });

  it("saves HP bars from the list beside your own view and lists their pack in Mods", async () => {
    const api = createPreviewApi("deadlock-hud");
    const save = vi.spyOn(api, "setDeadlockHpBarsConfig");
    await show(api, { initialTab: "hud" });
    expect(frame()?.dataset.view).toBe("eye");

    await click('[data-testid="hp-bar-presets"] [aria-pressed="false"]');
    await pass(SAVED);
    expect(save).toHaveBeenCalledOnce();

    await click('[data-testid="deadlock-tab-mods"]');
    await pageTab("Installed");
    expect(box.textContent).toContain("execs HP Bars");
  });

  it("keeps the list and Rename from changing files while Deadlock is running", async () => {
    const api = createPreviewApi("deadlock-gameinfo-mismatch");
    await show(api, { running: true, initialTab: "mods", initialModsTask: "installed" });

    await click('[data-testid="to-check"]');
    expect(
      box.querySelector<HTMLButtonElement>('[data-check="gameinfo:off"] [data-choice="repair"]')
        ?.disabled,
    ).toBe(true);
    // Keeping the order changes no file.
    expect(
      box.querySelector<HTMLButtonElement>('[data-check^="clash:"] [data-choice="dl-mod-1"]')
        ?.disabled,
    ).toBe(false);
    await click('[data-testid="to-check"]');

    // Open profile menu and open More actions for the first profile -> Rename… is disabled while running.
    const moreBtn = box.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
    await act(async () => {
      moreBtn?.click();
    });
    await flushUi();
    const renameItem = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((btn) => btn.textContent?.includes("Rename"));
    expect(renameItem?.disabled).toBe(true);
  });

  it("registers unsaved drafts in settingsDraftStore, guards profile switch, cancels staged mods on unmount, and keeps retryable staged modal open", async () => {
    const api = createPreviewApi("deadlock-performance");
    const store = createSettingsDraftStore();
    const requestExit = vi.fn();
    const onBusyChange = vi.fn();
    const cancelSpy = vi.spyOn(api, "cancelDeadlockStagedMod").mockResolvedValue(undefined);
    vi.spyOn(api, "importDeadlockModDialog").mockResolvedValue({
      kind: "chooseVpks",
      stagingId: "stage-keep-me",
      archiveName: "bundle.zip",
      displayName: "Bundle",
      entries: [
        {
          archivePath: "a.vpk",
          title: "Mod A",
          bytes: 1024,
          filesCount: 2,
          builtForClient: "6897",
        },
        {
          archivePath: "b.vpk",
          title: "Mod B",
          bytes: 1024,
          filesCount: 2,
          builtForClient: "6897",
        },
      ],
    });
    vi.spyOn(api, "confirmDeadlockStagedMod").mockRejectedValue({
      code: "GameRunning",
      message: "Close Deadlock before installing mods.",
    });

    await show(api, {
      initialTab: "gameplay",
      settingsDraftStore: store,
      requestExit,
      onBusyChange,
    });

    // A change that could not be saved stays a draft.
    await failToSave(api);
    expect(
      store.getSnapshot().some((draft) => draft.game === "deadlock" && draft.label === "Gameplay"),
    ).toBe(true);

    // Switching profile goes through requestExit instead of silently dropping drafts.
    await act(async () => {
      box
        .querySelector<HTMLButtonElement>('[data-testid="deadlock-profile-switch-dl-vanilla"]')
        ?.click();
    });
    expect(requestExit).toHaveBeenCalledOnce();

    // Discarding through settingsDraftStore clears the draft cleanly.
    await act(async () => {
      expect(store.discard()).toBe(true);
    });
    await flushUi();
    expect(store.getSnapshot()).toHaveLength(0);

    // Open staged VPK modal -> reports busy, stays open on retryable error, and cancels on unmount.
    await click('[data-testid="deadlock-tab-mods"]');
    await click('[data-testid="deadlock-mods-import"]');
    expect(document.querySelector('[data-testid="deadlock-vpk-choice"]')).not.toBeNull();
    expect(onBusyChange).toHaveBeenLastCalledWith(true);

    // Select a VPK and confirm -> retryable GameRunning error leaves modal open.
    await act(async () => {
      document.querySelector<HTMLInputElement>('[data-testid="deadlock-vpk-entry-0"]')?.click();
    });
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="deadlock-vpk-install-selected"]')
        ?.click();
    });
    await flushUi();
    expect(document.querySelector('[data-testid="deadlock-vpk-choice"]')).not.toBeNull();

    // Unmounting cancels the open staging archive and clears busy.
    await act(async () => root.unmount());
    expect(cancelSpy).toHaveBeenCalledWith("stage-keep-me");
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
    // Re-create root so afterEach unmount succeeds cleanly.
    root = createRoot(box);
  });

  it("stops saying that it saves once the launch options are saved", async () => {
    const api = createPreviewApi("deadlock-launch");
    const save = vi.spyOn(api, "setDeadlockLaunchOptions");
    await show(api, { initialTab: "launch" });
    const field = box.querySelector<HTMLTextAreaElement>('[data-testid="launch-options"]');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(field, "-novid -high");
      field?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await pass(3000);
    expect(save).toHaveBeenCalledOnce();
    expect(document.body.textContent).not.toContain("Saving…");
  });

  it("flushes a pending Launch draft through useFilesExitGuard and lets staged VPK modal cancel while Deadlock runs", async () => {
    const api = createPreviewApi("deadlock-launch");
    const cancelSpy = vi.spyOn(api, "cancelDeadlockStagedMod").mockResolvedValue(undefined);
    const setLaunchSpy = vi.spyOn(api, "setDeadlockLaunchOptions");
    const onExited = vi.fn();

    function Harness({ running }: { running: boolean }) {
      const [filesStore] = useState(createFilesDraftStore);
      const [settingsStore] = useState(createSettingsDraftStore);
      const exit = useFilesExitGuard(
        filesStore,
        running,
        false,
        settingsStore,
        () => {},
        "deadlock",
      );
      return (
        <>
          {exit.modal}
          <button type="button" data-testid="trigger-exit" onClick={() => exit.request(onExited)}>
            Trigger exit
          </button>
          <DeadlockWorkspace
            api={api}
            install={SAMPLE_INSTALL}
            running={running}
            busy={false}
            error={null}
            onDismissError={() => {}}
            gameSwitcher={<div />}
            appSettingsOpen={false}
            initialTab="launch"
            settingsDraftStore={settingsStore}
            requestExit={exit.request}
            onLaunch={() => {}}
            onChangeInstall={() => {}}
            onOpenAppSettings={() => {}}
            onCloseAppSettings={() => {}}
          />
        </>
      );
    }

    await act(async () => root.render(<Harness running={false} />));
    await flushUi();

    // Edit Launch options so autosave draft is pending, then trigger exit before debounce settles.
    const textarea = box.querySelector<HTMLTextAreaElement>('[data-testid="launch-options"]');
    expect(textarea).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, "-novid -high");
      textarea?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flushUi();

    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="trigger-exit"]')?.click();
    });
    await flushUi();

    expect(setLaunchSpy).toHaveBeenCalledWith("-novid -high", false, "dl-main");
    expect(onExited).toHaveBeenCalledOnce();
    expect(document.querySelector('[data-testid="files-exit-guard"]')).toBeNull();

    // Open staged VPK modal while Deadlock becomes running: Install is disabled, Cancel still works.
    vi.spyOn(api, "importDeadlockModDialog").mockResolvedValue({
      kind: "chooseVpks",
      stagingId: "stage-running-cancel",
      archiveName: "pack.zip",
      displayName: "Pack",
      entries: [{ archivePath: "a.vpk", title: "Mod A", filesCount: 3, bytes: 1024 }],
    });
    await click('[data-testid="deadlock-tab-mods"]');
    await click('[data-testid="deadlock-mods-import"]');
    await act(async () => root.render(<Harness running={true} />));
    await flushUi();

    const modal = document.querySelector('[data-testid="deadlock-vpk-choice"]');
    expect(modal).not.toBeNull();
    expect(
      modal?.querySelector<HTMLButtonElement>('[data-testid="deadlock-vpk-install-selected"]')
        ?.disabled,
    ).toBe(true);
    const cancelBtn = Array.from(modal?.querySelectorAll("button") ?? []).find(
      (b) => b.textContent?.trim() === "Cancel",
    );
    expect(cancelBtn?.disabled).toBe(false);
    await act(async () => {
      cancelBtn?.click();
    });
    await flushUi();

    expect(cancelSpy).toHaveBeenCalledWith("stage-running-cancel");
    expect(document.querySelector('[data-testid="deadlock-vpk-choice"]')).toBeNull();
  });

  it("opens the installed mods from Sounds again after a visit to Browse", async () => {
    const api = createPreviewApi("deadlock-sounds");
    const baseGetDetail = api.getDeadlockProfileDetail.bind(api);
    vi.spyOn(api, "getDeadlockProfileDetail").mockImplementation(async () => {
      const detail = await baseGetDetail();
      if (!detail) return null;
      return {
        ...detail,
        mods: [
          ...detail.mods,
          {
            ...detail.mods[0],
            id: "execs-deadlock-hitsounds",
            name: "execs Custom Sounds",
            slot: 2,
            pakName: "pak02_dir.vpk",
          },
        ],
      };
    });

    await show(api, { initialTab: "sounds", initialModsTask: "browse" });

    const showInMods = async () => {
      await click('[data-testid="deadlock-sounds-pane"] .page-actions button');
      await click('[data-testid="deadlock-sounds-open-mods"]');
      await flushUi();
    };
    const chosen = () =>
      shownTabs().find((tab) => tab.getAttribute("aria-pressed") === "true")?.textContent;

    await showInMods();
    expect(chosen()).toContain("Installed");

    await pageTab("Browse");
    expect(chosen()).toBe("Browse");
    await click('[data-testid="deadlock-tab-sounds"]');
    await showInMods();
    expect(chosen()).toContain("Installed");
  });

  it("takes back a sound mod that was installed from Sounds", async () => {
    const api = createPreviewApi("deadlock-sounds");
    const remove = vi.spyOn(api, "removeDeadlockMod");
    const listed = async () =>
      (await api.getDeadlockProfileDetail())?.mods.map(({ id, enabled }) => ({ id, enabled }));
    const before = await listed();
    await show(api, { initialTab: "sounds" });
    await pageTab("Sound mods");
    await click('[data-testid="mods-gb-install-910001"]');
    await pass(950);
    const id = "dl-gb-910001-9100011";
    expect(await listed()).toContainEqual({ id, enabled: true });
    await click("button.scene-undo");
    await flushUi();
    expect(remove).toHaveBeenCalledExactlyOnceWith(id, "dl-main");
    expect(await listed()).toEqual(before);
  });

  it("clears an unsaved cfg draft on delete so recreating the same filename opens fresh and clean", async () => {
    const api = createPreviewApi("deadlock-files");
    await show(api, { initialTab: "files" });

    const editorEl = box.querySelector<HTMLElement>(".cm-editor");
    if (!editorEl) throw new Error("expected CodeMirror editor");
    const view = EditorView.findFromDOM(editorEl);
    if (!view) throw new Error("expected EditorView instance");

    // Edit autoexec.cfg without saving so it has an unsaved draft.
    await act(async () => {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: "// stale unsaved draft\n" },
      });
    });
    await flushUi();
    expect(
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-file-save"]')?.disabled,
    ).toBe(false);

    // Delete autoexec.cfg through the confirmation modal.
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-file-delete"]')?.click();
    });
    await flushUi();
    const confirmDelete = document.querySelector<HTMLButtonElement>(
      '[data-testid="deadlock-file-confirm-delete"]',
    );
    if (!confirmDelete) throw new Error("expected delete confirmation button");
    await act(async () => confirmDelete.click());
    await flushUi();
    expect(box.querySelector('[data-testid="deadlock-file-autoexec.cfg"]')).toBeNull();

    // Recreate autoexec.cfg and confirm the old draft does not resurface.
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-files-new"]')?.click();
    });
    await flushUi();
    const form = box.querySelector<HTMLFormElement>('[data-testid="deadlock-files-new-form"]');
    if (!form) throw new Error("expected New cfg form");
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flushUi();

    const recreatedEl = box.querySelector<HTMLElement>(".cm-editor");
    const recreatedView = recreatedEl ? EditorView.findFromDOM(recreatedEl) : null;
    expect(recreatedView?.state.doc.toString()).toBe("// autoexec.cfg\n");
    expect(
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-file-save"]')?.disabled,
    ).toBe(true);
  });

  it("asks about unsaved edits before an import replaces the active profile", async () => {
    const api = createPreviewApi("deadlock-import");
    const applyImport = vi.spyOn(api, "applyDeadlockSetupImport");
    const store = createSettingsDraftStore();
    let proceed: (() => void | Promise<void>) | null = null;
    const requestExit = vi.fn((next: () => void | Promise<void>) => {
      proceed = next;
    });
    await show(api, {
      initialTab: "gameplay",
      initialModsTask: "import",
      settingsDraftStore: store,
      requestExit,
    });
    await failToSave(api);
    expect(store.getSnapshot().map((entry) => entry.label)).toEqual(["Gameplay"]);

    await click('[data-testid="deadlock-tab-mods"]');
    await click('[data-testid="deadlock-inspect-manager-deadlockModManager"]');
    await click('[data-testid="deadlock-import-confirm"]');
    expect(requestExit).toHaveBeenCalledOnce();
    expect(applyImport).not.toHaveBeenCalled();
    expect(store.getSnapshot()).toHaveLength(1);

    await click('[data-testid="deadlock-tab-gameplay"]');
    expect(document.querySelector('[data-testid="deadlock-setup-import-modal"]')).toBeNull();
    await click('[data-testid="deadlock-tab-mods"]');
    expect(document.querySelector('[data-testid="deadlock-setup-import-modal"]')).not.toBeNull();

    await act(async () => {
      store.discard();
      void proceed?.();
    });
    await flushUi();
    expect(applyImport).toHaveBeenCalledOnce();
    expect(document.querySelector('[data-testid="deadlock-setup-import-modal"]')).toBeNull();
  });

  it("goes straight from saving the first profile to Home", async () => {
    const api = createPreviewApi("deadlock-first-profile");
    await show(api);
    const seen = new Set<string>();
    const watch = new MutationObserver(() => {
      const title = box.querySelector("h1")?.textContent;
      if (title) seen.add(title);
    });
    watch.observe(box, { childList: true, subtree: true, characterData: true });
    const real = api.getDeadlockProfileDetail;
    vi.spyOn(api, "getDeadlockProfileDetail").mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return real();
    });
    await click('[data-testid="deadlock-first-capture"]');
    await pass(600);
    watch.disconnect();
    expect(await real()).not.toBeNull();
    expect(box.querySelector('[data-testid="deadlock-first-profile-name"]')).toBeNull();
    expect(seen).not.toContain("Choose a profile");
  });

  it("offers Retry when the first profile load fails", async () => {
    const api = createPreviewApi("deadlock-ready");
    vi.spyOn(api, "getDeadlockLibrary").mockRejectedValueOnce(new Error("Library is damaged."));
    await show(api);
    expect(box.textContent).toContain("Library is damaged.");
    expect(box.textContent).not.toContain("Loading profiles");

    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-load-retry"]')?.click(),
    );
    await flushUi();
    expect(box.textContent).not.toContain("Library is damaged.");
    expect(box.querySelector('[data-testid="deadlock-tab-gameplay"]')).not.toBeNull();
  });

  function workspace(api: ReturnType<typeof createPreviewApi>, running: boolean) {
    return (
      <DeadlockWorkspace
        api={api}
        install={SAMPLE_INSTALL}
        running={running}
        busy={false}
        error={null}
        onDismissError={() => {}}
        gameSwitcher={<div />}
        appSettingsOpen={false}
        initialTab="gameplay"
        onLaunch={() => {}}
        onChangeInstall={() => {}}
        onOpenAppSettings={() => {}}
        onCloseAppSettings={() => {}}
      />
    );
  }

  it("reads the setup again once Deadlock closes", async () => {
    const api = createPreviewApi("deadlock-ready");
    const read = vi.spyOn(api, "getDeadlockProfileDetail");
    await act(async () => root.render(workspace(api, true)));
    await flushUi();
    expect(read).toHaveBeenCalledOnce();

    await act(async () => root.render(workspace(api, false)));
    await flushUi();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("does not let an older read replace a rename", async () => {
    const api = createPreviewApi("deadlock-ready");
    await act(async () => root.render(workspace(api, true)));
    await flushUi();

    const stale = await api.getDeadlockLibrary();
    let finishRead: (library: typeof stale) => void = () => {};
    vi.spyOn(api, "getDeadlockLibrary").mockReturnValueOnce(
      new Promise((resolve) => {
        finishRead = resolve;
      }),
    );
    await act(async () => root.render(workspace(api, false)));

    const activeId = stale.activeProfileId ?? "";
    const name = () =>
      box.querySelector('[data-testid="deadlock-profile-library"] summary strong')?.textContent;
    await act(async () =>
      box
        .querySelector('[aria-haspopup="menu"][aria-label^="More actions"]')
        ?.closest("li")
        ?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
        .find((item) => item.textContent === "Rename…")
        ?.click(),
    );
    const input = box.querySelector<HTMLInputElement>('input[aria-label="New profile name"]');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        input,
        "Ranked",
      );
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => input?.form?.requestSubmit());
    await flushUi();
    expect(activeId).not.toBe("");
    expect(name()).toBe("Ranked");

    await act(async () => finishRead(stale));
    await flushUi();
    expect(name()).toBe("Ranked");
  });

  it("clears the new profile form once the unsaved-changes prompt is answered", async () => {
    const api = createPreviewApi("deadlock-ready");
    const store = createSettingsDraftStore();
    let proceed: (() => void | Promise<void>) | undefined;
    await act(async () =>
      root.render(
        <DeadlockWorkspace
          {...workspace(api, false).props}
          initialTab="gameplay"
          settingsDraftStore={store}
          requestExit={(next) => {
            proceed = next;
          }}
        />,
      ),
    );
    await flushUi();
    await failToSave(api);
    expect(store.getSnapshot()).toHaveLength(1);

    await click('[data-testid="deadlock-menu-new-open"]');
    const input = box.querySelector<HTMLInputElement>('[data-testid="deadlock-menu-new-name"]');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        input,
        "Fresh",
      );
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click('[data-testid="deadlock-menu-create"]');
    expect(box.querySelector('[data-testid="deadlock-menu-new-name"]')).not.toBeNull();

    await act(async () => {
      store.discard();
      void proceed?.();
    });
    await flushUi();
    expect((await api.getDeadlockLibrary()).profiles.map((p) => p.name)).toContain("Fresh");
    expect(box.querySelector('[data-testid="deadlock-menu-new-name"]')).toBeNull();
  });

  it("says when a change saved mods it found in the game folder", async () => {
    const api = createPreviewApi("deadlock-ready");
    const setMods = api.setDeadlockMods.bind(api);
    vi.spyOn(api, "setDeadlockMods").mockImplementation(async (change, id) => ({
      ...(await setMods(change, id)),
      keptMods: { count: 2, profileName: "Main", newProfile: false },
    }));
    await act(async () =>
      root.render(
        <ToastProvider>
          <DeadlockWorkspace
            {...workspace(api, false).props}
            initialTab="mods"
            initialModsTask="installed"
          />
        </ToastProvider>,
      ),
    );
    await flushUi();
    await click('[data-testid="deadlock-mods-list"] [role="switch"]');
    expect(document.body.textContent).toContain("Added 2 mods from the game folder to Main");
  });

  it("says when a read found an edit made outside execs", async () => {
    const api = createPreviewApi("deadlock-ready");
    const detail = await api.getDeadlockProfileDetail();
    if (!detail) throw new Error("no profile");
    vi.spyOn(api, "getDeadlockProfileDetail").mockResolvedValueOnce({
      ...detail,
      keptEdits: { files: ["gameinfo.gi"], profileName: "Main", newProfile: false },
    });
    await act(async () =>
      root.render(
        <ToastProvider>
          <DeadlockWorkspace {...workspace(api, false).props} initialTab="files" />
        </ToastProvider>,
      ),
    );
    await flushUi();
    expect(document.body.textContent).toContain("Saved your edits to gameinfo.gi in Main");
  });

  it("saves edits made outside execs after a read, and says so", async () => {
    const api = createPreviewApi("deadlock-ready");
    const save = vi.spyOn(api, "takeInDeadlockEdits").mockResolvedValueOnce({
      files: ["gameinfo.gi", "autoexec.cfg"],
      profileName: "Main",
      newProfile: false,
    });
    await act(async () =>
      root.render(
        <ToastProvider>
          <DeadlockWorkspace {...workspace(api, false).props} initialTab="files" />
        </ToastProvider>,
      ),
    );
    await flushUi();
    expect(save).toHaveBeenCalledWith((await api.getDeadlockProfileDetail())?.id);
    expect(document.body.textContent).toContain(
      "Saved your edits to gameinfo.gi and autoexec.cfg in Main",
    );
    save.mockRejectedValue(new Error("Deadlock is starting"));
    await comeBack();
    await flushUi();
    expect(save).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).not.toContain("Deadlock is starting");
  });

  /** A preview where the switch to Practice was cut off. */
  async function cutOff() {
    const api = createPreviewApi("deadlock-ready");
    const detail = await api.getDeadlockProfileDetail();
    if (!detail) throw new Error("no profile");
    let now: typeof detail = {
      ...detail,
      gameinfo: { ...detail.gameinfo, unfinished: "Practice" },
    };
    vi.spyOn(api, "getDeadlockProfileDetail").mockImplementation(async () => now);
    const finish = vi.spyOn(api, "finishDeadlockChange").mockImplementation(async () => {
      now = { ...detail, id: "practice", name: "Practice" };
      return true;
    });
    return { api, finish, save: vi.spyOn(api, "takeInDeadlockEdits"), was: detail.id };
  }
  const shown = async (api: ReturnType<typeof createPreviewApi>, props = {}) => {
    await act(async () =>
      root.render(
        <ToastProvider>
          <DeadlockWorkspace {...workspace(api, false).props} {...props} />
        </ToastProvider>,
      ),
    );
    await flushUi();
  };

  it("finishes a change that was cut off before it looks for edits", async () => {
    const { api, finish, save, was } = await cutOff();
    await shown(api);
    expect(finish).toHaveBeenCalledOnce();
    expect(document.body.textContent).toContain("Finished the switch to Practice");
    expect(save).not.toHaveBeenCalledWith(was);
  });

  it("waits with a change that was cut off until Deadlock is closed", async () => {
    const { api, finish, save, was } = await cutOff();
    await shown(api, { running: true });
    expect(finish).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Finishing Practice once Deadlock is closed");
    await shown(api);
    expect(finish).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalledWith(was);
  });

  it("does not start Deadlock with a change it could not finish", async () => {
    const { api, finish, save } = await cutOff();
    finish.mockRejectedValue(new Error("disk full"));
    const ready: boolean[] = [];
    const onLaunch = async (prepare: () => Promise<boolean>) => {
      ready.push(await prepare());
    };
    await shown(api, { onLaunch });
    expect(finish).toHaveBeenCalledOnce();
    expect(document.body.textContent).toContain("Could not finish the change to Practice");
    const press = async (label: string) => {
      const button = [...document.querySelectorAll("button")].find((b) =>
        b.textContent?.includes(label),
      );
      if (!button) throw new Error(`no ${label}`);
      await act(async () => button.click());
      await flushUi();
    };
    await press("Launch Deadlock");
    expect(finish).toHaveBeenCalledTimes(2);
    expect(ready).toEqual([false]);
    expect(save).not.toHaveBeenCalled();
    await press("to check");
    await press("Finish it");
    expect(finish).toHaveBeenCalledTimes(3);
    expect(document.querySelector('[data-check="gameinfo:finish"]')).not.toBeNull();
  });

  it("leaves edits alone while the game runs", async () => {
    const api = createPreviewApi("deadlock-ready");
    const save = vi.spyOn(api, "takeInDeadlockEdits");
    const { props } = workspace(api, false);
    await act(async () => root.render(<DeadlockWorkspace {...props} running />));
    await flushUi();
    expect(save).not.toHaveBeenCalled();
    await act(async () => root.render(<DeadlockWorkspace {...props} />));
    await flushUi();
    expect(save).toHaveBeenCalledOnce();
  });

  it("reads the whole profile again when the window is focused again", async () => {
    const api = createPreviewApi("deadlock-ready");
    await act(async () =>
      root.render(<DeadlockWorkspace {...workspace(api, false).props} initialTab="files" />),
    );
    await flushUi();
    const detail = await api.getDeadlockProfileDetail();
    if (!detail) throw new Error("no profile");
    const read = vi.spyOn(api, "getDeadlockProfileDetail").mockResolvedValue({
      ...detail,
      gameplay: { ...detail.gameplay, invertY: !detail.gameplay.invertY },
      cfgFiles: [
        { path: "by-hand.cfg", text: "fps_max 300\n", readOnly: false },
        ...detail.cfgFiles,
      ],
    });
    expect(box.textContent).not.toContain("by-hand.cfg");
    await act(async () => window.dispatchEvent(new Event("focus")));
    await flushUi();
    // It was read a moment ago.
    expect(read).not.toHaveBeenCalled();

    await comeBack();
    await flushUi();

    expect(read).toHaveBeenCalledOnce();
    expect(box.textContent).toContain("by-hand.cfg");
    await click('[data-testid="deadlock-tab-gameplay"]');
    expect(setting("Invert look")?.getAttribute("aria-pressed")).toBe(
      String(!detail.gameplay.invertY),
    );
  });

  it("keeps what is shown and stays quiet when the read on return fails", async () => {
    const api = createPreviewApi("deadlock-ready");
    await show(api, { initialTab: "gameplay" });
    vi.spyOn(api, "getDeadlockProfileDetail").mockRejectedValueOnce(new Error("Locked."));
    await comeBack();
    await flushUi();
    expect(setting("Invert look")).not.toBeNull();
    expect(document.body.textContent).not.toContain("Locked.");
  });

  it("opens Home first and comes back to the page that was open", async () => {
    window.sessionStorage.clear();
    const api = createPreviewApi("deadlock-ready");
    await show(api);
    expect(frame()?.dataset.view).toBe("hero");
    expect(button("Hero")?.getAttribute("aria-pressed")).toBe("true");

    await click('[data-testid="deadlock-tab-gameplay"]');
    await act(async () => root.unmount());
    root = createRoot(box);
    await show(api);
    expect(setting("Invert look")).not.toBeNull();
    // Something else under the same name leads Home.
    await act(async () => root.unmount());
    window.sessionStorage.setItem("execs:deadlock-open", '{"tab":"gone","at":"there"}');
    root = createRoot(box);
    await show(api);
    expect(button("Hero")?.getAttribute("aria-pressed")).toBe("true");
    expect(setting("Invert look")).toBeNull();
    window.sessionStorage.clear();
  });

  it("keeps fast changes together, and Undo takes back one of them at a time", async () => {
    const api = createPreviewApi("deadlock-ready");
    const save = vi.spyOn(api, "setDeadlockGameplayConfig");
    await show(api, { initialTab: "gameplay" });
    const on = (name: string) => setting(name)?.getAttribute("aria-pressed");
    const before = { invert: on("Invert look"), crouch: on("Toggle crouch") };
    await act(async () => setting("Invert look")?.click());
    await act(async () => setting("Toggle crouch")?.click());
    await pass(SAVED);
    expect(on("Invert look")).not.toBe(before.invert);
    expect(on("Toggle crouch")).not.toBe(before.crouch);

    const calls = save.mock.calls.length;
    await click("button.scene-undo");
    await pass(SAVED);
    expect(save.mock.calls.length).toBeGreaterThan(calls);
    expect(on("Toggle crouch")).toBe(before.crouch);
    expect(on("Invert look")).not.toBe(before.invert);
  });

  it("keeps a change made while another is still being saved", async () => {
    const api = createPreviewApi("deadlock-ready");
    const save = api.setDeadlockGameplayConfig.bind(api);
    const waiting: (() => void)[] = [];
    vi.spyOn(api, "setDeadlockGameplayConfig").mockImplementation(async (config, id) => {
      await new Promise<void>((done) => waiting.push(done));
      return save(config, id);
    });
    await show(api, { initialTab: "gameplay" });
    const on = (name: string) => setting(name)?.getAttribute("aria-pressed");
    const before = { invert: on("Invert look"), crouch: on("Toggle crouch") };
    await act(async () => setting("Invert look")?.click());
    await pass(SAVED);
    expect(waiting).toHaveLength(1);
    expect(setting("Toggle crouch")?.disabled).toBe(false);
    await act(async () => setting("Toggle crouch")?.click());

    await act(async () => waiting.shift()?.());
    await pass(SAVED);
    expect(on("Toggle crouch")).not.toBe(before.crouch);
    await act(async () => waiting.shift()?.());
    await flushUi();
    const kept = (await api.getDeadlockProfileDetail())?.gameplay;
    expect(kept?.invertY).toBe(before.invert !== "true");
    expect(kept?.crouchIsToggle).toBe(before.crouch !== "true");
  });

  it("puts a setting back when Undo is pressed while it is being saved", async () => {
    const api = createPreviewApi("deadlock-ready");
    const save = api.setDeadlockGameplayConfig.bind(api);
    const waiting: (() => void)[] = [];
    vi.spyOn(api, "setDeadlockGameplayConfig").mockImplementation(async (config, id) => {
      await new Promise<void>((done) => waiting.push(done));
      return save(config, id);
    });
    await show(api, { initialTab: "gameplay" });
    const before = (await api.getDeadlockProfileDetail())?.gameplay.invertY;
    const shown = setting("Invert look")?.getAttribute("aria-pressed");
    await act(async () => setting("Invert look")?.click());
    await pass(SAVED);
    await click("button.scene-undo");
    for (let turn = 0; turn < 3; turn += 1) {
      await act(async () => waiting.shift()?.());
      await pass(SAVED);
    }
    expect(setting("Invert look")?.getAttribute("aria-pressed")).toBe(shown);
    expect((await api.getDeadlockProfileDetail())?.gameplay.invertY).toBe(before);
  });

  it("finds a setting by name and opens it where it stands", async () => {
    await show(createPreviewApi("deadlock-ready"));
    await press("All settings");
    const field = box.querySelector<HTMLInputElement>(".frame-list input");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        field,
        "invert up",
      );
      field?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click('[data-testid="settings-match"]');
    expect(setting("Invert look")?.closest("[hidden]")).toBeNull();
  });

  /** Holds what `name` answers back until `go`; the write or read itself happens at once. */
  function hold(api: ReturnType<typeof createPreviewApi>, name: keyof typeof api) {
    let go!: () => void;
    const opened = new Promise<void>((done) => {
      go = done;
    });
    const calls = api as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const real = calls[name].bind(api);
    calls[name] = async (...args) => {
      const answer = await real(...args);
      await opened;
      return answer;
    };
    return go;
  }

  const locked = () => setting("Invert look")?.closest("[inert]") !== null;
  const heldRead = (api: ReturnType<typeof createPreviewApi>) =>
    hold(api, "getDeadlockProfileDetail");

  async function named(field: string, submit: string) {
    const input = box.querySelector<HTMLInputElement>(`[data-testid="${field}"]`);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        input,
        "Fresh",
      );
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(`[data-testid="${submit}"]`);
  }

  it.each([
    ["switch", async () => click('[data-testid="deadlock-profile-switch-dl-vanilla"]')],
    [
      "new profile",
      async () => {
        await click('[data-testid="deadlock-menu-new-open"]');
        await named("deadlock-menu-new-name", "deadlock-menu-create");
      },
    ],
    ["capture", () => named("deadlock-menu-profile-name", "deadlock-menu-capture")],
  ] as const)(
    "keeps the old profile's pages closed after a %s until the new one is read",
    async (_, change) => {
      const api = createPreviewApi("deadlock-ready");
      const write = vi.spyOn(api, "setDeadlockGameplayConfig");
      await show(api, { initialTab: "gameplay" });
      expect(locked()).toBe(false);

      const go = heldRead(api);
      await change();
      expect(locked()).toBe(true);
      // The click of a program still gets through where a player's does not.
      await act(async () => setting("Invert look")?.click());
      await pass(SAVED);
      go();
      await pass(SAVED);

      expect(write).not.toHaveBeenCalled();
      expect(locked()).toBe(false);
    },
  );

  it("offers Retry instead of the old profile's pages when the new one cannot be read", async () => {
    const api = createPreviewApi("deadlock-ready");
    await show(api, { initialTab: "gameplay" });
    const read = vi
      .spyOn(api, "getDeadlockProfileDetail")
      .mockRejectedValue(new Error("The profile could not be read."));

    await click('[data-testid="deadlock-profile-switch-dl-vanilla"]');
    expect(setting("Invert look")).toBeNull();
    expect(box.textContent).toContain("The profile could not be read.");

    read.mockRestore();
    await click('[data-testid="deadlock-load-retry"]');
    expect(setting("Invert look")).not.toBeNull();
  });

  it("reads the profile first when the read before a save had failed", async () => {
    const api = createPreviewApi("deadlock-ready");
    await show(api, { initialTab: "gameplay", running: true });
    const before = (await api.getDeadlockProfileDetail())?.gameplay;
    if (!before) throw new Error("no profile");
    const read = vi
      .spyOn(api, "getDeadlockProfileDetail")
      .mockRejectedValueOnce(new Error("The profile could not be read."));
    // Something else of the profile was written, and what came of it is not on screen.
    await api.setDeadlockGameplayConfig(
      { ...before, crouchIsToggle: !before.crouchIsToggle },
      "dl-main",
    );
    await show(api, { initialTab: "gameplay", running: false });
    expect(read).toHaveBeenCalledOnce();

    await act(async () => setting("Invert look")?.click());
    await pass(SAVED);

    const after = (await api.getDeadlockProfileDetail())?.gameplay;
    expect(after?.invertY).toBe(!before.invertY);
    expect(after?.crouchIsToggle).toBe(!before.crouchIsToggle);
  });

  it("takes the click that brings the window back, however slow the backend answers", async () => {
    const api = createPreviewApi("deadlock-ready");
    const write = vi.spyOn(api, "setDeadlockGameplayConfig");
    await show(api, { initialTab: "gameplay" });
    const held = [
      hold(api, "getDeadlockLaunchSyncStatus"),
      hold(api, "getDeadlockLibrary"),
      heldRead(api),
    ];

    await act(async () => window.dispatchEvent(new Event("blur")));
    await act(async () => {
      setting("Invert look")?.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    await comeBack();
    await flushUi();
    expect(locked()).toBe(false);
    expect(setting("Invert look")?.disabled).toBe(false);
    await act(async () => setting("Invert look")?.click());
    await pass(SAVED);
    expect(write).toHaveBeenCalledOnce();
    for (const go of held) go();
    await flushUi();
    expect(setting("Invert look")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps a cfg saved while the window's return still reads the files", async () => {
    const api = createPreviewApi("deadlock-files");
    const save = vi.spyOn(api, "saveDeadlockCfgFile");
    await show(api, { initialTab: "files" });
    const path = "autoexec.cfg";
    const go = heldRead(api);
    await comeBack();

    await click(`[data-testid="deadlock-file-${path}"]`);
    const view = EditorView.findFromDOM(
      box.querySelector<HTMLElement>(".cm-editor") as HTMLElement,
    );
    const text = "// saved meanwhile\n";
    await act(async () =>
      view?.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }),
    );
    await click('[data-testid="deadlock-file-save"]');
    expect(save).toHaveBeenCalledWith(path, text, "dl-main");
    go();
    await flushUi();
    expect(
      EditorView.findFromDOM(
        box.querySelector<HTMLElement>(".cm-editor") as HTMLElement,
      )?.state.doc.toString(),
    ).toBe(text);
  });

  describe("a change to one profile never reaches another", () => {
    const A = "dl-main";
    const B = "dl-vanilla";
    type PreviewApi = ReturnType<typeof createPreviewApi>;

    /** The app's own guard in front of a switch. */
    function Guarded({ api }: { api: PreviewApi }) {
      const [files] = useState(createFilesDraftStore);
      const [settings] = useState(createSettingsDraftStore);
      const exit = useFilesExitGuard(files, false, false, settings, () => {}, "deadlock");
      return (
        <>
          {exit.modal}
          <DeadlockWorkspace
            {...workspace(api, false).props}
            initialTab="gameplay"
            settingsDraftStore={settings}
            requestExit={exit.request}
          />
        </>
      );
    }

    /** What is stored for each profile; reading goes past what a test holds back. */
    function storage(api: PreviewApi) {
      const switchTo = api.switchDeadlockProfile.bind(api);
      const read = api.getDeadlockProfileDetail.bind(api);
      const library = api.getDeadlockLibrary.bind(api);
      const strip = async () => JSON.stringify({ ...(await read()), updatedAt: null });
      return async () => {
        const was = (await library()).activeProfileId ?? A;
        await switchTo(A);
        const a = await strip();
        await switchTo(B);
        const b = await strip();
        await switchTo(was);
        return { a, b };
      };
    }

    const flip = () => act(async () => setting("Invert look")?.click());
    const isOn = () => setting("Invert look")?.getAttribute("aria-pressed");
    const goTo = (id: string) => click(`[data-testid="deadlock-profile-switch-${id}"]`);

    /** Back in the first profile, a change is saved there and only there. */
    async function backInFirst(stored: () => Promise<{ a: string; b: string }>) {
      if (box.querySelector(`[data-testid="deadlock-profile-switch-${A}"]`)) await goTo(A);
      await pass(SAVED);
      const before = await stored();
      const was = isOn();
      await flip();
      await pass(SAVED);
      const after = await stored();
      expect(isOn()).not.toBe(was);
      expect(after.a).not.toBe(before.a);
      expect(after.b).toBe(before.b);
    }

    it("when the change still waits: it is saved first, in its own profile and unasked", async () => {
      const api = createPreviewApi("deadlock-ready");
      const stored = storage(api);
      const before = await stored();
      await act(async () => root.render(<Guarded api={api} />));
      await flushUi();

      await flip();
      await goTo(B);
      expect(document.querySelector('[data-testid="files-exit-guard"]')).toBeNull();
      await pass(SAVED);

      const after = await stored();
      expect((await api.getDeadlockLibrary()).activeProfileId).toBe(B);
      expect(after.a).not.toBe(before.a);
      expect(after.b).toBe(before.b);
      await backInFirst(stored);
    });

    it("when its save runs while the profile is switched", async () => {
      const api = createPreviewApi("deadlock-ready");
      const stored = storage(api);
      const before = await stored();
      await show(api, { initialTab: "gameplay" });
      const go = hold(api, "setDeadlockGameplayConfig");

      await flip();
      await pass(SAVED);
      // The switch waits: a click on it does nothing until the save has ended.
      await goTo(B);
      expect((await api.getDeadlockLibrary()).activeProfileId).toBe(A);
      go();
      await flushUi();
      await goTo(B);
      await pass(SAVED);

      const after = await stored();
      expect((await api.getDeadlockLibrary()).activeProfileId).toBe(B);
      expect(after.a).not.toBe(before.a);
      expect(after.b).toBe(before.b);
      await backInFirst(stored);
    });

    it("when it is clicked while the switch runs", async () => {
      const api = createPreviewApi("deadlock-ready");
      const stored = storage(api);
      const before = await stored();
      const write = vi.spyOn(api, "setDeadlockGameplayConfig");
      await show(api, { initialTab: "gameplay" });
      const surface = box.querySelector<HTMLElement>('[data-testid="settings-surface-home"]');
      const control = setting("Invert look") as HTMLElement;
      const over = () => (surface?.hasAttribute("inert") ? surface.parentElement : control);
      document.elementFromPoint = () => over() ?? null;
      const mouse = (kind: string) =>
        act(async () => {
          over()?.dispatchEvent(new MouseEvent(kind, { bubbles: true, detail: 1 }));
        });

      const go = heldRead(api);
      await goTo(B);
      expect(locked()).toBe(true);
      await mouse("pointerdown");
      await mouse("click");
      go();
      await pass(SAVED);

      expect(locked()).toBe(false);
      expect(write).not.toHaveBeenCalled();
      expect(await stored()).toEqual(before);
      expect(document.body.textContent).toContain("Try again in a moment");
    });

    it.each([
      ["before", A],
      ["after", B],
    ])("when the switch fails %s the other profile became active", async (_, active) => {
      const api = createPreviewApi("deadlock-ready");
      const stored = storage(api);
      const before = await stored();
      const switchTo = api.switchDeadlockProfile.bind(api);
      vi.spyOn(api, "switchDeadlockProfile").mockImplementationOnce(async (id) => {
        if (active === B) await switchTo(id);
        throw new Error("The disk is full.");
      });
      await show(api, { initialTab: "gameplay" });

      const go = heldRead(api);
      await goTo(B);
      expect(locked()).toBe(true);
      go();
      await pass(SAVED);

      expect(await stored()).toEqual(before);
      expect(document.body.textContent).toContain("Could not switch profile — The disk is full");
      await backInFirst(stored);
    });

    it.each(["ends well", "breaks off"])(
      "when an import that made another profile active %s",
      async (end) => {
        const api = createPreviewApi("deadlock-import");
        const stored = storage(api);
        const before = await stored();
        const bring = api.applyDeadlockSetupImport.bind(api);
        let made = "";
        vi.spyOn(api, "applyDeadlockSetupImport").mockImplementation(async (selection, id) => {
          const result = await bring(
            { ...selection, target: { kind: "createNew", name: "Brought", activate: true } },
            id,
          );
          made = result.detail.id;
          if (end === "breaks off") throw new Error("The disk is full.");
          return result;
        });
        await show(api, { initialTab: "mods", initialModsTask: "import" });
        await click('[data-testid="deadlock-inspect-manager-deadlockModManager"]');
        await click('[data-testid="deadlock-import-confirm"]');
        await pass(SAVED);

        expect(api.applyDeadlockSetupImport).toHaveBeenCalledOnce();
        expect((await api.getDeadlockLibrary()).activeProfileId).toBe(made);
        if (end === "breaks off")
          await act(async () =>
            [...document.querySelectorAll("button")]
              .find((b) => b.textContent === "Cancel")
              ?.click(),
          );
        await click('[data-testid="deadlock-tab-gameplay"]');
        const write = vi.spyOn(api, "setDeadlockGameplayConfig");
        await flip();
        await pass(SAVED);
        expect(write).toHaveBeenCalledOnce();
        expect(write.mock.calls[0][1]).toBe(made);
        expect(await stored()).toEqual(before);
        await backInFirst(stored);
      },
    );

    it("when a read from before an import ends after it", async () => {
      const api = createPreviewApi("deadlock-import");
      await act(async () =>
        root.render(
          <DeadlockWorkspace
            {...workspace(api, true).props}
            initialTab="mods"
            initialModsTask="import"
          />,
        ),
      );
      await flushUi();
      const go = heldRead(api);
      await act(async () =>
        root.render(
          <DeadlockWorkspace
            {...workspace(api, false).props}
            initialTab="mods"
            initialModsTask="import"
          />,
        ),
      );
      await click('[data-testid="deadlock-inspect-manager-deadlockModManager"]');
      const bring = api.applyDeadlockSetupImport.bind(api);
      vi.spyOn(api, "applyDeadlockSetupImport").mockImplementation((selection, id) =>
        bring({ ...selection, target: { kind: "createNew", name: "Brought", activate: true } }, id),
      );
      await click('[data-testid="deadlock-import-confirm"]');
      go();
      await pass(SAVED);
      const write = vi.spyOn(api, "setDeadlockGameplayConfig");
      await click('[data-testid="deadlock-tab-gameplay"]');
      await flip();
      await pass(SAVED);
      expect(write.mock.calls[0]?.[1]).toBe((await api.getDeadlockLibrary()).activeProfileId);
      expect(write.mock.calls[0]?.[1]).not.toBe(A);
    });

    it("when the page cannot know that the profile changed: the change stays and says why", async () => {
      const api = createPreviewApi("deadlock-ready");
      const stored = storage(api);
      const before = await stored();
      await show(api, { initialTab: "gameplay" });
      await api.switchDeadlockProfile(B);
      vi.spyOn(api, "getDeadlockLibrary").mockRejectedValue(new Error("Could not be read."));

      const was = isOn();
      await flip();
      await pass(SAVED);

      expect(isOn()).not.toBe(was);
      expect(document.body.textContent).toContain("Your change to Gameplay was not saved in Main");
      vi.mocked(api.getDeadlockLibrary).mockRestore();
      expect(await stored()).toEqual(before);
    });
  });
});
