// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppStatusProvider } from "../../hooks/useAppStatus";
import {
  type Check,
  ChecksContext,
  createChecksStore,
  type Said,
  useAddChecks,
} from "../../lib/checks";
import { CheckAsk, ChecksPanel } from "./Checks";

let box: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

const button = (check: string, choice: string) => {
  const found = box.querySelector<HTMLButtonElement>(
    `[data-check="${check}"] [data-choice="${choice}"], [data-choice="${choice}"].${check}`,
  );
  if (!found) throw Error(`Missing ${check} ${choice}`);
  return found;
};
const settle = () => act(async () => new Promise((done) => setTimeout(done, 5)));
async function press(found: HTMLElement | null) {
  await act(async () => found?.click());
  await settle();
}
const titles = () => [...box.querySelectorAll("h2")].map((title) => title.textContent);
const said = () => box.querySelector('[data-testid="check-said"]');

function List({
  store,
  answer,
  running = false,
}: {
  store: ReturnType<typeof createChecksStore>;
  answer: (id: string) => Promise<Said | null>;
  running?: boolean;
}) {
  const [left, setLeft] = useState(["a", "b", "c"]);
  const run = (id: string) => async () => {
    const done = await answer(id);
    if (!done) return null;
    setLeft((now) => now.filter((entry) => entry !== id));
    return {
      ...done,
      undo: async () => {
        setLeft((now) => [...now, id].sort());
        return true;
      },
    };
  };
  const checks = left.map(
    (id): Check => ({
      id,
      title: `Question ${id}`,
      why: "Why.",
      files: ["tf/custom/a.vpk"],
      choices: [
        { id: "yes", label: "Yes", run: run(id) },
        { id: "gone", label: "Delete it", forGood: true, run: run(id) },
        { id: "free", label: "Keep", free: true, run: run(id) },
      ],
    }),
  );
  const source = {
    checks,
    groups: [
      {
        id: "all",
        title: "All of them",
        of: left,
        choice: {
          id: "yes-all",
          label: "Yes to all",
          run: async () => {
            setLeft([]);
            return { said: "All done" };
          },
        },
      },
    ],
  };
  useAddChecks("test", source, store);
  return (
    <ChecksContext.Provider value={store}>
      <AppStatusProvider value={{ error: null, setError: () => {}, busy: false, running }}>
        <ChecksPanel />
      </AppStatusProvider>
    </ChecksContext.Provider>
  );
}

async function open(
  answer: (id: string) => Promise<Said | null> = async (id) => ({ said: `${id} is done` }),
  running = false,
) {
  const store = createChecksStore();
  await act(async () => root.render(<List store={store} answer={answer} running={running} />));
  expect(box.querySelector('[data-testid="checks"]')).toBeNull();
  await act(async () => store.open());
  return store;
}

it("takes an answered question away, says what was done and can take it back", async () => {
  await open();
  expect(titles()).toEqual(["Question a", "Question b", "Question c"]);
  await press(button("b", "yes"));
  expect(titles()).toEqual(["Question a", "Question c"]);
  expect(said()?.textContent).toBe("b is doneUndo");
  await press(said()?.querySelector("button") ?? null);
  expect(titles()).toEqual(["Question a", "Question b", "Question c"]);
  expect(said()).toBeNull();
});

it("keeps the question when its answer failed", async () => {
  await open(async () => null);
  await press(button("a", "yes"));
  expect(titles()).toHaveLength(3);
  expect(said()).toBeNull();
  expect(button("a", "yes").disabled).toBe(false);
});

it("asks for a second click before something is gone for good", async () => {
  const answer = vi.fn(async () => ({ said: "Deleted" }));
  await open(answer);
  await press(button("a", "gone"));
  expect(answer).not.toHaveBeenCalled();
  expect(button("a", "gone").textContent).toBe("Click again to delete it for good");
  await press(button("a", "gone"));
  expect(answer).toHaveBeenCalledOnce();
});

it("shows the files only when asked", async () => {
  await open();
  expect(box.textContent).not.toContain("tf/custom/a.vpk");
  await press(box.querySelector('[data-check="a"] [aria-expanded]'));
  expect(box.querySelector(".check-files")?.textContent).toBe("tf/custom/a.vpk");
});

it("changes no file while the game runs", async () => {
  await open(undefined, true);
  expect(box.textContent).toContain("Close TF2 to change these.");
  expect(button("a", "yes").disabled).toBe(true);
  expect(button("a", "free").disabled).toBe(false);
});

it("settles all of a kind at once and says when nothing is left", async () => {
  await open();
  await press(box.querySelector('[data-choice="yes-all"]'));
  expect(titles()).toEqual([]);
  expect(box.textContent).toContain("Nothing left to check.");
  expect(said()?.textContent).toBe("All done");
});

it("moves the keyboard to the next question, and closes with Escape", async () => {
  const store = await open();
  button("a", "yes").focus();
  await press(button("a", "yes"));
  expect(document.activeElement).toBe(button("b", "yes"));
  await act(async () =>
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(store.getSnapshot().open).toBe(false);
});

it("asks one question in the way of something, which stays until it is answered or left", async () => {
  const run = vi.fn<() => Promise<Said | null>>(async () => null);
  const onDone = vi.fn();
  const onClose = vi.fn();
  const check: Check = {
    id: "q",
    title: "Which?",
    why: "Pick.",
    choices: [{ id: "x", label: "X", run }],
  };
  await act(async () =>
    root.render(
      <AppStatusProvider value={{ error: null, setError: () => {}, busy: false, running: false }}>
        <CheckAsk check={check} onDone={onDone} onClose={onClose} />
      </AppStatusProvider>,
    ),
  );
  await press(document.querySelector('[data-choice="x"]'));
  expect(onDone).not.toHaveBeenCalled();
  run.mockResolvedValue({ said: "Done" });
  await press(document.querySelector('[data-choice="x"]'));
  expect(onDone).toHaveBeenCalledWith({ said: "Done" });
  await press(document.querySelector<HTMLElement>('[role="dialog"] > .panel-link'));
  expect(onClose).toHaveBeenCalledOnce();
});
