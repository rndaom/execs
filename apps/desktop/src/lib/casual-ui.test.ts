import { describe, expect, it, vi } from "vitest";
import type { PreloaderStatusPayload } from "./bridge";
import {
  casualState,
  changedFilesLine,
  particleOverlaps,
  particleSubject,
  showModsInCasual,
} from "./casual-ui";
import { PREVIEW_MODS_STATUS, particleConflicts } from "./mods-ui";

function payload(
  preload: boolean,
  bypassed: boolean,
  status: Partial<PreloaderStatusPayload["status"]> = {},
): PreloaderStatusPayload {
  return {
    ...PREVIEW_MODS_STATUS,
    profilePreload: preload,
    status: {
      ...PREVIEW_MODS_STATUS.status,
      gameinfoBypassed: bypassed,
      gameinfoBypassWanted: bypassed,
      ...status,
    },
  };
}

describe("what a mod's particles change", () => {
  it("is read from the names of its files", () => {
    const kind = (...files: string[]) => particleSubject(files).kind;
    expect(kind("RocketTrail.pcf", "rockettrail_dx80.pcf")).toBe("rockets");
    expect(kind("explosion.pcf", "bigboom.pcf")).toBe("explosions");
    expect(kind("particles/medicgun_beam.pcf")).toBe("healing");
    expect(kind("blood_impact.pcf", "blood_trail.pcf")).toBe("blood");
    expect(kind("crit.pcf")).toBe("crits");
  });

  it("is nothing in particular for a mix, an unknown file or no files", () => {
    expect(
      particleSubject(["water.pcf", "muzzle_flash.pcf", "smoke_blackbillow.pcf", "crit.pcf"]),
    ).toEqual({ kind: null, label: "Crits, other effects" });
    expect(particleSubject(["water.pcf"])).toEqual({ kind: null, label: "Effects" });
    expect(particleSubject([]).kind).toBeNull();
  });
});

it("asks once for all files that the same mods share", () => {
  const source = (modId: string, ...pcfFiles: string[]) => ({ modId, name: modId, pcfFiles });
  const conflicts = particleConflicts(
    { particleMods: [], profileParticleMods: ["a", "b", "c"] },
    [],
    [
      source("a", "crit.pcf", "water.pcf", "explosion.pcf"),
      source("b", "crit.pcf", "water.pcf"),
      source("c", "explosion.pcf"),
    ],
  );
  expect(particleOverlaps(conflicts).map(({ files, winner }) => [files, winner.label])).toEqual([
    [["crit.pcf", "water.pcf"], "b"],
    [["explosion.pcf"], "c"],
  ]);
});

describe("Show mods in Casual", () => {
  function api(failing?: "preload" | "gameinfo") {
    const calls: string[] = [];
    let now = payload(false, false);
    const step = (name: "preload" | "gameinfo", change: (on: boolean) => PreloaderStatusPayload) =>
      vi.fn(async (on: boolean) => {
        calls.push(`${name} ${on ? "on" : "off"}`);
        if (failing === name) throw new Error(`${name} failed`);
        now = change(on);
        return now;
      });
    return {
      calls,
      start: (from: PreloaderStatusPayload) => {
        now = from;
      },
      setProfilePreload: step("preload", (on) => ({ ...now, profilePreload: on })),
      setGameinfoBypass: step("gameinfo", (on) => ({
        ...now,
        status: { ...now.status, gameinfoBypassed: on, gameinfoBypassWanted: on },
      })),
    };
  }

  async function run(
    from: PreloaderStatusPayload,
    show: boolean,
    failing?: "preload" | "gameinfo",
  ) {
    const fake = api(failing);
    fake.start(from);
    let now = from;
    let error: string | null = null;
    await showModsInCasual(fake, from, show, (next) => {
      now = next;
    }).catch((reason: Error) => {
      error = reason.message;
    });
    return {
      calls: fake.calls,
      state: casualState(now),
      gameinfo: now.status.gameinfoBypassed,
      error,
    };
  }

  it("turns both on or off", async () => {
    expect(await run(payload(false, false), true)).toMatchObject({
      calls: ["preload on", "gameinfo on"],
      state: "on",
      error: null,
    });
    expect(await run(payload(true, true), false)).toMatchObject({
      calls: ["gameinfo off", "preload off"],
      state: "off",
      error: null,
    });
  });

  it("changes only the part that isn't there yet", async () => {
    expect((await run(payload(true, false), true)).calls).toEqual(["gameinfo on"]);
    expect((await run(payload(false, true), true)).calls).toEqual(["preload on"]);
    expect((await run(payload(true, false), false)).calls).toEqual(["preload off"]);
    // An update of TF2 took it out, but it is still wanted.
    expect((await run(payload(true, false, { gameinfoBypassWanted: true }), false)).calls).toEqual([
      "gameinfo off",
      "preload off",
    ]);
    expect(
      (await run({ ...payload(true, true), preloadLaunchInSteam: false }, true)).calls,
    ).toEqual(["preload on"]);
  });

  it("stops after a first part that failed and says when only half is on", async () => {
    expect(await run(payload(false, false), true, "preload")).toMatchObject({
      calls: ["preload on"],
      state: "off",
      gameinfo: false,
      error: "preload failed",
    });
    expect(await run(payload(false, false), true, "gameinfo")).toMatchObject({
      state: "half",
      error: "gameinfo failed",
    });
    expect(await run(payload(true, true), false, "preload")).toMatchObject({
      state: "half",
      error: "preload failed",
    });
  });

  it("still turns the mods off when gameinfo.txt can't be put back", async () => {
    expect(await run(payload(true, true), false, "gameinfo")).toMatchObject({
      calls: ["gameinfo off", "preload off"],
      state: "off",
      gameinfo: true,
      error: "gameinfo failed",
    });
    expect((await run(payload(true, true, { gameinfoFound: false }), false)).calls).toEqual([
      "preload off",
    ]);
  });
});

it("names the files of TF2 it changes, before and after", () => {
  const files = (patchedFiles: string[], bypassed: boolean) =>
    changedFilesLine(payload(true, bypassed, { patchedFiles }));
  expect(files([], false)).toMatch(/^This changes TF2's particle files and gameinfo\.txt/);
  expect(files(["a.pcf"], false)).toBe(
    "1 of TF2's particle files is changed. execs keeps the original.",
  );
  expect(files(["a.pcf", "b.pcf"], true)).toBe(
    "2 of TF2's particle files and gameinfo.txt are changed. execs keeps the originals.",
  );
  expect(files([], true)).toBe("TF2's gameinfo.txt is changed. execs keeps the original.");
});
