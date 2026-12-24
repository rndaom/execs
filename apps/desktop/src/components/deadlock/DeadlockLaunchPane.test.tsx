// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTOSAVE_DELAY_MS } from "../../hooks/useAutosave";
import type { DeadlockProfileDetail } from "../../lib/bridge";
import { createPreviewApi } from "../../lib/preview-bridge";
import { DeadlockLaunchPane } from "./DeadlockLaunchPane";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
});

function field() {
  const input = box.querySelector<HTMLTextAreaElement>('[data-testid="deadlock-launch-input"]');
  if (!input) throw new Error("expected the launch field");
  return input;
}

async function type(value: string) {
  await act(async () => {
    const input = field();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("DeadlockLaunchPane", () => {
  async function mount() {
    const base = await createPreviewApi("deadlock-launch").getDeadlockProfileDetail();
    if (!base) throw new Error("expected a preview profile");
    const saves: { options: string; finish: (kept: string) => Promise<void> }[] = [];
    let setBusy: (busy: boolean) => void = () => {};

    function Host() {
      const [detail, setDetail] = useState<DeadlockProfileDetail>({
        ...base,
        launchOptions: "-novid",
      } as DeadlockProfileDetail);
      const [busy, setHostBusy] = useState(false);
      setBusy = setHostBusy;
      return (
        <DeadlockLaunchPane
          detail={detail}
          active
          launchSync={null}
          running={false}
          busy={busy}
          onSaveLaunchOptions={(options) => {
            setHostBusy(true);
            return new Promise((resolve) => {
              saves.push({
                options,
                finish: async (kept) => {
                  await act(async () => {
                    setDetail((current) => ({ ...current, launchOptions: kept }));
                    setHostBusy(false);
                    resolve(true);
                  });
                },
              });
            });
          }}
          onAdoptSteamLaunchOptions={async () => true}
        />
      );
    }
    await act(async () => root.render(<Host />));
    return { saves, setBusy: (busy: boolean) => act(async () => setBusy(busy)) };
  }

  const elapse = () => act(async () => vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS));

  it("stays editable while it autosaves and keeps what was typed meanwhile", async () => {
    const { saves } = await mount();
    field().focus();
    await type("-novid -con");
    await elapse();
    expect(saves.map((save) => save.options)).toEqual(["-novid -con"]);
    expect(field().disabled).toBe(false);
    expect(document.activeElement).toBe(field());

    await type("-novid -console");
    await saves[0].finish("-novid -con");
    expect(field().value).toBe("-novid -console");

    await elapse();
    expect(saves.map((save) => save.options)).toEqual(["-novid -con", "-novid -console"]);
  });

  it("shows the saved text once unsafe options have been stripped", async () => {
    const { saves } = await mount();
    await type("-novid +exec_unsafe");
    await elapse();
    await saves[0].finish("-novid");
    expect(field().value).toBe("-novid");
  });

  it("locks while something else is being written", async () => {
    const { setBusy } = await mount();
    await setBusy(true);
    expect(field().disabled).toBe(true);
  });
});
