// @vitest-environment jsdom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AppStatusProvider } from "../../hooks/useAppStatus";
import { ChecksContext, createChecksStore } from "../../lib/checks";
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

function Header({ step, saving = false }: { step: string | null; saving?: boolean }) {
  const undo = useSceneUndo("main", () => {});
  return (
    <ToastProvider>
      <AppStatusProvider value={{ error: null, setError: () => {}, busy: false, running: false }}>
        <UndoContext.Provider value={{ ...undo, label: step }}>
          <ReadyHeader
            running={false}
            launching={false}
            disabled={false}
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
});

it("counts what waits for the player, and opens and closes its list", async () => {
  const store = createChecksStore();
  const check = { id: "a", title: "A", why: "B", choices: [] };
  const header = (
    <ChecksContext.Provider value={store}>
      <Header step={null} />
    </ChecksContext.Provider>
  );
  const chip = () => box.querySelector<HTMLButtonElement>('[data-testid="to-check"]');
  await act(async () => root.render(header));
  expect(chip()).toBeNull();
  await act(async () => store.put("test", { checks: [check, { ...check, id: "b" }] }));
  expect(chip()?.textContent).toBe("2 to check");
  await act(async () => chip()?.click());
  expect(store.getSnapshot().open).toBe(true);
  // The last one answered, the list stays until the player closes it.
  await act(async () => store.put("test", null));
  expect(chip()?.textContent).toBe("To check");
  await act(async () => chip()?.click());
  expect(chip()).toBeNull();
});
