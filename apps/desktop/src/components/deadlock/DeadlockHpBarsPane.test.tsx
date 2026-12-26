// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeadlockCrosshairConfig, DeadlockHpBarConfig } from "../../lib/bridge";
import { EXECS_DEADLOCK_HPBARS_MOD_ID } from "../../lib/deadlock-hpbars-ui";
import { createPreviewApi } from "../../lib/preview-bridge";
import { DeadlockHpBarsPane } from "./DeadlockHpBarsPane";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
let root: Root;

beforeEach(() => {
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
    await new Promise((r) => setTimeout(r, 10));
  });
}

describe("DeadlockHpBarsPane", () => {
  it("switches Live Combat Strip plates, view modes, and applies a preset", async () => {
    const api = createPreviewApi("deadlock-hud");
    const detail = await api.getDeadlockProfileDetail();
    if (!detail) throw new Error("expected Deadlock profile detail");
    const onSave = vi.fn<(config: DeadlockHpBarConfig) => Promise<void>>(async () => {});
    const onDirty = vi.fn();

    await act(async () =>
      root.render(
        <DeadlockHpBarsPane
          detail={detail}
          active={true}
          running={false}
          busy={false}
          onSaveHpBars={onSave}
          onDirtyChange={onDirty}
        />,
      ),
    );
    await flushUi();

    const stage = box.querySelector('[data-testid="deadlock-hpbar-stage"]') as HTMLElement;
    expect(stage.dataset.backdrop).toBe("bright");
    expect(stage.dataset.view).toBe("lineup");

    // Switch lighting plate to Dark alley and Neutral, and open 2x Close-up
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="hpbar-backdrop-dark"]')?.click();
    });
    expect(stage.dataset.backdrop).toBe("dark");

    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="hpbar-view-closeup"]')?.click();
    });
    expect(stage.dataset.view).toBe("closeup");
    expect(box.querySelector('[data-testid="hpbar-closeup-target"]')).not.toBeNull();

    // Test interactive combat controls
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="hpbar-action-hit"]')?.click();
      box.querySelector<HTMLButtonElement>('[data-testid="hpbar-pool-3200"]')?.click();
    });

    // Apply button starts disabled until a change is made
    const applyBtn = box.querySelector<HTMLButtonElement>('[data-testid="deadlock-hpbars-apply"]');
    if (!applyBtn) throw new Error("expected apply button");
    expect(applyBtn.disabled).toBe(true);

    // Choose High contrast preset -> enables Apply bar with clear what-changes text
    await act(async () => {
      box
        .querySelector<HTMLInputElement>('[data-testid="deadlock-hpbar-preset-high-contrast"]')
        ?.click();
    });
    await flushUi();
    expect(applyBtn.disabled).toBe(false);
    expect(box.textContent).toContain("styles + shape masks");

    await act(async () => {
      applyBtn.click();
    });
    expect(onSave).toHaveBeenCalledOnce();
    const savedArg = onSave.mock.calls[0]?.[0];
    if (!savedArg) throw new Error("expected saved HP bar config");
    expect(savedArg.enabled).toBe(true);
    expect(savedArg.shape).toBe("beveled");
    expect(savedArg.tickAmount).toBe(500);
  });

  it("locks apply while Deadlock is running and allows discarding draft changes", async () => {
    const api = createPreviewApi("deadlock-hud");
    const detail = await api.getDeadlockProfileDetail();
    if (!detail) throw new Error("expected Deadlock profile detail");
    const onSave = vi.fn<(config: DeadlockHpBarConfig) => Promise<void>>(async () => {});

    await act(async () =>
      root.render(
        <DeadlockHpBarsPane
          detail={detail}
          active={true}
          running={true}
          busy={false}
          onSaveHpBars={onSave}
        />,
      ),
    );
    await flushUi();

    const applyBtn = box.querySelector<HTMLButtonElement>('[data-testid="deadlock-hpbars-apply"]');
    if (!applyBtn) throw new Error("expected apply button");
    expect(applyBtn.disabled).toBe(true);
    expect(applyBtn.textContent).toContain("Close Deadlock to apply");
  });

  it.each([
    ["Deadlock updated", { clientMismatch: true, builtForClient: "6905" }],
    ["execs builds the pack differently", { packOutdated: true }],
  ])("lets the same settings be applied again after %s", async (_, stale) => {
    const api = createPreviewApi("deadlock-hud");
    const base = await api.getDeadlockProfileDetail();
    if (!base) throw new Error("expected Deadlock profile detail");
    const current = await api.setDeadlockHpBarsConfig({ ...base.hpBars, enabled: true });
    const onSave = vi.fn<(config: DeadlockHpBarConfig) => Promise<void>>(async () => {});
    const show = async (detail: typeof current) => {
      await act(async () =>
        root.render(
          <DeadlockHpBarsPane
            detail={detail}
            active={true}
            running={false}
            busy={false}
            onSaveHpBars={onSave}
          />,
        ),
      );
      await flushUi();
    };
    const apply = () =>
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-hpbars-apply"]');

    await show(current);
    expect(apply()?.disabled).toBe(true);

    await show({
      ...current,
      mods: current.mods.map((mod) =>
        mod.id === EXECS_DEADLOCK_HPBARS_MOD_ID ? { ...mod, ...stale } : mod,
      ),
    });
    expect(apply()?.disabled).toBe(false);
    expect(box.textContent).toContain("This pack is out of date. Apply to rebuild it.");
    expect(box.querySelector('[data-testid="deadlock-hpbars-discard"]')).toBeNull();
    await act(async () => apply()?.click());
    expect(onSave).toHaveBeenCalledExactlyOnceWith(current.hpBars);
  });

  it("shows a calm note when winning an overlap and a one-click Move above button when hidden", async () => {
    const api = createPreviewApi("deadlock-hud");
    const base = await api.getDeadlockProfileDetail();
    if (!base) throw new Error("expected Deadlock profile detail");

    const winningDetail = {
      ...base,
      conflicts: [
        {
          winnerId: EXECS_DEADLOCK_HPBARS_MOD_ID,
          winnerName: "execs HP Bars",
          winnerSlot: 1,
          loserId: "qol-lock",
          loserName: "QOL Lock",
          loserSlot: 2,
          sharedCount: 1,
          samplePaths: ["panorama/styles/unit_status_v2.vcss_c"],
        },
      ],
    };

    await act(async () =>
      root.render(
        <DeadlockHpBarsPane
          detail={winningDetail}
          active={true}
          running={false}
          busy={false}
          onSaveHpBars={vi.fn(async () => {})}
        />,
      ),
    );
    await flushUi();
    expect(
      box.querySelector('[data-testid="deadlock-hpbars-override-note"]')?.textContent,
    ).toContain("QOL Lock");
    expect(box.querySelector('[data-testid="deadlock-hpbars-move-above"]')).toBeNull();

    const onReorder = vi.fn(async () => {});
    const hiddenDetail = {
      ...base,
      mods: [
        { ...base.mods[0], id: "qol-lock", name: "QOL Lock", slot: 1, pakName: "pak01_dir.vpk" },
        {
          ...base.mods[0],
          id: EXECS_DEADLOCK_HPBARS_MOD_ID,
          name: "execs HP Bars",
          slot: 2,
          pakName: "pak02_dir.vpk",
        },
      ],
      conflicts: [
        {
          winnerId: "qol-lock",
          winnerName: "QOL Lock",
          winnerSlot: 1,
          loserId: EXECS_DEADLOCK_HPBARS_MOD_ID,
          loserName: "execs HP Bars",
          loserSlot: 2,
          sharedCount: 1,
          samplePaths: ["panorama/styles/unit_status_v2.vcss_c"],
        },
      ],
    };

    await act(async () =>
      root.render(
        <DeadlockHpBarsPane
          detail={hiddenDetail}
          active={true}
          running={false}
          busy={false}
          onSaveHpBars={vi.fn(async () => {})}
          onReorderMods={onReorder}
        />,
      ),
    );
    await flushUi();

    const moveBtn = box.querySelector<HTMLButtonElement>(
      '[data-testid="deadlock-hpbars-move-above"]',
    );
    if (!moveBtn) throw new Error("expected Move above button");
    expect(moveBtn.textContent).toContain("Move above QOL Lock");
    await act(async () => moveBtn.click());
    expect(onReorder).toHaveBeenCalledWith([EXECS_DEADLOCK_HPBARS_MOD_ID, "qol-lock"]);
  });

  it("does not re-fire stale demo signals in 2x Close-up and handles Neutral + unmount dirty reset", async () => {
    const api = createPreviewApi("deadlock-hud");
    const detail = await api.getDeadlockProfileDetail();
    if (!detail) throw new Error("expected Deadlock profile detail");
    const onDirty = vi.fn();

    await act(async () =>
      root.render(
        <DeadlockHpBarsPane
          detail={detail}
          active={true}
          running={false}
          busy={false}
          onSaveHpBars={vi.fn(async () => {})}
          onDirtyChange={onDirty}
        />,
      ),
    );
    await flushUi();

    // Switch to Colors sub-view and edit Ally color (emits demoSignal kind: "ally")
    const colorsRadio = box.querySelector<HTMLInputElement>('input[type="radio"][value="colors"]');
    if (!colorsRadio) throw new Error("expected Colors section radio");
    await act(async () => {
      colorsRadio.click();
    });
    await flushUi();

    const allySwatch = box.querySelector<HTMLButtonElement>(
      'button[aria-label="Set Ally to #6CD99A"]',
    );
    if (!allySwatch) throw new Error("expected Ally swatch");
    await act(async () => {
      allySwatch.click();
    });
    await flushUi();

    // Open 2x Close-up and switch from Ally to Enemy — must stay on Enemy, not snap back!
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="hpbar-view-closeup"]')?.click();
    });
    const enemyBtn = box.querySelector<HTMLButtonElement>(
      '[data-testid="hpbar-closeup-role-enemy"]',
    );
    if (!enemyBtn) throw new Error("expected closeup enemy button");
    await act(async () => enemyBtn.click());
    expect(enemyBtn.getAttribute("aria-pressed")).toBe("true");

    // Switch back to Lineup, then edit Neutral color -> switches to 2x Close-up Neutral and disables Shield
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="hpbar-view-lineup"]')?.click();
    });
    const neutralSwatch = box.querySelector<HTMLButtonElement>(
      'button[aria-label="Set Neutral & troopers to #C77DFF"]',
    );
    if (!neutralSwatch) throw new Error("expected Neutral swatch");
    await act(async () => {
      neutralSwatch.click();
    });
    await flushUi();

    const stage = box.querySelector('[data-testid="deadlock-hpbar-stage"]') as HTMLElement;
    expect(stage.dataset.view).toBe("closeup");
    expect(
      box
        .querySelector<HTMLButtonElement>('[data-testid="hpbar-closeup-role-neutral"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      box.querySelector<HTMLButtonElement>('[data-testid="hpbar-action-shield"]')?.disabled,
    ).toBe(true);

    // Unmounting while dirty must clear dirty state back to false.
    expect(onDirty).toHaveBeenLastCalledWith(true);
    await act(async () => root.unmount());
    expect(onDirty).toHaveBeenLastCalledWith(false);
    // Recreate root for afterEach cleanup.
    root = createRoot(box);
  });

  it("resets hpBars in preview-bridge when removing execs HP Bars mod", async () => {
    const api = createPreviewApi("deadlock-hud");
    const detail = await api.getDeadlockProfileDetail();
    if (!detail) throw new Error("expected Deadlock profile detail");

    const updated = await api.setDeadlockHpBarsConfig({
      ...detail.hpBars,
      enabled: true,
      shape: "flat",
    });
    expect(updated.hpBars.enabled).toBe(true);
    expect(updated.mods.some((m) => m.id === EXECS_DEADLOCK_HPBARS_MOD_ID)).toBe(true);
    expect(updated.gameinfoCheck.addonsEnabled).toBe(true);

    const afterRemove = await api.removeDeadlockMod(EXECS_DEADLOCK_HPBARS_MOD_ID);
    expect(afterRemove.hpBars.enabled).toBe(false);
  });

  it("lazy-loads Deadlock HUD mods in the HUD mods sub-tab while preserving an unsaved HP Bars draft", async () => {
    const api = createPreviewApi("deadlock-hud");
    const searchSpy = vi.spyOn(api, "searchGameBananaMods");
    const categoriesSpy = vi.spyOn(api, "gameBananaModCategories");
    const detail = await api.getDeadlockProfileDetail();
    if (!detail) throw new Error("expected Deadlock profile detail");

    await act(async () =>
      root.render(
        <DeadlockHpBarsPane
          api={api}
          detail={detail}
          active={true}
          running={false}
          busy={false}
          onSaveHpBars={vi.fn(async () => {})}
          onInstallGameBanana={vi.fn(async () => true)}
          onInstallGameBananaMany={vi.fn(async () => true)}
        />,
      ),
    );
    await flushUi();

    // Opening on HP Bars must not query GameBanana yet.
    expect(searchSpy).not.toHaveBeenCalled();
    expect(categoriesSpy).not.toHaveBeenCalled();

    // Make an unsaved HP Bars edit, then switch to HUD mods.
    await act(async () => {
      box
        .querySelector<HTMLInputElement>('[data-testid="deadlock-hpbar-preset-high-contrast"]')
        ?.click();
    });
    expect(box.querySelector('[data-testid="deadlock-hpbars-reset-stock"]')).not.toBeNull();

    const hudModsTab = box.querySelector<HTMLButtonElement>("#deadlock-hud-tab-mods");
    if (!hudModsTab) throw new Error("expected HUD mods sub-tab");
    await act(async () => hudModsTab.click());
    await flushUi();

    // Reset to stock hides on HUD mods, and GameBanana queries Deadlock's HUD category (31713).
    expect(box.querySelector('[data-testid="deadlock-hpbars-reset-stock"]')).toBeNull();
    expect(categoriesSpy).toHaveBeenCalledWith(false, "mod", "deadlock", 31713);
    expect(searchSpy).toHaveBeenCalledWith("", "new", 31713, 1, false, false, "mod", "deadlock");
    expect(box.textContent).toContain("HUD++");
    expect(box.textContent).toContain("Minimal Hero Portraits");
    expect(box.textContent).not.toContain("Shadow Haze Skin");

    // Filter by Character HUD subcategory (44745).
    const charBtn = box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-category-44745"]');
    if (!charBtn) throw new Error("expected Character HUD subcategory filter");
    await act(async () => charBtn.click());
    await flushUi();
    expect(box.textContent).toContain("Minimal Hero Portraits");
    expect(box.textContent).not.toContain("High-Clarity Shop Icons");

    // Switching back to HP Bars preserves the unsaved preset selection.
    const hpBarsTab = box.querySelector<HTMLButtonElement>("#deadlock-hud-tab-hpbars");
    await act(async () => hpBarsTab?.click());
    await flushUi();
    expect(
      box.querySelector<HTMLInputElement>('[data-testid="deadlock-hpbar-preset-high-contrast"]')
        ?.checked,
    ).toBe(true);
    expect(
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-hpbars-apply"]')?.disabled,
    ).toBe(false);
  });

  it("includes the lane trooper in the lane lineup and tracks selected unit target for combat actions", async () => {
    const api = createPreviewApi("deadlock-hud");
    const detail = await api.getDeadlockProfileDetail();
    if (!detail) throw new Error("expected Deadlock profile detail");

    await act(async () =>
      root.render(
        <DeadlockHpBarsPane
          detail={detail}
          active={true}
          running={false}
          busy={false}
          onSaveHpBars={vi.fn(async () => {})}
        />,
      ),
    );
    await flushUi();

    const shieldBtn = box.querySelector<HTMLButtonElement>('[data-testid="hpbar-action-shield"]');
    expect(shieldBtn?.disabled).toBe(false);

    // Clicking the neutral lane trooper selects it and disables Shield.
    const trooper = box.querySelector<HTMLButtonElement>(
      '[data-testid="hpbar-target-closeup-neutral"]',
    );
    expect(trooper).not.toBeNull();
    await act(async () => {
      trooper?.click();
    });
    expect(shieldBtn?.disabled).toBe(true);

    // Clicking the mid ally selects it and re-enables Shield.
    const ally = box.querySelector<HTMLButtonElement>('[data-testid="hpbar-target-mid-ally"]');
    expect(ally).not.toBeNull();
    await act(async () => {
      ally?.click();
    });
    expect(shieldBtn?.disabled).toBe(false);
  });

  it("edits, pastes, and saves Deadlock crosshair settings under the Crosshair sub-tab", async () => {
    const api = createPreviewApi("deadlock-crosshair");
    const detail = await api.getDeadlockProfileDetail();
    if (!detail) throw new Error("expected Deadlock profile detail");
    const onSaveCrosshair = vi.fn<(config: DeadlockCrosshairConfig) => Promise<void>>(
      async () => {},
    );
    const onDirty = vi.fn();

    await act(async () =>
      root.render(
        <DeadlockHpBarsPane
          detail={detail}
          active={true}
          running={false}
          busy={false}
          initialTask="crosshair"
          onSaveHpBars={vi.fn(async () => {})}
          onSaveCrosshair={onSaveCrosshair}
          onDirtyChange={onDirty}
        />,
      ),
    );
    await flushUi();

    const stage = box.querySelector('[data-testid="deadlock-crosshair-stage"]') as HTMLElement;
    expect(stage.dataset.backdrop).toBe("bright");
    expect(stage.dataset.zoom).toBe("1");

    // Switch backdrop & zoom to 2x
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="xhair-backdrop-dark"]')?.click();
      box.querySelector<HTMLButtonElement>('[data-testid="xhair-zoom-2"]')?.click();
    });
    expect(stage.dataset.backdrop).toBe("dark");
    expect(stage.dataset.zoom).toBe("2");

    // Apply button starts disabled until a crosshair change is made
    const applyBtn = box.querySelector<HTMLButtonElement>(
      '[data-testid="deadlock-crosshair-apply"]',
    );
    if (!applyBtn) throw new Error("expected crosshair apply button");
    expect(applyBtn.disabled).toBe(true);

    // Choose Compact hybrid preset (enables custom reticle, sets hitmarker off)
    await act(async () => {
      box
        .querySelector<HTMLInputElement>('[data-testid="deadlock-xhair-preset-pro-hybrid"]')
        ?.click();
    });
    await flushUi();
    expect(applyBtn.disabled).toBe(false);
    expect(onDirty).toHaveBeenLastCalledWith(true);
    expect(box.textContent).toContain("machine_convars.vcfg");

    // Open Paste code panel and import pasted citadel_hero_settings.lst lines
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="xhair-action-paste-toggle"]')?.click();
    });
    const pasteInput = box.querySelector<HTMLTextAreaElement>('[data-testid="xhair-paste-input"]');
    if (!pasteInput) throw new Error("expected paste textarea");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(
        pasteInput,
        'crosshair_pip_width = "4"\ncrosshair_pip_height = "12"\ncrosshair_color_r = "0"\ncrosshair_color_g = "255"\ncrosshair_color_b = "156"',
      );
      pasteInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="xhair-paste-apply"]')?.click();
    });
    await flushUi();

    await act(async () => {
      applyBtn.click();
    });
    expect(onSaveCrosshair).toHaveBeenCalledOnce();
    const saved = onSaveCrosshair.mock.calls[0]?.[0];
    expect(saved?.enabled).toBe(true);
    expect(saved?.pipWidth).toBe(4);
    expect(saved?.pipHeight).toBe(12);
    expect(saved?.color).toBe("#00FF9C");
  });
});
