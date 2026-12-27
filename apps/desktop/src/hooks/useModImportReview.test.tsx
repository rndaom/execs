// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Api } from "../lib/api";
import type { ModImportReview } from "../lib/bridge";
import { useModImportReview } from "./useModImportReview";

const choice = (id: string, disabledReason: string | null = null) => ({
  id,
  name: `pack${id}`,
  path: `pack${id}.vpk`,
  files: 1,
  bytes: 10,
  contentRoots: [],
  disabledReason,
  soundSlots: [],
});
const review: ModImportReview = {
  token: "review-a",
  choices: [choice("0"), choice("1")],
  readmes: [],
};
let root: Root;
let box: HTMLDivElement;
let hook: ReturnType<typeof useModImportReview>;
let api: Api;
const cancel = vi.fn(async () => {});
const confirm = vi.fn(async () => ({}));
function Harness({ profile = "A", active = true }) {
  hook = useModImportReview(api, profile, active);
  return null;
}
/** The pane's order: snapshot the context, prepare natively, then choose. */
async function prepare(request: () => Promise<ModImportReview>) {
  const started = hook.begin();
  const next = await request();
  return hook.choose(next, started);
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  cancel.mockClear();
  confirm.mockClear();
  api = { cancelModImport: cancel, confirmModImport: confirm } as unknown as Api;
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  await act(async () => root.render(<Harness />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

it("never confirms cancellation and releases the waiting operation", async () => {
  let result!: ReturnType<typeof prepare>;
  await act(async () => {
    result = prepare(async () => review);
  });
  expect(hook.review).toEqual(review);
  await act(async () => hook.cancel());
  await expect(result).resolves.toBeNull();
  expect(cancel).toHaveBeenCalledWith(review.token);
  expect(confirm).not.toHaveBeenCalled();
});

it("confirms only the selected IDs and awaits native success", async () => {
  let result!: ReturnType<typeof prepare>;
  await act(async () => {
    result = prepare(async () => review);
  });
  await act(async () => hook.confirm(["1"]));
  await expect(result).resolves.toEqual({ token: review.token, ids: ["1"] });
  expect(cancel).not.toHaveBeenCalled();
  expect(hook.review).toBeNull();
});

it("installs a single available pack without opening the chooser", async () => {
  const single = { ...review, choices: [choice("0")] };
  let result!: ReturnType<typeof prepare>;
  await act(async () => {
    result = prepare(async () => single);
  });
  expect(hook.review).toBeNull();
  await expect(result).resolves.toEqual({ token: single.token, ids: ["0"] });
});

it("asks about a lone HUD and hands it to the HUD installer, never to packs", async () => {
  const hudOnly = { ...review, choices: [{ ...choice("0"), hud: "folder" as const }] };
  let result!: ReturnType<typeof prepare>;
  await act(async () => {
    result = prepare(async () => hudOnly);
  });
  expect(hook.review).toEqual(hudOnly);
  await act(async () => hook.confirmHud("0"));
  await expect(result).resolves.toEqual({ token: hudOnly.token, ids: [], hud: "0" });
  expect(cancel).not.toHaveBeenCalled();
});

it("still asks when the only other choice cannot be installed", async () => {
  const mixed = { ...review, choices: [choice("0"), choice("1", "Split archive volumes")] };
  await act(async () => {
    void prepare(async () => mixed);
  });
  expect(hook.review).toEqual(mixed);
});

it.each(["profile", "navigation", "unmount"])("cancels a late prepare after %s", async (change) => {
  let deliver!: (value: ModImportReview) => void;
  const request = new Promise<ModImportReview>((resolve) => {
    deliver = resolve;
  });
  let result!: ReturnType<typeof prepare>;
  await act(async () => {
    result = prepare(() => request);
  });
  await act(async () => {
    root.render(
      change === "unmount" ? null : (
        <Harness profile={change === "profile" ? "B" : "A"} active={change !== "navigation"} />
      ),
    );
  });
  await act(async () => deliver(review));
  await expect(result).resolves.toBe("left");
  expect(cancel).toHaveBeenCalledExactlyOnceWith(review.token);
  expect(confirm).not.toHaveBeenCalled();
});

it("asks when the player is back, and installs a single pack either way", async () => {
  const request = async () => review;
  const started = hook.begin();
  await act(async () => root.render(<Harness active={false} />));
  const single = { ...review, choices: [choice("0")] };
  await expect(hook.choose(single, started)).resolves.toEqual({ token: single.token, ids: ["0"] });
  await act(async () => root.render(<Harness />));
  await act(async () => {
    void request().then((next) => hook.choose(next, started));
  });
  expect(hook.review).toEqual(review);
});

it("releases an open review when the profile changes", async () => {
  let result!: ReturnType<typeof prepare>;
  await act(async () => {
    result = prepare(async () => review);
  });
  await act(async () => root.render(<Harness profile="B" />));
  await expect(result).resolves.toBeNull();
  expect(hook.review).toBeNull();
  expect(confirm).not.toHaveBeenCalled();
});
