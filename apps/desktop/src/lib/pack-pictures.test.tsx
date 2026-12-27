// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ModRecord } from "./bridge";
import {
  forgetPackPictures,
  keepDrawnPicture,
  keepListedPicture,
  useKeptPackPictures,
  usePackPictures,
} from "./pack-pictures";

const record = (id: string, installedAt = "2026-10-01T00:00:00Z"): ModRecord => ({
  id,
  name: id,
  source: { kind: "gamebanana", id: 7, url: "https://gamebanana.com/mods/7" },
  pack: `${id}.vpk`,
  files: 1,
  bytes: 1,
  installedAt,
});
let box: HTMLDivElement;
let root: Root;
let disk: Map<string, string>;
const api = {
  packPictures: vi.fn(async (keys: string[]) => keys.map((key) => disk.get(key) ?? null)),
  savePackPicture: vi.fn(async (key: string, picture: string) => {
    disk.set(key, picture);
  }),
};

function Pictures({ records }: { records: ModRecord[] }) {
  useKeptPackPictures(api, records);
  const pictureOf = usePackPictures();
  return <p>{records.map((mod) => pictureOf(mod) ?? "none").join(" ")}</p>;
}
const show = (...records: ModRecord[]) =>
  act(async () => root.render(<Pictures records={records} />));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  forgetPackPictures();
  disk = new Map();
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

it("shows a picture again after a restart, but not for a new install of the pack", async () => {
  await show(record("a"));
  expect(box.textContent).toBe("none");
  await act(async () => keepDrawnPicture("a", "data:drawn"));
  expect(box.textContent).toBe("data:drawn");
  expect(api.savePackPicture).toHaveBeenCalledOnce();

  forgetPackPictures();
  await act(async () => root.unmount());
  root = createRoot(box);
  await show(record("a"));
  expect(box.textContent).toBe("data:drawn");
  expect(api.savePackPicture).toHaveBeenCalledOnce();
  await show(record("a", "2026-10-02T00:00:00Z"));
  expect(box.textContent).toBe("none");
});

it("asks for all pictures at once and requests nothing for packs it never showed", async () => {
  const loads = vi.fn();
  vi.stubGlobal(
    "Image",
    class {
      set src(url: string) {
        loads(url);
      }
    },
  );
  await show(record("a"), record("b"));
  await show(record("a"), record("b"));
  expect(api.packPictures).toHaveBeenCalledOnce();
  expect(loads).not.toHaveBeenCalled();
  await act(async () => keepListedPicture({ section: "mod", id: 7, thumb: "https://x/7.jpg" }));
  expect(box.textContent).toBe("https://x/7.jpg https://x/7.jpg");
  expect(loads).toHaveBeenCalledWith("https://x/7.jpg");
});
