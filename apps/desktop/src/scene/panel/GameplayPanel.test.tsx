// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cfgLines } from "../../lib/cfg-lines";
import { seedGameplay } from "../../lib/gameplay-ui";
import { TestUndo } from "../undo-test-helpers";
import { useCfgDraft } from "../useCfgDraft";
import { GameplayPanel, gameplayChange } from "./GameplayPanel";
import type { PanelHost } from "./host";

const status = vi.hoisted(() => ({ running: false, busy: false }));
vi.mock("../../hooks/useAppStatus", () => ({ useAppStatus: () => status }));

let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  status.running = false;
  onNumbers.mockClear();
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Given = {
  profileId?: string;
  effective?: Record<string, string>;
  managedText?: string;
  onSave?: (text: string) => Promise<unknown>;
};
const onNumbers = vi.fn();
const copySettings = { review: vi.fn(), copy: vi.fn() };

/** The panel with the draft that Home keeps for it. */
function Gameplay({
  profileId = "profile-a",
  effective = {},
  managedText = "",
  onSave = async () => undefined,
}: Given) {
  const gameplay = useCfgDraft(
    profileId,
    "gameplay",
    seedGameplay(managedText, effective),
    cfgLines(managedText, "gameplay"),
    true,
    async (action) => {
      try {
        return (await action()) !== null;
      } catch {
        return false;
      }
    },
    async (text) => void (await onSave(text)),
    gameplayChange,
  );
  const host = { detail: { id: profileId }, ready: true, gameplay, onNumbers, onBack: vi.fn() };
  return <GameplayPanel host={host as unknown as PanelHost} pane={{ copySettings }} />;
}

const render = (given: Given = {}) =>
  act(async () => root.render(<Gameplay effective={{ sensitivity: "2.3456" }} {...given} />));

function toggle(name: string) {
  const match = [...box.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find(
    (entry) => entry.textContent === name,
  );
  if (!match) throw new Error(`Missing ${name}`);
  return match;
}

function field(name: string) {
  const label = [...box.querySelectorAll("label")].find((entry) =>
    entry.querySelector("span")?.textContent?.startsWith(name),
  );
  const input = label?.querySelector("input");
  if (!input) throw new Error(`Missing ${name}`);
  return input;
}

function button(name: string) {
  const match = [...box.querySelectorAll("button")].find((entry) => entry.textContent === name);
  if (!match) throw new Error(`Missing ${name}`);
  return match;
}

async function type(name: string, value: string) {
  await act(async () => {
    const input = field(name);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Gameplay mouse controls", () => {
  it("shows the profile's exact values and autosaves a typed decimal unrounded", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    await render({ onSave: save });
    expect(field("Sensitivity").value).toBe("2.3456");
    expect(field("Zoomed ratio").value).toBe("1");

    await type("Sensitivity", "1.875");
    await act(async () => vi.advanceTimersByTimeAsync(701));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toContain("\nsensitivity 1.875\n");
    expect(save.mock.calls[0][0]).toContain("\nzoom_sensitivity_ratio 1\n");
  });

  it("keeps an invalid entry visible with a reason and never saves it", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    await render({ onSave: save });
    await type("Zoomed ratio", "0");
    expect(field("Zoomed ratio").value).toBe("0");
    expect(field("Zoomed ratio").getAttribute("aria-invalid")).toBe("true");
    expect(box.textContent).toContain("Use a number above 0. The saved value stays 1.");
    await act(async () => vi.advanceTimersByTimeAsync(701));
    expect(save).not.toHaveBeenCalled();
  });

  it("defers the save while TF2 runs and writes it after the game closes", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    status.running = true;
    await render({ onSave: save });
    await type("Sensitivity", "2.5");
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(save).not.toHaveBeenCalled();
    status.running = false;
    await render({ onSave: save });
    await act(async () => vi.advanceTimersByTimeAsync(701));
    expect(save.mock.calls.at(-1)?.[0]).toContain("\nsensitivity 2.5\n");
  });

  it("replaces typed text with the new profile's value on a switch", async () => {
    await render();
    await type("Sensitivity", "9");
    await render({ profileId: "profile-b", effective: { sensitivity: "4.2" } });
    expect(field("Sensitivity").value).toBe("4.2");
  });
});

describe("World FOV menu range", () => {
  it("shows 75 for a lower authored FOV and preserves it until that slider changes", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    await render({ managedText: "fov_desired 60.125\n", onSave: save });
    expect(field("World FOV").min).toBe("75");
    expect(field("World FOV").max).toBe("90");
    expect(field("World FOV").value).toBe("75");
    expect(box.textContent).toContain("Your cfg sets 60.125°, so TF2 uses 75°.");
    await act(async () => vi.advanceTimersByTimeAsync(701));
    expect(save).not.toHaveBeenCalled();
    await type("Sensitivity", "2.5");
    await act(async () => vi.advanceTimersByTimeAsync(701));
    expect(save.mock.calls.at(-1)?.[0]).toContain("fov_desired 60.125\n");
    await type("World FOV", "80");
    await act(async () => vi.advanceTimersByTimeAsync(701));
    expect(save.mock.calls.at(-1)?.[0]).toContain("fov_desired 80\n");
  });
  it("chooses a usual FOV with one click and marks it", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    await render({ managedText: "fov_desired 90\n", onSave: save });
    expect(button("90° Wide").getAttribute("aria-pressed")).toBe("true");
    await act(async () => button("85°").click());
    expect(button("85°").getAttribute("aria-pressed")).toBe("true");
    await act(async () => vi.advanceTimersByTimeAsync(701));
    expect(save.mock.calls.at(-1)?.[0]).toContain("fov_desired 85\n");
  });
});

describe("Undo for a Gameplay change", () => {
  let steps: TestUndo;
  beforeEach(() => {
    steps = new TestUndo();
  });
  const show = (props: Given) =>
    act(async () =>
      root.render(
        <steps.Provider>
          <Gameplay {...props} />
        </steps.Provider>,
      ),
    );
  const wait = () => act(async () => vi.advanceTimersByTimeAsync(701));

  it("names the change, saves what was there before and leaves no step for it", async () => {
    let text = "fov_desired 90\ncl_autoreload 0\n";
    const onSave = vi.fn(async (next: string) => {
      text = next;
    });
    await show({ managedText: text, onSave });
    await act(async () => button("75° Default").click());
    await wait();
    await show({ managedText: text, onSave });
    expect(steps.label).toBe("World FOV");
    await act(async () => void steps.press());
    await wait();
    await show({ managedText: text, onSave });
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(text).toContain("fov_desired 90\n");
    expect(steps.label).toBeNull();
  });

  it("takes a change back that could not be saved, without writing", async () => {
    const onSave = vi.fn(async () => {
      throw new Error("disk full");
    });
    await show({ managedText: "fov_desired 90\n", onSave });
    await act(async () => button("75° Default").click());
    await wait();
    expect(onSave).toHaveBeenCalledOnce();
    expect(button("75° Default").getAttribute("aria-pressed")).toBe("true");
    await act(async () => void steps.press());
    await wait();
    expect(button("90° Wide").getAttribute("aria-pressed")).toBe("true");
    expect(onSave).toHaveBeenCalledOnce();
    expect(steps.label).toBeNull();
  });
});

describe("Gameplay weapon controls", () => {
  it("keeps weapon drafts live while TF2 runs and preserves alternate modes on unlock", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    const props = {
      effective: { hud_fastswitch: "2", cl_autoreload: "0", viewmodel_fov: "54.12345" },
      onSave: save,
    };
    status.running = true;
    await render(props);
    expect(toggle("Auto reload").disabled).toBe(false);
    expect(toggle("Fast weapon switch").getAttribute("aria-checked")).toBe("true");
    expect(box.textContent).toContain("Your cfg uses mode 2");
    await act(async () => toggle("Auto reload").click());
    expect(toggle("Auto reload").getAttribute("aria-checked")).toBe("true");
    await act(async () => vi.runAllTimersAsync());
    expect(save).not.toHaveBeenCalled();

    status.running = false;
    await render(props);
    await act(async () => Promise.resolve());
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toContain("cl_autoreload 1\n");
    expect(save.mock.calls[0][0]).toContain("hud_fastswitch 2\n");
    expect(save.mock.calls[0][0]).toContain("viewmodel_fov 54.12345\n");
  });

  it("uses standard fast switching only when the player explicitly enables it", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    await render({ effective: { hud_fastswitch: "2" }, onSave: save });
    await act(async () => toggle("Fast weapon switch").click());
    expect(toggle("Fast weapon switch").getAttribute("aria-checked")).toBe("false");
    await act(async () => toggle("Fast weapon switch").click());
    await act(async () => vi.advanceTimersByTimeAsync(700));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toContain("hud_fastswitch 1\n");
  });

  it("shows existing comfort values and autosaves a changed one", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    await render({
      effective: { tf_medigun_autoheal: "1", hud_combattext: "0", hud_combattext_healing: "0" },
      onSave: save,
    });
    expect(toggle("Medigun auto-heal").getAttribute("aria-checked")).toBe("true");
    expect(toggle("Damage numbers").getAttribute("aria-checked")).toBe("false");
    expect(toggle("Healing numbers").getAttribute("aria-checked")).toBe("false");
    expect(box.textContent).toContain("Needs damage numbers.");

    await act(async () => toggle("Damage numbers").click());
    expect(box.textContent).not.toContain("Needs damage numbers.");
    await act(async () => vi.runAllTimersAsync());
    expect(save).toHaveBeenCalledTimes(1);
    const text = save.mock.calls[0][0];
    expect(text).toContain("\ntf_medigun_autoheal 1\n");
    expect(text).toContain("\nhud_combattext 1\n");
    expect(text).toContain("\nhud_combattext_batching 0\n");
    expect(text).toContain("\nhud_combattext_healing 0\n");
  });
});

describe("Numbers over the scene", () => {
  const point = (name: string, type: string) =>
    act(async () => {
      toggle(name)
        .closest(".panel-switch")
        ?.dispatchEvent(new MouseEvent(type, { bubbles: true }));
    });
  const last = () => onNumbers.mock.calls.at(-1)?.[0];

  it("plays what a switch adds while it is pointed at", async () => {
    await render({ managedText: "hud_combattext 0\nhud_combattext_batching 1\n" });
    expect(last()).toBeNull();
    await point("Damage numbers", "pointerover");
    expect(last()).toBe("combined");
    await point("Damage numbers", "pointerout");
    expect(last()).toBeNull();
    await point("Healing numbers", "pointerover");
    expect(last()).toBe("healing");
  });

  it("shows what is left once a switch is used", async () => {
    await render({ managedText: "hud_combattext 1\nhud_combattext_batching 1\n" });
    await act(async () => toggle("Combine damage numbers").click());
    expect(last()).toBe("hits");
    await act(async () => toggle("Damage numbers").click());
    expect(last()).toBeNull();
    await act(async () => toggle("Damage numbers").click());
    expect(last()).toBe("hits");
  });
});

it("copies saved settings from the title's line and waits for an unsaved change", async () => {
  await render();
  const link = button("Copy to profiles…");
  expect(link.closest(".panel-top")?.querySelector("h1")?.textContent).toBe("Gameplay");
  expect(link.disabled).toBe(false);
  await type("Sensitivity", "2.5");
  expect(button("Copy to profiles…").disabled).toBe(true);
});
