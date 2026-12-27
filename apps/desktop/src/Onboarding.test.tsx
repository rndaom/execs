// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FindTf2 } from "./components/FindTf2";
import { FirstRunExisting } from "./FirstRunExisting";
import { COMFIG_PRESETS } from "./lib/comfig-catalog";
import { OFFICIAL_ADDON_DETAILS } from "./lib/comfig-ui";
import { OFFICIAL_ADDONS } from "./lib/first-run-ui";
import { SetupWizard } from "./SetupWizard";

const status = vi.hoisted(() => ({
  running: false,
  busy: false,
  error: null as string | null,
  dismissError: () => {},
}));
vi.mock("./hooks/useAppStatus", () => ({ useAppStatus: () => status }));

let root: Root;
let host: HTMLDivElement;
const installPath = "G:/SteamLibrary/steamapps/common/Team Fortress 2";

beforeEach(() => {
  status.running = false;
  status.busy = false;
  status.error = null;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function button(label: string): HTMLButtonElement {
  const found = [...host.querySelectorAll("button")].find(
    (node) => node.textContent?.trim() === label,
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

function row(name: string): HTMLButtonElement {
  const found = [...host.querySelectorAll<HTMLButtonElement>(".panel-row")].find(
    (node) => node.querySelector("b")?.textContent === name,
  );
  if (!found) throw new Error(`Missing row: ${name}`);
  return found;
}

function addon(name: string): HTMLButtonElement {
  const found = [...host.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find(
    (node) => node.textContent === name,
  );
  if (!found) throw new Error(`Missing switch: ${name}`);
  return found;
}

function folder(): HTMLButtonElement | null {
  return host.querySelector<HTMLButtonElement>('[data-testid="finder-folders"] button');
}

async function submit(selector: string) {
  const form = host.querySelector<HTMLFormElement>(selector);
  if (!form) throw new Error(`Missing form: ${selector}`);
  await act(async () =>
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
}

function wizardProps(
  overrides: Partial<ComponentProps<typeof SetupWizard>> = {},
): ComponentProps<typeof SetupWizard> {
  return {
    draftName: "Main",
    preset: "medium",
    addons: [],
    onDraftName: vi.fn(),
    onPreset: vi.fn(),
    onToggleAddon: vi.fn(),
    onApply: vi.fn(),
    ...overrides,
  };
}

describe("Onboarding", () => {
  it("selects a full install path without confirming it, then requires the explicit confirm action", async () => {
    const props: ComponentProps<typeof FindTf2> = {
      installs: [{ path: installPath }],
      scanning: false,
      busy: false,
      selected: null,
      onSelect: vi.fn(),
      onBrowse: vi.fn(),
      onConfirm: vi.fn(),
    };
    await act(async () => root.render(<FindTf2 {...props} />));
    expect(props.onConfirm).not.toHaveBeenCalled();
    expect(host.textContent).toContain(installPath);
    expect(host.querySelector("h1")?.textContent).toBe("Find TF2");
    await act(async () => folder()?.click());
    expect(props.onSelect).toHaveBeenCalledWith(installPath);
    expect(props.onConfirm).not.toHaveBeenCalled();
    expect(button("Use this folder").disabled).toBe(true);

    await act(async () => root.render(<FindTf2 {...props} selected={installPath} />));
    await act(async () => button("Use this folder").click());
    expect(props.onConfirm).toHaveBeenCalledTimes(1);
    await act(async () => root.render(<FindTf2 {...props} selected={installPath} busy />));
    await act(async () => {
      button("Use this folder").click();
      button("Choose folder…").click();
      folder()?.click();
    });
    expect(props.onConfirm).toHaveBeenCalledTimes(1);
    expect(props.onSelect).toHaveBeenCalledTimes(1);
    expect(props.onBrowse).not.toHaveBeenCalled();
  });

  it("offers only another folder after an empty scan and prevents confirmation during scanning", async () => {
    const props: ComponentProps<typeof FindTf2> = {
      installs: [],
      scanning: false,
      busy: false,
      selected: null,
      onSelect: vi.fn(),
      onBrowse: vi.fn(),
      onConfirm: vi.fn(),
    };
    await act(async () => root.render(<FindTf2 {...props} />));
    expect(host.textContent).toContain("TF2 wasn't found.");
    await act(async () => button("Choose folder…").click());
    expect(props.onBrowse).toHaveBeenCalledTimes(1);
    expect(() => button("Use this folder")).toThrow();
    await act(async () => root.render(<FindTf2 {...props} scanning selected={installPath} />));
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "Looking in your Steam libraries",
    );
    expect(button("Use this folder").disabled).toBe(true);
  });

  it("names a saved TF2 folder that is missing and looks for it again", async () => {
    const onRetryMissing = vi.fn();
    await act(async () =>
      root.render(
        <FindTf2
          scanning={false}
          installs={[]}
          selected={null}
          busy={false}
          onSelect={vi.fn()}
          onBrowse={vi.fn()}
          onConfirm={vi.fn()}
          missing={installPath}
          onRetryMissing={onRetryMissing}
        />,
      ),
    );
    expect(host.querySelector('[data-testid="finder-missing"]')?.textContent).toContain(
      installPath,
    );
    await act(async () => button("Try again").click());
    expect(onRetryMissing).toHaveBeenCalledOnce();
  });

  it("only captures an existing setup, and refuses invalid or locked form submission", async () => {
    const props: ComponentProps<typeof FirstRunExisting> = {
      path: installPath,
      draftName: "Main",
      reasons: ["Found autoexec.cfg", "Found packs in custom"],
      onDraftName: vi.fn(),
      onSave: vi.fn(),
      onChange: vi.fn(),
    };
    await act(async () => root.render(<FirstRunExisting {...props} />));
    expect(host.textContent).toContain(installPath);
    expect(host.querySelectorAll('[data-testid="first-run-reasons"] li')).toHaveLength(2);
    expect(host.querySelectorAll('input[type="radio"], [role="switch"]')).toHaveLength(0);
    await submit("#first-run-save-form");
    expect(props.onSave).toHaveBeenCalledTimes(1);

    for (const state of [
      { busy: true, running: false, name: "Main" },
      { busy: false, running: true, name: "Main" },
      { busy: false, running: false, name: "  " },
    ]) {
      status.busy = state.busy;
      status.running = state.running;
      await act(async () => root.render(<FirstRunExisting {...props} draftName={state.name} />));
      expect(button("Save profile").disabled).toBe(true);
      await submit("#first-run-save-form");
    }
    expect(props.onSave).toHaveBeenCalledTimes(1);
  });

  it("retains every real preset and addon and only offers a start when there is an active profile", async () => {
    const props = wizardProps({ onStartFrom: vi.fn() });
    await act(async () => root.render(<SetupWizard {...props} />));
    expect(host.querySelector('[data-testid="wizard-start-from"]')).toBeNull();
    expect(
      [...host.querySelectorAll('[data-testid="wizard-presets"] b')].map(
        (node) => node.textContent,
      ),
    ).toEqual(COMFIG_PRESETS.map((preset) => preset.label));
    expect(row("Medium").getAttribute("aria-pressed")).toBe("true");
    await act(async () => row("High").click());
    expect(props.onPreset).toHaveBeenCalledWith("high");
    expect(host.querySelectorAll('[role="switch"]')).toHaveLength(OFFICIAL_ADDONS.length);
    expect(host.textContent).toContain(OFFICIAL_ADDON_DETAILS["transparent-viewmodels"]);
    await act(async () => addon("No tutorial").click());
    expect(props.onToggleAddon).toHaveBeenCalledWith("no-tutorial");

    await act(async () => root.render(<SetupWizard {...props} creating startFrom="current" />));
    expect(row("Active profile").getAttribute("aria-pressed")).toBe("true");
    await act(async () => row("TF2's own").click());
    expect(props.onStartFrom).toHaveBeenCalledWith("fresh");
    expect(button("Create and switch").disabled).toBe(false);
  });

  it("creates another profile without switching when asked", async () => {
    const onCreateOnly = vi.fn(async () => true);
    const props = wizardProps({ creating: true, startFrom: "current", onCreateOnly });
    await act(async () => root.render(<SetupWizard {...props} />));
    await act(async () => button("Create").click());
    expect(onCreateOnly).toHaveBeenCalledOnce();
    expect(props.onApply).not.toHaveBeenCalled();
    // First run has nothing to stay on, so it only creates and applies.
    await act(async () => root.render(<SetupWizard {...wizardProps()} />));
    expect(host.querySelector('[data-testid="wizard-create-only"]')).toBeNull();
  });

  it("leaves New profile with the arrow or Escape, but stays while an error shows", async () => {
    const onCancel = vi.fn();
    const props = wizardProps({ creating: true, startFrom: "current", onCancel });
    const pressEscape = () =>
      act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    await act(async () => root.render(<SetupWizard {...props} />));
    const arrow = host.querySelector<HTMLButtonElement>('[data-testid="page-back"]');
    expect(document.activeElement).toBe(arrow);
    await act(async () => arrow?.click());
    await pressEscape();
    expect(onCancel).toHaveBeenCalledTimes(2);

    status.error = "Could not apply that setup.";
    await act(async () => root.render(<SetupWizard {...props} />));
    await pressEscape();
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not apply");
  });

  it("keeps setup choices live during TF2, but requires an unlocked, named profile to apply", async () => {
    const props = wizardProps();
    status.running = true;
    await act(async () => root.render(<SetupWizard {...props} />));
    expect(host.querySelector<HTMLInputElement>("#wizard-name")?.disabled).toBe(false);
    expect(row("High").disabled).toBe(false);
    const tutorial = addon("No tutorial");
    expect(tutorial.disabled).toBe(false);
    await act(async () => tutorial.click());
    expect(props.onToggleAddon).toHaveBeenCalledWith("no-tutorial");
    await submit("#setup-wizard");
    expect(props.onApply).not.toHaveBeenCalled();

    status.running = false;
    status.busy = true;
    await act(async () => root.render(<SetupWizard {...props} />));
    expect(host.querySelector<HTMLInputElement>("#wizard-name")?.disabled).toBe(true);
    expect(addon("No tutorial").disabled).toBe(true);
    await submit("#setup-wizard");
    status.busy = false;
    await act(async () => root.render(<SetupWizard {...props} draftName="  " />));
    await submit("#setup-wizard");
    expect(props.onApply).not.toHaveBeenCalled();
    await act(async () => root.render(<SetupWizard {...props} />));
    await submit("#setup-wizard");
    expect(props.onApply).toHaveBeenCalledTimes(1);
  });
});
