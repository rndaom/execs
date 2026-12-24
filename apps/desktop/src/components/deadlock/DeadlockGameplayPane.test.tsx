// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeadlockGameplayConfig, DeadlockProfileDetail } from "../../lib/bridge";
import { createPreviewApi } from "../../lib/preview-bridge";
import { DeadlockGameplayPane } from "./DeadlockGameplayPane";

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

async function makeDetail(
  gameplay: DeadlockGameplayConfig = {},
  live: DeadlockGameplayConfig = {
    mouseSensitivity: 1.4,
    cameraFov: 95,
    damageTextMode: 1,
    telemetryFpsShow: 2,
  },
): Promise<DeadlockProfileDetail> {
  const api = createPreviewApi("deadlock-gameplay");
  const base = await api.getDeadlockProfileDetail();
  if (!base) throw new Error("expected preview Deadlock profile detail");
  return {
    ...base,
    gameplay,
    gameplayStatus: {
      ...base.gameplayStatus,
      managedCount: Object.keys(gameplay).length,
      hasBaselineBackup: Object.keys(gameplay).length > 0,
      live,
    },
  };
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("DeadlockGameplayPane", () => {
  it("keeps unsaved settings when another save refreshes the profile", async () => {
    const detail = await makeDetail({ cameraFov: 90 });
    const render = (next: DeadlockProfileDetail) =>
      act(async () =>
        root.render(
          <DeadlockGameplayPane
            detail={next}
            active
            running={false}
            busy={false}
            onSaveGameplay={vi.fn(async () => {})}
          />,
        ),
      );
    const apply = () => box.querySelector('[data-testid="deadlock-gameplay-apply"]');

    await render(detail);
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-gameplay-fov-100"]')?.click();
    });
    expect(apply()).not.toBeNull();

    await render(structuredClone(detail));
    expect(apply()).not.toBeNull();

    await render({ ...structuredClone(detail), gameplay: { cameraFov: 85 } });
    expect(apply()).not.toBeNull();

    await render({ ...structuredClone(detail), gameplay: { cameraFov: 100 } });
    expect(apply()).toBeNull();

    await act(async () => {
      box
        .querySelector<HTMLButtonElement>('[data-testid="deadlock-gameplay-speedometer"]')
        ?.click();
    });
    expect(apply()).not.toBeNull();
    await render({ ...structuredClone(detail), id: "another-profile" });
    expect(apply()).toBeNull();
  });

  it("displays live Deadlock values when no profile overrides are set", async () => {
    const detail = await makeDetail();
    await act(async () =>
      root.render(
        <DeadlockGameplayPane
          detail={detail}
          active
          running={false}
          busy={false}
          onSaveGameplay={vi.fn(async () => {})}
        />,
      ),
    );

    const sens = box.querySelector<HTMLInputElement>(
      '[data-testid="deadlock-gameplay-sensitivity"]',
    );
    expect(sens?.value).toBe("1.4");
    expect(box.querySelector('[data-testid="deadlock-gameplay-apply"]')).toBeNull();
  });

  it("edits sensitivity, FOV, and switches, then applies only managed overrides", async () => {
    const detail = await makeDetail();
    const onSave = vi.fn<(config: DeadlockGameplayConfig) => Promise<void>>(async () => {});
    const onDirty = vi.fn();

    await act(async () =>
      root.render(
        <DeadlockGameplayPane
          detail={detail}
          active
          running={false}
          busy={false}
          onSaveGameplay={onSave}
          onDirtyChange={onDirty}
        />,
      ),
    );

    const sens = box.querySelector<HTMLInputElement>(
      '[data-testid="deadlock-gameplay-sensitivity"]',
    );
    if (!sens) throw new Error("missing sensitivity input");
    await act(async () => {
      sens.focus();
      setInputValue(sens, "1.85");
      sens.blur();
    });
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-gameplay-fov-100"]')?.click();
      box
        .querySelector<HTMLButtonElement>('[data-testid="deadlock-gameplay-speedometer"]')
        ?.click();
    });

    expect(onDirty).toHaveBeenLastCalledWith(true);
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-gameplay-apply"]')?.click();
    });

    expect(onSave).toHaveBeenCalledWith({
      mouseSensitivity: 1.85,
      cameraFov: 100,
      speedometerEnabled: true,
    });
  });

  it("supports resetting all managed gameplay settings back to Deadlock defaults", async () => {
    const detail = await makeDetail({ mouseSensitivity: 2.0, cameraFov: 105 });
    const onSave = vi.fn<(config: DeadlockGameplayConfig) => Promise<void>>(async () => {});

    await act(async () =>
      root.render(
        <DeadlockGameplayPane
          detail={detail}
          active
          running={false}
          busy={false}
          onSaveGameplay={onSave}
        />,
      ),
    );

    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-gameplay-reset-all"]')?.click();
    });
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-gameplay-apply"]')?.click();
    });

    expect(onSave).toHaveBeenCalledWith({});
  });

  it("adds no override when a number field is only focused", async () => {
    const detail = await makeDetail();
    await act(async () =>
      root.render(
        <DeadlockGameplayPane
          detail={detail}
          active
          running={false}
          busy={false}
          onSaveGameplay={vi.fn(async () => {})}
        />,
      ),
    );
    const fields = box.querySelectorAll<HTMLInputElement>('input[inputmode="decimal"]');
    expect(fields.length).toBeGreaterThan(2);
    for (const field of fields) {
      await act(async () => field.focus());
      await act(async () => field.blur());
    }
    expect(box.querySelector('[data-testid="deadlock-gameplay-apply"]')).toBeNull();
  });
});
