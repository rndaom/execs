import { describe, expect, it } from "vitest";
import { sameChoice } from "./hitsound-ui";
import { repairReadyForConfirmation } from "./mods-ui";
import {
  comfigEntries,
  filterSoundLibrary,
  hitSoundEntries,
  ownEntry,
  ownEntryMeta,
  stockEntries,
} from "./sound-library";

const OWN = ownEntry({
  token: "a".repeat(32),
  name: "My Ding.wav",
  info: {
    formatTag: 1,
    channels: 2,
    sampleRate: 44100,
    bitsPerSample: 16,
    dataBytes: 4410,
    durationMs: 25,
  },
  converted: true,
});

describe("sound library", () => {
  const library = [OWN, ...stockEntries()];

  it("searches by name across stock and user sources, case-insensitively", () => {
    const rows = filterSoundLibrary(library, "percussion");
    expect(rows.map((row) => row.label)).toEqual(["Percussion"]);
    expect(filterSoundLibrary(library, "DING").map((row) => row.label)).toEqual([
      "My Ding.wav",
      "Default ding",
    ]);
  });

  it("filters by favorites and by your own", () => {
    const favorites = new Set([stockEntries()[2].id]);
    expect(
      filterSoundLibrary(library, "", { filter: "favorites", favorites }).map((row) => row.label),
    ).toEqual(["Notes"]);
    expect(filterSoundLibrary(library, "", { filter: "favorites" })).toEqual([]);
    expect(filterSoundLibrary(library, "", { filter: "own" })).toEqual([OWN]);
  });

  it("puts what was made for the slot being chosen before the rest, GameBanana's first", () => {
    const mod = { id: 1, author: "Ann", downloads: 1, path: "a.wav" };
    const all = [
      ...comfigEntries([
        { name: "Comfig kill", hash: "c".repeat(128), kind: "kill", order: 0 },
        { name: "Comfig hit", hash: "b".repeat(128), kind: "hit", order: 1 },
      ]),
      ...hitSoundEntries([
        { ...mod, name: "Oof", file: 1, sound: "kill" },
        { ...mod, name: "Quack", variant: "loud", file: 2, sound: "hit" },
      ]),
    ];
    const names = (target: "hit" | "kill") =>
      filterSoundLibrary(all, "", { target }).map(({ label }) => label);
    expect(names("hit")).toEqual(["Quack (loud)", "Comfig hit", "Oof", "Comfig kill"]);
    expect(names("kill")).toEqual(["Oof", "Comfig kill", "Quack (loud)", "Comfig hit"]);
    expect(filterSoundLibrary(all, "ann").map(({ by }) => by)).toEqual(["loud by Ann", "Ann"]);
  });

  it("suggests comfig.app uploads made for the slot being chosen first, in comfig order", () => {
    const comfig = comfigEntries([
      { name: "Zed kill", hash: "c".repeat(128), kind: "kill", order: 0 },
      { name: "Beta hit", hash: "b".repeat(128), kind: "hit", order: 1 },
      { name: "Alpha hit", hash: "a".repeat(128), kind: "hit", order: 2 },
    ]);
    const all = [...comfig, ...library];
    const forHits = filterSoundLibrary(all, "", { target: "hit" });
    expect(forHits[0]).toBe(OWN);
    expect(forHits.slice(-3).map((row) => row.label)).toEqual([
      "Beta hit",
      "Alpha hit",
      "Zed kill",
    ]);
    const forKills = filterSoundLibrary(all, "", { target: "kill" });
    expect(forKills.slice(-3).map((row) => row.label)).toEqual([
      "Zed kill",
      "Beta hit",
      "Alpha hit",
    ]);
    expect(comfig[0].pickFor("hit")).toEqual({
      kind: "comfig",
      hash: "c".repeat(128),
      name: "Zed kill",
    });
  });

  it("gives every slot a choice and a pick per row", () => {
    const stock = stockEntries()[3];
    expect(stock.choiceFor("hit")).toEqual({ kind: "stock", effect: 3 });
    expect(stock.pickFor("kill")).toEqual({ kind: "stock", stem: "killsound_percussion" });
    expect(OWN.pickFor("hit")).toEqual({
      kind: "file",
      token: "a".repeat(32),
      name: "My Ding.wav",
    });
  });

  it("matches a picked user WAV to the same installed source token", () => {
    const installedFile = {
      kind: "installed" as const,
      entry: { name: "My Ding.wav", source: "file" as const, token: "a".repeat(32) },
    };
    expect(sameChoice(OWN.choiceFor("hit"), installedFile)).toBe(true);
    expect(sameChoice(installedFile, OWN.choiceFor("kill"))).toBe(true);
    expect(sameChoice({ kind: "stock", effect: 0 }, installedFile)).toBe(false);
  });
});

describe("repair flow", () => {
  it("offers explicit confirmation only when no untracked particle files remain", () => {
    expect(repairReadyForConfirmation(null)).toBe(false);
    const base = {
      modsCached: true,
      modsSizeBytes: 1,
      preloadLaunchInSteam: true,
      profilePreload: true,
      status: {
        gameinfoFound: true,
        gameinfoBypassed: false,
        patchedFiles: [],
        addons: [],
        particleMods: [],
        skipped: [],
        stale: false,
        customVpkPresent: false,
        untrackedModified: ["particles/muzzle_flash.pcf"],
      },
    };
    expect(repairReadyForConfirmation(base)).toBe(false);
    expect(
      repairReadyForConfirmation({ ...base, status: { ...base.status, untrackedModified: [] } }),
    ).toBe(true);
  });
});

describe("sounds the player adds", () => {
  const picked = (durationMs: number, converted: boolean) => ({
    token: "t",
    name: "oof.mp3",
    converted,
    info: {
      formatTag: 1,
      channels: 1,
      sampleRate: 22050,
      bitsPerSample: 16,
      dataBytes: 1,
      durationMs,
    },
  });

  it("names the conversion and warns about long clips", () => {
    expect(ownEntryMeta(picked(400, false))).toBeUndefined();
    expect(ownEntryMeta(picked(400, true))).toBe("Converted to 16-bit 22.05 kHz");
    expect(ownEntryMeta(picked(3200, true))).toBe(
      "Converted to 16-bit 22.05 kHz · 3.2 s long; hit sounds usually last under a second",
    );
  });
});
