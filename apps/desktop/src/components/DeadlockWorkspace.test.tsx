// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFilesExitGuard } from "../hooks/useFilesExitGuard";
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
});

async function flushUi() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 15));
  });
}

const click = async (selector: string) => {
  await act(async () => document.querySelector<HTMLElement>(selector)?.click());
  await flushUi();
};

describe("DeadlockWorkspace", () => {
  it("shows PGI mismatch actions in Mod setup and switches profiles via header menu", async () => {
    const api = createPreviewApi("deadlock-gameinfo-mismatch");
    const adoptGi = vi.spyOn(api, "adoptDeadlockLiveGameinfo");
    const resetGi = vi.spyOn(api, "resetDeadlockProfileGameinfoToStock");
    const switchProfile = vi.spyOn(api, "switchDeadlockProfile");

    await act(async () =>
      root.render(
        <DeadlockWorkspace
          api={api}
          install={SAMPLE_INSTALL}
          running={false}
          busy={false}
          error={null}
          onDismissError={() => {}}
          gameSwitcher={<div />}
          appSettingsOpen={false}
          initialTab="mods"
          initialModsTask="setup"
          onLaunch={() => {}}
          onChangeInstall={() => {}}
          onOpenAppSettings={() => {}}
          onCloseAppSettings={() => {}}
        />,
      ),
    );
    await flushUi();

    expect(box.querySelector('[data-testid="deadlock-pgi-mismatch"]')).not.toBeNull();
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-adopt-gameinfo"]')?.click();
    });
    await flushUi();
    expect(adoptGi).toHaveBeenCalledOnce();
    expect(box.querySelector('[data-testid="deadlock-pgi-mismatch"]')).toBeNull();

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

  it("renders installed mods slots, conflicts, build mismatch, reorder, toggle, and modal remove", async () => {
    const api = createPreviewApi("deadlock-mods");
    const toggleSpy = vi.spyOn(api, "setDeadlockModEnabled");
    const reorderSpy = vi.spyOn(api, "reorderDeadlockMods");
    const removeSpy = vi.spyOn(api, "removeDeadlockMod");

    await act(async () =>
      root.render(
        <DeadlockWorkspace
          api={api}
          install={SAMPLE_INSTALL}
          running={false}
          busy={false}
          error={null}
          onDismissError={() => {}}
          gameSwitcher={<div />}
          appSettingsOpen={false}
          initialTab="mods"
          initialModsTask="installed"
          onLaunch={() => {}}
          onChangeInstall={() => {}}
          onOpenAppSettings={() => {}}
          onCloseAppSettings={() => {}}
        />,
      ),
    );
    await flushUi();

    expect(box.querySelector('[data-testid="deadlock-mod-slot-dl-mod-1"]')?.textContent).toBe(
      "pak01",
    );
    expect(box.querySelector('[data-testid="deadlock-mod-slot-dl-mod-2"]')?.textContent).toBe(
      "pak02",
    );
    expect(box.querySelector('[data-testid="deadlock-mod-slot-dl-mod-3"]')?.textContent).toBe(
      "Off",
    );
    expect(
      box.querySelector('[data-testid="deadlock-mod-mismatch-dl-mod-3"]')?.textContent,
    ).toContain("6400");
    expect(box.querySelector('[data-testid="deadlock-mod-conflicts"] .badge')?.textContent).toBe(
      "1 overlap",
    );

    // Move mod 2 up into slot 1
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-mod-up-dl-mod-2"]')?.click();
    });
    await flushUi();
    expect(reorderSpy).toHaveBeenCalledWith(["dl-mod-2", "dl-mod-1", "dl-mod-3"]);

    // Enable mod 3
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-mod-toggle-dl-mod-3"]')?.click();
    });
    await flushUi();
    expect(toggleSpy).toHaveBeenCalledWith("dl-mod-3", true);

    // Remove mod 3 through shared Modal confirmation
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-mod-remove-dl-mod-3"]')?.click();
    });
    await flushUi();
    await act(async () => {
      box
        .querySelector<HTMLButtonElement>('[data-testid="deadlock-mod-confirm-remove-dl-mod-3"]')
        ?.click();
    });
    await flushUi();
    expect(removeSpy).toHaveBeenCalledWith("dl-mod-3");
  });

  it("loads Deadlock GameBanana listings under Mods -> Browse and installs multiple files + reopening Files", async () => {
    const api = createPreviewApi("deadlock-browse");
    const installSpy = vi.spyOn(api, "installDeadlockGameBananaMod");

    await act(async () =>
      root.render(
        <DeadlockWorkspace
          api={api}
          install={SAMPLE_INSTALL}
          running={false}
          busy={false}
          error={null}
          onDismissError={() => {}}
          gameSwitcher={<div />}
          appSettingsOpen={false}
          initialTab="mods"
          initialModsTask="browse"
          onLaunch={() => {}}
          onChangeInstall={() => {}}
          onOpenAppSettings={() => {}}
          onCloseAppSettings={() => {}}
        />,
      ),
    );
    await flushUi();

    expect(box.querySelector('[data-testid="mods-gb-card-900003"]')).not.toBeNull();
    expect(box.querySelector('[data-testid="mods-gb-installed-900001"]')).not.toBeNull();
    // Already-installed Deadlock cards expose Files… alongside Manage so companion uploads remain reachable.
    expect(
      box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-files-900001"]')?.textContent,
    ).toBe("Files…");
    expect(
      box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-manage-900001"]')?.textContent,
    ).toBe("Manage");

    const installBtn = box.querySelector<HTMLButtonElement>(
      '[data-testid="mods-gb-card-900003"] [data-testid="mods-gb-install-900003"]',
    );
    await act(async () => installBtn?.click());
    await flushUi();

    // Select both the primary skin and companion voicelines uploads.
    await act(async () => {
      box.querySelector<HTMLInputElement>('[data-testid="mods-gb-file-9000031"]')?.click();
      box.querySelector<HTMLInputElement>('[data-testid="mods-gb-file-9000032"]')?.click();
    });
    const confirmBtn = box.querySelector<HTMLButtonElement>(
      '[data-testid="mods-gb-install-selected"]',
    );
    expect(confirmBtn?.textContent).toBe("Download and install (2)");
    await act(async () => confirmBtn?.click());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 950));
    });
    expect(installSpy).toHaveBeenNthCalledWith(1, 900_003, 9_000_031, "mod");
    expect(installSpy).toHaveBeenNthCalledWith(2, 900_003, 9_000_032, "mod");

    // Reopening Files… on the now-installed card marks both uploads Installed.
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-files-900003"]')?.click();
    });
    await flushUi();
    const modal = document.querySelector('[data-testid="mods-gb-file-choice"]');
    expect(modal?.textContent).toContain("Installed");
    await act(async () => {
      modal?.querySelector<HTMLButtonElement>("button.btn-quiet")?.click();
    });
  });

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

    await act(async () =>
      root.render(
        <DeadlockWorkspace
          api={api}
          install={SAMPLE_INSTALL}
          running={false}
          busy={false}
          error={null}
          onDismissError={() => {}}
          gameSwitcher={<div />}
          appSettingsOpen={false}
          initialTab="mods"
          initialModsTask="installed"
          onLaunch={() => {}}
          onChangeInstall={() => {}}
          onOpenAppSettings={() => {}}
          onCloseAppSettings={() => {}}
        />,
      ),
    );
    await flushUi();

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
    expect(confirmStagedSpy).toHaveBeenCalledWith("stage-123", [
      "Blue/pak01_dir.vpk",
      "Voicelines/pak02_dir.vpk",
    ]);
  });

  it("handles Launch token chips, Add option composer, autosave blur, and Steam adopt", async () => {
    const api = createPreviewApi("deadlock-launch");
    const setLaunch = vi.spyOn(api, "setDeadlockLaunchOptions");
    const adoptSteam = vi.spyOn(api, "adoptDeadlockSteamLaunchOptions");

    await act(async () =>
      root.render(
        <DeadlockWorkspace
          api={api}
          install={SAMPLE_INSTALL}
          running={false}
          busy={false}
          error={null}
          onDismissError={() => {}}
          gameSwitcher={<div />}
          appSettingsOpen={false}
          initialTab="launch"
          onLaunch={() => {}}
          onChangeInstall={() => {}}
          onOpenAppSettings={() => {}}
          onCloseAppSettings={() => {}}
        />,
      ),
    );
    await flushUi();

    expect(box.querySelector('[data-testid="deadlock-launch-sync"]')?.textContent).toContain(
      "differ",
    );

    // Add -vulkan via Add option composer, then blur Launch string to flush autosave
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-launch-add-open"]')?.click();
    });
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-preset-vulkan"]')?.click();
    });
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-launch-add-submit"]')?.click();
    });
    const input = box.querySelector<HTMLTextAreaElement>('[data-testid="deadlock-launch-input"]');
    expect(input?.value).toBe("-console -novid -vulkan");
    await act(async () => {
      input?.focus();
      input?.blur();
    });
    await flushUi();
    expect(setLaunch).toHaveBeenCalledWith("-console -novid -vulkan", false);

    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-launch-adopt-steam"]')?.click();
    });
    await flushUi();
    expect(adoptSteam).toHaveBeenCalledOnce();
  });

  it("lints Deadlock cfg files cleanly, toggles Problems, and blocks citadel_* file creation", async () => {
    const api = createPreviewApi("deadlock-files");
    const saveCfg = vi.spyOn(api, "saveDeadlockCfgFile");

    await act(async () =>
      root.render(
        <DeadlockWorkspace
          api={api}
          install={SAMPLE_INSTALL}
          running={false}
          busy={false}
          error={null}
          onDismissError={() => {}}
          gameSwitcher={<div />}
          appSettingsOpen={false}
          initialTab="files"
          onLaunch={() => {}}
          onChangeInstall={() => {}}
          onOpenAppSettings={() => {}}
          onCloseAppSettings={() => {}}
        />,
      ),
    );
    await flushUi();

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
      "No problems",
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

    await act(async () =>
      root.render(
        <DeadlockWorkspace
          api={api}
          install={SAMPLE_INSTALL}
          running={true}
          busy={false}
          error={null}
          onDismissError={() => {}}
          gameSwitcher={<div />}
          appSettingsOpen={false}
          initialTab="mods"
          initialModsTask="installed"
          onLaunch={() => {}}
          onChangeInstall={() => {}}
          onOpenAppSettings={openAppSettings}
          onCloseAppSettings={() => {}}
        />,
      ),
    );
    await flushUi();

    expect(
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-mods-import"]')?.disabled,
    ).toBe(true);
    expect(
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-mod-toggle-dl-mod-1"]')
        ?.disabled,
    ).toBe(true);
    expect(box.querySelector('[data-testid="deadlock-guide-open"]')).not.toBeNull();
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-app-settings"]')?.click();
    });
    expect(openAppSettings).toHaveBeenCalledOnce();
  });

  it("handles Performance preset selection, FOV overlay, cleanup, and import flow", async () => {
    const api = createPreviewApi("deadlock-performance");
    const savePerfSpy = vi.spyOn(api, "setDeadlockPerfConfig");
    const cleanSpy = vi.spyOn(api, "cleanDeadlockVideoDeadKeys");
    const applyImportSpy = vi.spyOn(api, "applyDeadlockConfigImport");

    await act(async () =>
      root.render(
        <DeadlockWorkspace
          api={api}
          install={SAMPLE_INSTALL}
          running={false}
          busy={false}
          error={null}
          onDismissError={() => {}}
          gameSwitcher={<div />}
          appSettingsOpen={false}
          initialTab="performance"
          onLaunch={() => {}}
          onChangeInstall={() => {}}
          onOpenAppSettings={() => {}}
          onCloseAppSettings={() => {}}
        />,
      ),
    );
    await flushUi();

    expect(box.querySelector('[data-testid="deadlock-settings-performance"]')).not.toBeNull();

    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-fov-wide"]')?.click();
    });
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-perf-apply"]')?.click();
    });
    await flushUi();
    expect(savePerfSpy).toHaveBeenCalledOnce();

    await act(async () => {
      box.querySelector<HTMLButtonElement>("#deadlock-perf-view-tools")?.click();
    });
    expect(box.querySelector('[data-testid="deadlock-dead-keys-status"]')?.textContent).toContain(
      "3 ignored",
    );

    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-clean-dead-video"]')?.click();
    });
    await flushUi();
    expect(cleanSpy).toHaveBeenCalledOnce();
    expect(box.querySelector('[data-testid="deadlock-dead-keys-status"]')?.textContent).toContain(
      "No dead",
    );

    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-import-config"]')?.click();
    });
    await flushUi();
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="deadlock-import-confirm"]')?.click();
    });
    await flushUi();
    expect(applyImportSpy).toHaveBeenCalledOnce();
  });

  it("browses Deadlock sound mods, saves custom sounds, and jumps to Installed mods", async () => {
    const api = createPreviewApi("deadlock-sounds");
    const saveHitsoundsSpy = vi.spyOn(api, "setDeadlockHitsoundsConfig");

    await act(async () =>
      root.render(
        <DeadlockWorkspace
          api={api}
          install={SAMPLE_INSTALL}
          running={false}
          busy={false}
          error={null}
          onDismissError={() => {}}
          gameSwitcher={<div />}
          appSettingsOpen={false}
          initialTab="sounds"
          onLaunch={() => {}}
          onChangeInstall={() => {}}
          onOpenAppSettings={() => {}}
          onCloseAppSettings={() => {}}
        />,
      ),
    );
    await flushUi();

    expect(box.querySelector('[data-testid="deadlock-sounds-pane"]')).not.toBeNull();
    expect(box.textContent).toContain("Heavy Melee Impact Overhaul");

    await act(async () => {
      box.querySelector<HTMLButtonElement>("#deadlock-sounds-view-custom")?.click();
    });
    await flushUi();

    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-sounds-pick-file"]')?.click();
    });
    await flushUi();
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-sounds-save"]')?.click();
    });
    await flushUi();
    expect(saveHitsoundsSpy).toHaveBeenCalledOnce();

    const showModsBtn = box.querySelector<HTMLButtonElement>(
      '[data-testid="deadlock-sounds-open-mods"]',
    );
    expect(showModsBtn).not.toBeNull();
    await act(async () => showModsBtn?.click());
    await flushUi();
    expect(box.textContent).toContain("execs Custom Sounds");
  });

  it("saves Deadlock HP bars from HUD tab and lists execs HP Bars in Installed mods", async () => {
    const api = createPreviewApi("deadlock-hud");
    const saveHpBarsSpy = vi.spyOn(api, "setDeadlockHpBarsConfig");

    await act(async () =>
      root.render(
        <DeadlockWorkspace
          api={api}
          install={SAMPLE_INSTALL}
          running={false}
          busy={false}
          error={null}
          onDismissError={() => {}}
          gameSwitcher={<div />}
          appSettingsOpen={false}
          initialTab="hud"
          onLaunch={() => {}}
          onChangeInstall={() => {}}
          onOpenAppSettings={() => {}}
          onCloseAppSettings={() => {}}
        />,
      ),
    );
    await flushUi();

    expect(box.querySelector('[data-testid="deadlock-hud-pane"]')).not.toBeNull();
    expect(box.querySelector('[data-testid="deadlock-hpbars-pane"]')).not.toBeNull();
    await act(async () => {
      box
        .querySelector<HTMLInputElement>('[data-testid="deadlock-hpbar-preset-flat-clean"]')
        ?.click();
    });
    await flushUi();
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-hpbars-apply"]')?.click();
    });
    await flushUi();
    expect(saveHpBarsSpy).toHaveBeenCalledOnce();

    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-tab-mods"]')?.click();
    });
    await flushUi();
    await act(async () => {
      box.querySelector<HTMLButtonElement>("#deadlock-mods-tab-installed")?.click();
    });
    await flushUi();
    expect(box.textContent).toContain("execs HP Bars");
  });

  it("reports Steam write failures, disables Write to Steam with no account, and refreshes on focus / Check again", async () => {
    const api = createPreviewApi("deadlock-launch");
    let syncState = {
      profileOptions: "-console -novid",
      steamOptions: null as string | null,
      inSync: false,
      steamRunning: false,
    };
    const getSyncSpy = vi
      .spyOn(api, "getDeadlockLaunchSyncStatus")
      .mockImplementation(async () => ({ ...syncState }));
    vi.spyOn(api, "setDeadlockLaunchOptions").mockResolvedValue({
      launchOptions: "-console -novid",
      steamWrite: "steam_open",
    });

    await act(async () =>
      root.render(
        <DeadlockWorkspace
          api={api}
          install={SAMPLE_INSTALL}
          running={false}
          busy={false}
          error={null}
          onDismissError={() => {}}
          gameSwitcher={<div />}
          appSettingsOpen={false}
          initialTab="launch"
          onLaunch={() => {}}
          onChangeInstall={() => {}}
          onOpenAppSettings={() => {}}
          onCloseAppSettings={() => {}}
        />,
      ),
    );
    await flushUi();

    // No Steam account detected -> Write to Steam is disabled, Check again is shown.
    const writeBtn = box.querySelector<HTMLButtonElement>(
      '[data-testid="deadlock-launch-write-steam"]',
    );
    expect(writeBtn?.disabled).toBe(true);
    const checkAgain = box.querySelector<HTMLButtonElement>(
      '[data-testid="deadlock-launch-check-again"]',
    );
    expect(checkAgain).not.toBeNull();

    // Steam appears open -> clicking Check again updates state; closing Steam and focusing window enables Write to Steam.
    syncState = {
      profileOptions: "-console -novid",
      steamOptions: "-novid",
      inSync: false,
      steamRunning: true,
    };
    await act(async () => {
      checkAgain?.click();
    });
    await flushUi();
    expect(
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-launch-write-steam"]')?.disabled,
    ).toBe(true);

    syncState = {
      profileOptions: "-console -novid",
      steamOptions: "-novid",
      inSync: false,
      steamRunning: false,
    };
    const callsBeforeFocus = getSyncSpy.mock.calls.length;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await flushUi();
    expect(getSyncSpy.mock.calls.length).toBeGreaterThan(callsBeforeFocus);
    const enabledWriteBtn = box.querySelector<HTMLButtonElement>(
      '[data-testid="deadlock-launch-write-steam"]',
    );
    expect(enabledWriteBtn?.disabled).toBe(false);

    // Clicking Write to Steam when backend returns steamOpen shows an error instead of Written to Steam.
    await act(async () => {
      enabledWriteBtn?.click();
    });
    await flushUi();
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="deadlock-launch-confirm-steam"]')
        ?.click();
    });
    await flushUi();
    expect(box.textContent).toContain("Close Steam, then write to Steam again");
    expect(box.textContent).not.toContain("Written to Steam");
  });

  it("disables gameinfo Adopt and profile Rename controls while Deadlock is running", async () => {
    const api = createPreviewApi("deadlock-gameinfo-mismatch");
    await act(async () =>
      root.render(
        <DeadlockWorkspace
          api={api}
          install={SAMPLE_INSTALL}
          running
          busy={false}
          error={null}
          onDismissError={() => {}}
          gameSwitcher={<div />}
          appSettingsOpen={false}
          initialTab="mods"
          initialModsTask="setup"
          onLaunch={() => {}}
          onChangeInstall={() => {}}
          onOpenAppSettings={() => {}}
          onCloseAppSettings={() => {}}
        />,
      ),
    );
    await flushUi();

    expect(
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-adopt-gameinfo"]')?.disabled,
    ).toBe(true);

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

    await act(async () =>
      root.render(
        <DeadlockWorkspace
          api={api}
          install={SAMPLE_INSTALL}
          running={false}
          busy={false}
          error={null}
          onDismissError={() => {}}
          gameSwitcher={<div />}
          appSettingsOpen={false}
          initialTab="performance"
          settingsDraftStore={store}
          requestExit={requestExit}
          onBusyChange={onBusyChange}
          onLaunch={() => {}}
          onChangeInstall={() => {}}
          onOpenAppSettings={() => {}}
          onCloseAppSettings={() => {}}
        />,
      ),
    );
    await flushUi();

    // Dirty the Performance pane -> registered in settingsDraftStore.
    await act(async () => {
      box.querySelector<HTMLButtonElement>("#deadlock-perf-view-mods")?.click();
    });
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-perf-mod-sound-cap"]')?.click();
    });
    await flushUi();
    expect(
      store.getSnapshot().some((d) => d.game === "deadlock" && d.label === "Performance"),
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
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-tab-mods"]')?.click();
    });
    await flushUi();
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-mods-import"]')?.click();
    });
    await flushUi();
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
    const textarea = box.querySelector<HTMLTextAreaElement>(
      '[data-testid="deadlock-launch-input"]',
    );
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

    const guard = document.querySelector('[data-testid="files-exit-guard"]');
    expect(guard).not.toBeNull();
    expect(guard?.textContent).toContain("Launch");

    const saveAndContinue = Array.from(guard?.querySelectorAll("button") ?? []).find((b) =>
      b.textContent?.includes("Save and continue"),
    );
    expect(saveAndContinue).toBeDefined();
    await act(async () => {
      saveAndContinue?.click();
    });
    await flushUi();

    expect(setLaunchSpy).toHaveBeenCalledWith("-novid -high", false);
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
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-tab-mods"]')?.click();
    });
    await flushUi();
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-mods-import"]')?.click();
    });
    await flushUi();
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

  it("flags enabled mods whose Panorama layouts are missing stock panels", async () => {
    const api = createPreviewApi("deadlock-mods");
    const baseGet = api.getDeadlockProfileDetail.bind(api);
    vi.spyOn(api, "getDeadlockProfileDetail").mockImplementation(async () => {
      const detail = await baseGet();
      if (!detail) return detail;
      return {
        ...detail,
        mods: detail.mods.map((mod, idx) =>
          idx === 0
            ? {
                ...mod,
                layoutIssues: [
                  {
                    layoutPath: "panorama/layout/citadel_hud_top_bar_player.vxml_c",
                    missingIds: ["mod_christmas_broker"],
                  },
                ],
              }
            : mod,
        ),
      };
    });

    await act(async () =>
      root.render(
        <DeadlockWorkspace
          api={api}
          install={SAMPLE_INSTALL}
          running={false}
          busy={false}
          error={null}
          onDismissError={() => {}}
          gameSwitcher={<div />}
          appSettingsOpen={false}
          initialTab="mods"
          initialModsTask="installed"
          onLaunch={() => {}}
          onChangeInstall={() => {}}
          onOpenAppSettings={() => {}}
          onCloseAppSettings={() => {}}
        />,
      ),
    );
    await flushUi();

    expect(box.querySelector('[data-testid="deadlock-outdated-layouts"]')?.textContent).toContain(
      "disable or update it before launching",
    );
    expect(
      box.querySelector('[data-testid="deadlock-mod-layout-issues-dl-mod-1"]')?.textContent,
    ).toContain("mod_christmas_broker");
    expect(box.querySelector("#deadlock-mods-task-installed")?.textContent).toContain("Outdated");
  });

  it("reopens Mods -> Installed mods on every Show in Mods click even after visiting Browse or Mod setup", async () => {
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

    await act(async () =>
      root.render(
        <DeadlockWorkspace
          api={api}
          install={SAMPLE_INSTALL}
          running={false}
          busy={false}
          error={null}
          onDismissError={() => {}}
          gameSwitcher={<div />}
          appSettingsOpen={false}
          initialTab="sounds"
          initialModsTask="browse"
          onLaunch={() => {}}
          onChangeInstall={() => {}}
          onOpenAppSettings={() => {}}
          onCloseAppSettings={() => {}}
        />,
      ),
    );
    await flushUi();

    const showInMods = () =>
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-sounds-open-mods"]');
    const modsTab = (task: "browse" | "installed" | "setup") =>
      box.querySelector<HTMLButtonElement>(`#deadlock-mods-task-${task}`);

    // First click opens Mods -> Installed mods.
    expect(showInMods()).not.toBeNull();
    await act(async () => showInMods()?.click());
    await flushUi();
    expect(modsTab("installed")?.getAttribute("aria-selected")).toBe("true");

    // Switching to Browse, returning to Sounds, and clicking Show in Mods again must reopen Installed mods.
    await act(async () => modsTab("browse")?.click());
    await flushUi();
    expect(modsTab("browse")?.getAttribute("aria-selected")).toBe("true");

    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-tab-sounds"]')?.click();
    });
    await flushUi();
    await act(async () => showInMods()?.click());
    await flushUi();
    expect(modsTab("installed")?.getAttribute("aria-selected")).toBe("true");

    // Same after visiting Mod setup.
    await act(async () => modsTab("setup")?.click());
    await flushUi();
    expect(modsTab("setup")?.getAttribute("aria-selected")).toBe("true");

    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-tab-sounds"]')?.click();
    });
    await flushUi();
    await act(async () => showInMods()?.click());
    await flushUi();
    expect(modsTab("installed")?.getAttribute("aria-selected")).toBe("true");
  });

  it("clears an unsaved cfg draft on delete so recreating the same filename opens fresh and clean", async () => {
    const api = createPreviewApi("deadlock-files");
    await act(async () =>
      root.render(
        <DeadlockWorkspace
          api={api}
          install={SAMPLE_INSTALL}
          running={false}
          busy={false}
          error={null}
          onDismissError={() => {}}
          gameSwitcher={<div />}
          appSettingsOpen={false}
          initialTab="files"
          onLaunch={() => {}}
          onChangeInstall={() => {}}
          onOpenAppSettings={() => {}}
          onCloseAppSettings={() => {}}
        />,
      ),
    );
    await flushUi();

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
    await act(async () =>
      root.render(
        <DeadlockWorkspace
          api={api}
          install={SAMPLE_INSTALL}
          running={false}
          busy={false}
          error={null}
          onDismissError={() => {}}
          gameSwitcher={<div />}
          appSettingsOpen={false}
          initialTab="mods"
          initialModsTask="import"
          settingsDraftStore={store}
          requestExit={requestExit}
          onLaunch={() => {}}
          onChangeInstall={() => {}}
          onOpenAppSettings={() => {}}
          onCloseAppSettings={() => {}}
        />,
      ),
    );
    await flushUi();

    await click("#deadlock-perf-view-mods");
    await click('[data-testid="deadlock-perf-mod-sound-cap"]');
    expect(store.getSnapshot().map((entry) => entry.label)).toEqual(["Performance"]);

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
      await proceed?.();
    });
    await flushUi();
    expect(applyImport).toHaveBeenCalledOnce();
    expect(document.querySelector('[data-testid="deadlock-setup-import-modal"]')).toBeNull();
  });

  it("offers Retry when the first profile load fails", async () => {
    const api = createPreviewApi("deadlock-ready");
    vi.spyOn(api, "getDeadlockLibrary").mockRejectedValueOnce(new Error("Library is damaged."));
    await act(async () =>
      root.render(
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
        />,
      ),
    );
    await flushUi();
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
          initialTab="performance"
          settingsDraftStore={store}
          requestExit={(next) => {
            proceed = next;
          }}
        />,
      ),
    );
    await flushUi();
    await click("#deadlock-perf-view-mods");
    await click('[data-testid="deadlock-perf-mod-sound-cap"]');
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
      await proceed?.();
    });
    await flushUi();
    expect((await api.getDeadlockLibrary()).profiles.map((p) => p.name)).toContain("Fresh");
    expect(box.querySelector('[data-testid="deadlock-menu-new-name"]')).toBeNull();
  });

  it("says when a change saved mods it found in the game folder", async () => {
    const api = createPreviewApi("deadlock-ready");
    const setEnabled = api.setDeadlockModEnabled.bind(api);
    vi.spyOn(api, "setDeadlockModEnabled").mockImplementation(async (id, enabled) => ({
      ...(await setEnabled(id, enabled)),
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
    await click('[data-testid="deadlock-mod-toggle-dl-mod-3"]');
    expect(document.body.textContent).toContain("Added 2 mods from the game folder to Main");
  });

  it("shows cfgs edited in another program when the window is focused again", async () => {
    const api = createPreviewApi("deadlock-ready");
    await act(async () =>
      root.render(<DeadlockWorkspace {...workspace(api, false).props} initialTab="files" />),
    );
    await flushUi();
    const files = await api.getDeadlockCfgFiles();
    vi.spyOn(api, "getDeadlockCfgFiles").mockResolvedValue([
      { path: "by-hand.cfg", text: "fps_max 300\n", readOnly: false },
      ...files,
    ]);
    expect(box.textContent).not.toContain("by-hand.cfg");

    await act(async () => window.dispatchEvent(new Event("focus")));
    await flushUi();

    expect(box.textContent).toContain("by-hand.cfg");
  });
});
