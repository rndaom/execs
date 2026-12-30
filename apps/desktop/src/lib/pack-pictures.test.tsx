// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModRecord } from "./bridge";
import {
  forgetPackPictures,
  keepDrawnPicture,
  keepListedPicture,
  keepOpenedPicture,
  useKeptPackPictures,
  useKeptWidePictures,
  usePackPictures,
  useTilePictures,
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
  gameBananaModPicture: vi.fn(async (): Promise<string | null> => null),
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

describe("pictures for tiles", () => {
  let loads: string[];
  function Tiles({ records, open }: { records: ModRecord[]; open: boolean }) {
    useKeptPackPictures(api, records);
    useKeptWidePictures(api, records, open);
    const picturesOf = useTilePictures();
    return <p>{records.map((mod) => picturesOf(mod)?.join(", ") ?? "?").join(" ")}</p>;
  }
  const show = (open: boolean, ...records: ModRecord[]) =>
    act(async () => root.render(<Tiles records={records} open={open} />));
  const tiles = (...records: ModRecord[]) => show(true, ...records);

  beforeEach(() => {
    loads = [];
    // A picture of 1000 by 500 that says what became of it.
    vi.stubGlobal(
      "Image",
      class {
        naturalWidth = 1000;
        naturalHeight = 500;
        onload = () => {};
        set src(url: string) {
          loads.push(url);
          queueMicrotask(() => this.onload());
        }
      },
    );
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      return `copy:${this.width}x${this.height}`;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("asks for a picture when the page is open, once, and keeps it", async () => {
    api.gameBananaModPicture.mockResolvedValueOnce("author");
    await show(false, record("a"));
    expect(api.gameBananaModPicture).not.toHaveBeenCalled();
    expect(box.textContent).toBe("?");
    await tiles(record("a"));
    expect(api.gameBananaModPicture).toHaveBeenCalledExactlyOnceWith(7, "mod");
    expect(box.textContent).toBe("copy:480x270, author");
    expect(disk.get("a|2026-10-01T00:00:00Z|wide")).toBe("copy:480x270");

    forgetPackPictures();
    await act(async () => root.unmount());
    root = createRoot(box);
    await tiles(record("a"));
    expect(box.textContent).toBe("copy:480x270");
    expect(api.gameBananaModPicture).toHaveBeenCalledOnce();
  });

  it("knows when there is none: a page without one, no connection, or the player's own file", async () => {
    api.gameBananaModPicture.mockRejectedValueOnce(new Error("offline"));
    await tiles(record("a"), record("b"), { ...record("c"), source: { kind: "local" } });
    expect(box.textContent?.trim()).toBe("");
    expect(api.gameBananaModPicture).toHaveBeenCalledTimes(2);
    expect(api.savePackPicture).not.toHaveBeenCalled();
  });

  it("shows the small one of a list until then, but keeps no large copy of it", async () => {
    await tiles(record("a"));
    await act(async () => keepListedPicture({ section: "mod", id: 7, thumb: "listed" }));
    expect(box.textContent).toBe("listed");
    expect([...disk]).toEqual([["a|2026-10-01T00:00:00Z", "copy:120x120"]]);
  });

  it("doesn't stretch a small copy from before there were larger ones", async () => {
    disk.set("a|2026-10-01T00:00:00Z", "older");
    await tiles(record("a"));
    expect(box.textContent).toBe("");
    expect(api.savePackPicture).not.toHaveBeenCalled();
  });

  it("makes a better copy once the author's pictures were opened, and only once", async () => {
    disk.set("a|2026-10-01T00:00:00Z|wide", "from a list");
    await tiles(record("a"));
    await act(async () => keepOpenedPicture({ section: "mod", id: 7 }, "full"));
    expect(box.textContent).toBe("copy:480x270, full");
    await tiles(record("a"));
    expect(loads).toEqual(["full"]);
    expect(api.gameBananaModPicture).not.toHaveBeenCalled();
  });
});
