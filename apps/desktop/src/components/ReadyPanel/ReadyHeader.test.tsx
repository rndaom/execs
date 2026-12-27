// @vitest-environment jsdom
import { act, type ComponentProps, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppStatusProvider } from "../../hooks/useAppStatus";
import { UndoButton } from "../../scene/UndoButton";
import { UndoContext, useSceneUndo } from "../../scene/useSceneUndo";
import { ToastProvider, useToast } from "../ui/Toast";
import { ReadyHeader } from "./ReadyHeader";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
let root: Root;

beforeEach(() => {
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
});

const LONG = "Competitive with every HUD mod";

function Saving() {
  const { startSave } = useToast();
  useEffect(() => startSave("test"), [startSave]);
  return null;
}

function Header({
  step,
  saving = false,
  ...warning
}: { step: string | null; saving?: boolean } & Partial<
  Pick<
    ComponentProps<typeof ReadyHeader>,
    "launchWarning" | "launchWarningShort" | "launchWarningAction"
  >
>) {
  const undo = useSceneUndo("main", () => {});
  return (
    <ToastProvider>
      <AppStatusProvider value={{ error: null, setError: () => {}, busy: false, running: false }}>
        <UndoContext.Provider value={{ ...undo, label: step }}>
          <ReadyHeader
            running={false}
            launching={false}
            disabled={false}
            launchWarning="Steam has different launch options"
            launchWarningTitle="The game starts with those."
            {...warning}
            menu={<div data-testid="profile">{LONG}</div>}
            onLaunch={() => {}}
            onCancelLaunch={() => {}}
          />
          <UndoButton />
          {saving ? <Saving /> : null}
        </UndoContext.Provider>
      </AppStatusProvider>
    </ToastProvider>
  );
}

const notice = () => box.querySelector<HTMLElement>('[data-testid="launch-sync-warning"]');

it("keeps the whole launch notice for the tooltip and screen readers when it is short", async () => {
  await act(async () => root.render(<Header step="Health bar ticks" />));
  await act(async () => root.render(<Header step="Health bar ticks" />));

  expect(box.querySelector(".scene-undo")?.textContent).toBe("Undo Health bar ticks");
  expect(notice()?.title).toBe("Steam has different launch options. The game starts with those.");
  const [dot, whole, short] = notice()?.children ?? [];
  expect(dot.getAttribute("aria-hidden")).toBe("true");
  expect(whole.textContent).toBe("Steam has different launch options");
  expect(whole.className).toContain("sr-only");
  expect(short.textContent).toBe("Options");
  expect(short.getAttribute("aria-hidden")).toBe("true");
});

it("shows a long profile name, a running save and Undo beside each other", async () => {
  await act(async () => root.render(<Header step="Health bar ticks" />));
  await act(async () => root.render(<Header step="Health bar ticks" saving />));
  for (let turn = 0; turn < 60 && !box.querySelector(".save-status"); turn += 1)
    await act(async () => new Promise((done) => setTimeout(done, 20)));

  const header = box.querySelector("header");
  const profile = header?.querySelector('[data-testid="profile"]');
  const status = header?.querySelector(".save-status");
  const undo = header?.querySelector<HTMLButtonElement>(".scene-undo");
  expect(profile?.textContent).toBe(LONG);
  expect(status?.textContent).toContain("Saving");
  expect(undo?.textContent).toBe("Undo Health bar ticks");
  expect(undo?.disabled).toBe(false);
  // While a save shows, its message has the notice's place.
  expect(notice()?.className).toContain("group-has-[.save-status]/header:hidden");
});

it("keeps the way out of a warning beside Undo, and hides it while a save shows", async () => {
  const onClick = vi.fn();
  const header = (
    <Header
      step="Health bar ticks"
      launchWarning="Deadlock was updated: mods are off"
      launchWarningShort="Mods are off"
      launchWarningAction={{ label: "Repair", onClick }}
    />
  );
  await act(async () => root.render(header));
  await act(async () => root.render(header));
  expect(notice()?.lastElementChild?.textContent).toBe("Mods are off");
  const action = box.querySelector<HTMLButtonElement>('[data-testid="launch-warning-action"]');
  expect(action?.textContent).toBe("Repair");
  expect(action?.className).toContain("group-has-[.save-status]/header:hidden");
  await act(async () => action?.click());
  expect(onClick).toHaveBeenCalledOnce();
});
