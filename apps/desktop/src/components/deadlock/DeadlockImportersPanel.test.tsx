// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPreviewApi } from "../../lib/preview-bridge";
import { DeadlockImportersPanel } from "./DeadlockImportersPanel";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) {
    act(() => root?.unmount());
    root = null;
  }
  container?.remove();
  container = null;
});

function mount(element: React.ReactElement) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(element);
  });
  return container;
}

describe("DeadlockImportersPanel", () => {
  it("detects external mod managers, opens review modal, and applies import", async () => {
    const api = createPreviewApi("deadlock-import");
    const onImported = vi.fn();

    const el = mount(
      <DeadlockImportersPanel
        api={api}
        active
        profileId="dl-main"
        running={false}
        busy={false}
        onImported={onImported}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(
      el.querySelector('[data-testid="deadlock-detected-manager-deadlockModManager"]'),
    ).not.toBeNull();
    expect(el.querySelector('[data-testid="deadlock-detected-manager-grimoire"]')).not.toBeNull();

    const inspectBtn = el.querySelector<HTMLButtonElement>(
      '[data-testid="deadlock-inspect-manager-deadlockModManager"]',
    );
    expect(inspectBtn).not.toBeNull();

    await act(async () => {
      inspectBtn?.click();
    });

    const modal = document.querySelector('[data-testid="deadlock-setup-import-modal"]');
    expect(modal).not.toBeNull();
    expect(modal?.textContent).toContain("Clean Lane HUD");
    expect(modal?.textContent).toContain("Crisp Parry Audio");

    const confirmBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="deadlock-import-confirm"]',
    );
    expect(confirmBtn?.disabled).toBe(false);

    await act(async () => {
      confirmBtn?.click();
    });

    expect(onImported).toHaveBeenCalledTimes(1);
    const result = onImported.mock.calls[0]?.[0];
    expect(result?.detail.name).toBe("DMM Main");
    expect(result?.importedMods).toBe(3);
  });

  it("inspects a portable mp1 share code and shows autoexec commands opt-in", async () => {
    const api = createPreviewApi("deadlock-import");
    const onImported = vi.fn();

    const el = mount(
      <DeadlockImportersPanel
        api={api}
        active
        profileId="dl-main"
        running={false}
        busy={false}
        onImported={onImported}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    const input = el.querySelector<HTMLInputElement>('[data-testid="deadlock-share-code-input"]');
    const form = input?.closest("form");
    expect(input).not.toBeNull();
    expect(form).not.toBeNull();

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "mp1:H4sIAAAAAAAAA");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => {
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    const modal = document.querySelector('[data-testid="deadlock-setup-import-modal"]');
    expect(modal).not.toBeNull();
    expect(modal?.textContent).toContain("Latest upload");
    expect(modal?.textContent).toContain("fps_max 240");

    const cfgCheckbox = document.querySelector<HTMLInputElement>(
      '[data-testid="deadlock-import-cfg-autoexec.cfg"]',
    );
    expect(cfgCheckbox?.checked).toBe(false);
  });

  it("imports into a separate profile without asking about unsaved edits", async () => {
    const api = createPreviewApi("deadlock-import");
    const onImported = vi.fn();
    const onBeforeReplace = vi.fn();
    const el = mount(
      <DeadlockImportersPanel
        api={api}
        active
        profileId="dl-main"
        running={false}
        busy={false}
        onBeforeReplace={onBeforeReplace}
        onImported={onImported}
      />,
    );
    const click = async (testId: string) => {
      await act(async () =>
        document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.click(),
      );
    };
    await act(async () => {
      await Promise.resolve();
    });
    expect(el.textContent).toContain("Deadlock Mod Manager");
    await click("deadlock-inspect-manager-deadlockModManager");

    await click("deadlock-import-confirm");
    expect(onBeforeReplace).toHaveBeenCalledOnce();
    expect(onImported).not.toHaveBeenCalled();

    await act(async () =>
      document
        .querySelector<HTMLElement>('[data-setting="Switch to it afterwards"] [role="switch"]')
        ?.click(),
    );
    await click("deadlock-import-confirm");
    expect(onBeforeReplace).toHaveBeenCalledOnce();
    expect(onImported).toHaveBeenCalledOnce();
  });

  it("shows a failed import inside the open review", async () => {
    const api = createPreviewApi("deadlock-import");
    vi.spyOn(api, "applyDeadlockSetupImport").mockRejectedValue({
      code: "Io",
      message: "Could not download Clean Lane HUD.",
    });
    const onImportFailed = vi.fn();
    const el = mount(
      <DeadlockImportersPanel
        api={api}
        active
        profileId="dl-main"
        running={false}
        busy={false}
        onImported={vi.fn()}
        onImportFailed={onImportFailed}
      />,
    );
    const click = async (testId: string) => {
      await act(async () =>
        document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.click(),
      );
    };
    await act(async () => {
      await Promise.resolve();
    });
    expect(el.textContent).toContain("Deadlock Mod Manager");
    await click("deadlock-inspect-manager-deadlockModManager");
    await click("deadlock-import-confirm");

    const alerts = Array.from(document.querySelectorAll('[role="alert"]')).filter((node) =>
      node.textContent?.includes("Could not download Clean Lane HUD."),
    );
    expect(alerts).toHaveLength(1);
    expect(onImportFailed).toHaveBeenCalledOnce();
    expect(alerts[0].closest('[data-testid="deadlock-setup-import-modal"]')).not.toBeNull();
  });

  it("imports into the profile that was active when it began, or not at all", async () => {
    const api = createPreviewApi("deadlock-import");
    const apply = vi.spyOn(api, "applyDeadlockSetupImport");
    const panel = (profileId: string) => (
      <DeadlockImportersPanel
        api={api}
        active
        profileId={profileId}
        running={false}
        busy={false}
        onImported={vi.fn()}
      />
    );
    mount(panel("dl-main"));
    const click = (testId: string) =>
      act(async () => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.click());
    await act(async () => {
      await Promise.resolve();
    });
    await click("deadlock-inspect-manager-deadlockModManager");
    await act(async () => root?.render(panel("dl-vanilla")));
    await click("deadlock-import-confirm");
    expect(apply.mock.calls[0]?.[1]).toBe("dl-main");
  });
});
