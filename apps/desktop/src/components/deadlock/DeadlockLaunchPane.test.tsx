// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTOSAVE_DELAY_MS } from "../../hooks/useAutosave";
import type { DeadlockLaunchSyncStatus, DeadlockProfileDetail } from "../../lib/bridge";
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
  const input = box.querySelector<HTMLTextAreaElement>('[data-testid="launch-options"]');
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
  const adopt = vi.fn(async () => true);
  const refresh = vi.fn(async () => {});
  beforeEach(() => {
    adopt.mockClear();
    refresh.mockClear();
  });

  async function mount(launchSync: DeadlockLaunchSyncStatus | null = null) {
    const base = await createPreviewApi("deadlock-launch").getDeadlockProfileDetail();
    if (!base) throw new Error("expected a preview profile");
    const saves: { options: string; steam: boolean; finish: (kept: string) => Promise<void> }[] =
      [];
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
          launchSync={launchSync}
          running={false}
          busy={busy}
          onSaveLaunchOptions={(options, steam) => {
            setHostBusy(true);
            return new Promise((resolve) => {
              saves.push({
                options,
                steam,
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
          onAdoptSteamLaunchOptions={adopt}
          onRefreshLaunchSync={refresh}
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

  const at = (id: string) => box.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
  const steam = (more: Partial<DeadlockLaunchSyncStatus>): DeadlockLaunchSyncStatus => ({
    profileOptions: "-novid",
    steamOptions: "-high",
    inSync: false,
    steamRunning: false,
    ...more,
  });

  it("offers Deadlock's options and warns only about what Deadlock's saves remove", async () => {
    await mount();
    await act(async () => at("launch-add-open")?.click());
    const offered = [...(at("launch-catalog")?.querySelectorAll(".panel-row b") ?? [])].map(
      (name) => name.textContent,
    );
    expect(offered).toContain("High CPU priority");
    expect(offered).not.toContain("Skip intro video");
    expect(offered).not.toContain("Mute menu music");
    await type("-novid -dxlevel 95");
    expect(at("launch-forbidden")).toBeNull();
    await type("-novid -autoconfig");
    expect(at("launch-forbidden")?.textContent).toBe("-autoconfig will be removed on save.");
  });

  it("asks before the profile's options replace Steam's", async () => {
    const { saves } = await mount(steam({}));
    expect(at("launch-steam-compare")?.textContent).toContain("-high");
    await act(async () => at("launch-steam-retry")?.click());
    expect(saves).toHaveLength(0);
    const confirm = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Replace Steam options",
    );
    await act(async () => confirm?.click());
    expect(saves).toMatchObject([{ options: "-novid", steam: true }]);
    await saves[0].finish("-novid");
  });

  it("takes Steam's options over", async () => {
    await mount(steam({}));
    await act(async () => at("launch-steam-adopt")?.click());
    expect(adopt).toHaveBeenCalledOnce();
  });

  it("writes nothing while Steam is open or has no account, and looks again when asked", async () => {
    const { saves } = await mount(steam({ steamRunning: true }));
    expect(box.textContent).not.toContain("TF2");
    await act(async () => at("launch-steam-retry")?.click());
    expect(refresh).toHaveBeenCalledTimes(1);

    await mount(steam({ steamOptions: null }));
    await act(async () => at("launch-steam-retry")?.click());
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(saves).toHaveLength(0);
  });
});
