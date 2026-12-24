import { expect, it, vi } from "vitest";
import type { Api } from "./api";
import { readSettingsSnapshot } from "./settings-loading";

const path = "tf/cfg/autoexec.cfg";
const context = { profileId: "A", root: "fixture", layer: "vanilla" };

function load(readProfileFile: () => Promise<unknown>) {
  const api = {
    getActiveProfileDetail: vi.fn(async () => ({
      id: "A",
      layer: "vanilla",
      files: [{ path }],
      launchOptions: "",
    })),
    getFilesContext: vi.fn(async () => context),
    getComfigState: vi.fn(async () => null),
    readProfileFile,
  } as unknown as Api;
  return readSettingsSnapshot(api, { isStale: () => false, syncBinds: false });
}

it("rejects a load whose files came from another install", async () => {
  await expect(
    load(async () => ({
      path,
      text: "fov_desired 90\n",
      source: { ...context, root: "moved", sha256: "a", librarySha256: "a" },
    })),
  ).rejects.toThrow("changed during loading");
});

it("lists a file that cannot be read as missing", async () => {
  const snapshot = await load(async () => {
    throw new Error("unreadable");
  });
  expect(snapshot?.missing).toEqual([path]);
  expect(snapshot?.incomplete).toBe(true);
});
