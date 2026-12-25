// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeadlockBindsConfig, DeadlockProfileDetail } from "../../lib/bridge";
import { emptyDeadlockBindsConfig } from "../../lib/deadlock-binds-ui";
import { createPreviewApi } from "../../lib/preview-bridge";
import { DeadlockBindsPane } from "./DeadlockBindsPane";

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
  binds: DeadlockBindsConfig = emptyDeadlockBindsConfig(),
): Promise<DeadlockProfileDetail> {
  return createPreviewApi("deadlock-binds").setDeadlockBindsConfig(binds);
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("DeadlockBindsPane", () => {
  it("shows a console bind made in the game when the profile has no binds", async () => {
    const detail = await makeDetail();
    // The app leaves empty maps out of what it sends.
    detail.binds = {};
    detail.bindsStatus.live = { consoleBinds: { F8: "disconnect" } };
    await act(async () =>
      root.render(
        <DeadlockBindsPane
          detail={detail}
          active
          running={false}
          busy={false}
          onSaveBinds={vi.fn(async () => {})}
        />,
      ),
    );
    expect(box.textContent).toContain("disconnect");
  });

  it("keeps unsaved binds when another save refreshes the profile", async () => {
    const detail = await makeDetail({
      actions: { DownDash: { key: "K" }, AbilityMelee: { key: "Q" } },
      consoleBinds: {},
    });
    const render = (next: DeadlockProfileDetail) =>
      act(async () =>
        root.render(
          <DeadlockBindsPane
            detail={next}
            active
            running={false}
            busy={false}
            onSaveBinds={vi.fn(async () => {})}
          />,
        ),
      );
    const primary = () =>
      box.querySelector('[data-testid="deadlock-bind-primary-DownDash"]')?.textContent;
    const record = async (code: string, key: string) => {
      await act(async () => {
        box
          .querySelector<HTMLButtonElement>('[data-testid="deadlock-bind-primary-DownDash"]')
          ?.click();
      });
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true }));
      });
    };

    await render(detail);
    await record("KeyL", "l");
    expect(primary()).toContain("L");

    await render(structuredClone(detail));
    expect(primary()).toContain("L");

    await render({
      ...structuredClone(detail),
      binds: { actions: { AbilityMelee: { key: "U" } }, consoleBinds: {} },
    });
    expect(primary()).toContain("L");

    await render({
      ...structuredClone(detail),
      binds: {
        actions: { AbilityMelee: { key: "Q" }, DownDash: { key: "L" } },
        consoleBinds: {},
      },
    });
    expect(box.querySelector('[data-testid="deadlock-binds-apply"]')).toBeNull();

    await record("KeyM", "m");
    await render({ ...structuredClone(detail), id: "another-profile" });
    expect(primary()).toContain("K");
  });

  it("records a primary keybind with modifier chord and saves overrides", async () => {
    const detail = await makeDetail();
    const onSave = vi.fn<(config: DeadlockBindsConfig) => Promise<void>>(async () => {});
    const onDirty = vi.fn();

    await act(async () =>
      root.render(
        <DeadlockBindsPane
          detail={detail}
          active
          running={false}
          busy={false}
          onSaveBinds={onSave}
          onDirtyChange={onDirty}
        />,
      ),
    );

    await act(async () => {
      box
        .querySelector<HTMLButtonElement>('[data-testid="deadlock-bind-primary-DownDash"]')
        ?.click();
    });
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", code: "KeyK", shiftKey: true, bubbles: true }),
      );
    });

    expect(onDirty).toHaveBeenLastCalledWith(true);
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-binds-apply"]')?.click();
    });

    expect(onSave).toHaveBeenCalledWith({
      actions: {
        DownDash: { key: "K", modifier: "SHIFT" },
      },
      consoleBinds: {},
    });
  });

  it("shows a conflict confirmation when binding an already-used key and lets user confirm", async () => {
    const detail = await makeDetail();
    const onSave = vi.fn<(config: DeadlockBindsConfig) => Promise<void>>(async () => {});

    await act(async () =>
      root.render(
        <DeadlockBindsPane
          detail={detail}
          active
          running={false}
          busy={false}
          onSaveBinds={onSave}
        />,
      ),
    );

    // Record 'R' on Ability1 (conflicts with Reload).
    await act(async () => {
      box
        .querySelector<HTMLButtonElement>('[data-testid="deadlock-bind-primary-Ability1"]')
        ?.click();
    });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "r", code: "KeyR", bubbles: true }));
    });

    expect(box.querySelector('[data-testid="deadlock-bind-conflict-Ability1"]')).not.toBeNull();
    await act(async () => {
      box
        .querySelector<HTMLButtonElement>('[data-testid="deadlock-bind-conflict-use-Ability1"]')
        ?.click();
    });
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-binds-apply"]')?.click();
    });

    expect(onSave).toHaveBeenCalledWith({
      actions: { Ability1: { key: "R" } },
      consoleBinds: {},
    });
  });

  it("records a custom console bind and supports Reset all", async () => {
    const detail = await makeDetail();
    const onSave = vi.fn<(config: DeadlockBindsConfig) => Promise<void>>(async () => {});

    await act(async () =>
      root.render(
        <DeadlockBindsPane
          detail={detail}
          active
          running={false}
          busy={false}
          onSaveBinds={onSave}
        />,
      ),
    );

    const cmdInput = box.querySelector<HTMLInputElement>(
      '[data-testid="deadlock-bind-custom-command"]',
    );
    if (!cmdInput) throw new Error("missing custom command input");
    await act(async () => {
      setInputValue(cmdInput, "disconnect");
    });
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-bind-custom-record"]')?.click();
    });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "F8", code: "F8", bubbles: true }));
    });
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-binds-apply"]')?.click();
    });

    expect(onSave).toHaveBeenCalledWith({
      actions: {},
      consoleBinds: { F8: "disconnect" },
    });
  });

  it("checks a custom bind's key and explains keys it cannot use", async () => {
    const detail = await makeDetail();
    const onSave = vi.fn<(config: DeadlockBindsConfig) => Promise<void>>(async () => {});
    await act(async () =>
      root.render(
        <DeadlockBindsPane
          detail={detail}
          active
          running={false}
          busy={false}
          onSaveBinds={onSave}
        />,
      ),
    );
    const click = (id: string) =>
      act(async () => box.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)?.click());
    const press = (key: string, code: string) =>
      act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true }));
      });
    const cmdInput = box.querySelector<HTMLInputElement>(
      '[data-testid="deadlock-bind-custom-command"]',
    );
    if (!cmdInput) throw new Error("missing custom command input");
    await act(async () => setInputValue(cmdInput, "disconnect"));

    await click("deadlock-bind-custom-record");
    const status = box.querySelector('[role="status"]');
    expect(status?.textContent).toBe("Press a key (Esc cancels)");
    await press("MediaPlayPause", "MediaPlayPause");
    expect(status?.textContent).toBe("That key cannot be bound in Deadlock.");
    expect(cmdInput.parentElement?.textContent).toContain("That key cannot be bound in Deadlock.");

    await press("r", "KeyR");
    expect(status?.textContent).toBe("");
    expect(
      box.querySelector('[data-testid="deadlock-bind-custom-conflict"]')?.textContent,
    ).toContain("is already bound to Reload");
    expect(box.querySelector('[data-testid="deadlock-binds-apply"]')).toBeNull();

    await click("deadlock-bind-custom-conflict-use");
    await click("deadlock-binds-apply");
    expect(onSave).toHaveBeenCalledWith({ actions: {}, consoleBinds: { R: "disconnect" } });

    await act(async () => setInputValue(cmdInput, "toggleconsole"));
    await click("deadlock-bind-custom-record");
    await press("r", "KeyR");
    expect(
      box.querySelector('[data-testid="deadlock-bind-custom-conflict"]')?.textContent,
    ).toContain("disconnect");
  });

  it("names the action on every key button", async () => {
    const detail = await makeDetail();
    await act(async () =>
      root.render(
        <DeadlockBindsPane
          detail={detail}
          active
          running={false}
          busy={false}
          onSaveBinds={vi.fn(async () => {})}
        />,
      ),
    );
    const label = (id: string) =>
      box.querySelector(`[data-testid="${id}"]`)?.getAttribute("aria-label");
    expect(label("deadlock-bind-primary-Reload")).toBe("Reload key: R");
    expect(label("deadlock-bind-secondary-Reload")).toBe("Add secondary key for Reload");
  });
});
