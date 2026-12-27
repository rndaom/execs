import { describe, expect, it, vi } from "vitest";
import type { ModRecord } from "./bridge";
import {
  canPreferParticleProvider,
  DIRECT_BURNING_OVERLAY_ID,
  DIRECT_DEVELOPER_TEXTURES_ID,
  DIRECT_FLAT_TEXTURES_ID,
  DIRECT_SENTRY_OVERLAY_ID,
  foldCategories,
  formatModBytes,
  gameBananaIdOf,
  isGameBananaInstalled,
  MATURE_STORAGE_KEY,
  type ModSelection,
  modDomId,
  modMetaLine,
  modOwnsPack,
  modSourceLabel,
  modSourceUrl,
  modsApplyEnabled,
  modsStatusLine,
  PREVIEW_GAMEBANANA_CATEGORIES,
  PREVIEW_GAMEBANANA_RECORDS,
  PREVIEW_MODS_STATUS,
  PREVIEW_PROFILE_MODS,
  particleConflicts,
  particleSkipAdvice,
  particleTarget,
  preferParticleProvider,
  REPAIR_POLL_MS,
  REPAIR_SLOW_POLL_MS,
  readMaturePreference,
  repairActionDisabled,
  repairPollDelay,
  repairStateAfterBackendRead,
  selectionDirty,
  summarizeReport,
  toggleName,
  visibleModSelection,
  writeMaturePreference,
} from "./mods-ui";

function selection(over: Partial<ModSelection> = {}): ModSelection {
  return { addons: [], particleMods: [], profileParticleMods: [], ...over };
}

const INSTALLED = selection({
  addons: ["No Burning Overlay"],
  particleMods: ["Square_Series"],
});

describe("mods ui", () => {
  it("keeps polling without reopening a persisted verification hand-off", () => {
    expect(repairPollDelay("waiting")).toBe(REPAIR_POLL_MS);
    expect(repairPollDelay("timeout")).toBe(REPAIR_SLOW_POLL_MS);
    expect(repairPollDelay("confirming")).toBeNull();
    expect(repairPollDelay("done")).toBeNull();
    expect(repairActionDisabled(false, true, true, "timeout")).toBe(true);
    expect(repairActionDisabled(false, true, true, "waiting")).toBe(true);
    expect(repairActionDisabled(false, true, false, "timeout")).toBe(true);
  });

  it("trusts a cleared backend marker after an ambiguous completion response", () => {
    expect(repairStateAfterBackendRead("waiting", false, false)).toBe("idle");
    expect(repairStateAfterBackendRead("confirming", false, false)).toBe("idle");
    expect(repairStateAfterBackendRead("waiting", true, false)).toBe("waiting");
    // The optimistic start update may render before its IPC has persisted.
    expect(repairStateAfterBackendRead("waiting", false, true)).toBe("waiting");
  });

  it("toggles names in and out", () => {
    expect(toggleName([], "a")).toEqual(["a"]);
    expect(toggleName(["a", "b"], "a")).toEqual(["b"]);
  });

  it("formats sizes for humans", () => {
    expect(formatModBytes(512)).toBe("512 B");
    expect(formatModBytes(41_200)).toBe("40 KB");
    expect(formatModBytes(24_800_000)).toBe("23.7 MB");
  });

  it("marks the selection dirty only when it differs from installed", () => {
    const status = PREVIEW_MODS_STATUS;
    expect(selectionDirty(status, INSTALLED)).toBe(false);
    expect(selectionDirty(status, selection({ particleMods: ["Square_Series"] }))).toBe(true);
    expect(selectionDirty(status, selection({ addons: ["No Burning Overlay"] }))).toBe(true);
    expect(selectionDirty(null, selection())).toBe(false);
  });

  it("reports relocated and generated materials", () => {
    expect(
      summarizeReport({
        patchedFiles: [],
        skipped: [],
        addonsInstalled: ["Flat Textures"],
        particleModsInstalled: [],
        customVpkWritten: true,
        gameinfoBypassed: true,
        baselineReset: false,
        synthesizedVmts: 1,
        relocatedModelMaterials: 12,
      }),
    ).toBe("1 add-on added");
  });

  it("summarizes an apply report", () => {
    expect(
      summarizeReport({
        patchedFiles: ["particles/a.pcf", "particles/b.pcf"],
        skipped: [{ file: "c.pcf", modName: "m", reason: "too big" }],
        addonsInstalled: ["X"],
        particleModsInstalled: ["Y"],
        customVpkWritten: true,
        gameinfoBypassed: true,
        baselineReset: false,
        synthesizedVmts: 0,
        relocatedModelMaterials: 0,
      }),
    ).toBe("2 particle files changed, 1 add-on added, 1 file skipped");
    expect(
      summarizeReport({
        patchedFiles: [],
        skipped: [],
        addonsInstalled: [],
        particleModsInstalled: [],
        customVpkWritten: false,
        gameinfoBypassed: true,
        synthesizedVmts: 0,
        relocatedModelMaterials: 0,
        baselineReset: true,
      }),
    ).toBe("TF2's own files are back, TF2 had been updated");
  });
});

describe("mods apply gating", () => {
  const status = PREVIEW_MODS_STATUS;
  const stale = {
    ...status,
    status: { ...status.status, stale: true },
  };

  it("sees unchanged source order as unchanged", () => {
    expect(selectionDirty(status, INSTALLED)).toBe(false);
    expect(selectionDirty(status, { ...INSTALLED, addons: [...INSTALLED.addons].reverse() })).toBe(
      false,
    );
    expect(selectionDirty(status, { ...INSTALLED, addons: [] })).toBe(true);
    expect(selectionDirty(status, { ...INSTALLED, particleMods: ["Other"] })).toBe(true);
    expect(selectionDirty(null, selection())).toBe(false);
  });

  it.each(["addons", "particleMods", "profileParticleMods"] as const)(
    "keeps a change to %s precedence unapplied until explicitly saved",
    (field) => {
      const ordered = { ...INSTALLED, [field]: ["first", "second"] };
      const payload = { ...status, status: { ...status.status, ...ordered } };
      const reordered = { ...ordered, [field]: ["second", "first"] };
      expect(selectionDirty(payload, ordered)).toBe(false);
      expect(selectionDirty(payload, reordered)).toBe(true);
      expect(modsApplyEnabled(payload, reordered)).toBe(true);
    },
  );

  it("counts the profile's own particle sources as part of the selection", () => {
    // Nothing from your mods is patched in the fixture, so picking one is dirty.
    expect(selectionDirty(status, { ...INSTALLED, profileParticleMods: ["gb-618734"] })).toBe(true);
    expect(modsApplyEnabled(status, { ...INSTALLED, profileParticleMods: ["gb-618734"] })).toBe(
      true,
    );
    const withSource = {
      ...status,
      status: { ...status.status, profileParticleMods: ["gb-618734"] },
    };
    expect(selectionDirty(withSource, { ...INSTALLED, profileParticleMods: ["gb-618734"] })).toBe(
      false,
    );
    expect(selectionDirty(withSource, INSTALLED)).toBe(true);
  });

  it("forgets a pick whose pack was removed", () => {
    const picked = { ...INSTALLED, profileParticleMods: ["gb-618734"] };
    const sources = [{ modId: "gb-618734", name: "Clean Rocket Trails", pcfFiles: ["a.pcf"] }];
    expect(visibleModSelection(picked, sources).profileParticleMods).toEqual(["gb-618734"]);
    // The pack is gone: no row could untick it, so it stops counting.
    expect(visibleModSelection(picked, []).profileParticleMods).toEqual([]);
    // Nothing to prune returns the very same object.
    expect(visibleModSelection(INSTALLED, [])).toBe(INSTALLED);
  });

  it("drops a previous profile's globally installed particle ID and enables cleanup", () => {
    const previous = "high-vis-mvm-cash-particles-gigantic";
    const switched = {
      ...status,
      status: { ...status.status, profileParticleMods: [previous] },
      profileParticleSources: [],
    };
    const visible = visibleModSelection({ ...INSTALLED, profileParticleMods: [previous] }, []);
    expect(visible).toEqual(INSTALLED);
    expect(modsApplyEnabled(switched, visible)).toBe(true);
  });

  it("treats a payload without the field as nothing installed", () => {
    const older = { ...status, status: { ...status.status, profileParticleMods: undefined } };
    expect(selectionDirty(older, INSTALLED)).toBe(false);
    expect(selectionDirty(older, { ...INSTALLED, profileParticleMods: ["gb-618734"] })).toBe(true);
  });

  it("lights Apply for a changed selection", () => {
    expect(modsApplyEnabled(status, INSTALLED)).toBe(false);
    expect(modsApplyEnabled(status, { ...INSTALLED, addons: [] })).toBe(true);
  });

  it("lights Apply after a TF2 update even when the selection is untouched", () => {
    // The stale notice tells the user to re-apply; the button has to agree.
    expect(selectionDirty(stale, INSTALLED)).toBe(false);
    expect(modsApplyEnabled(stale, INSTALLED)).toBe(true);
    expect(modsStatusLine(stale, INSTALLED)).toContain("TF2 updated");
  });

  it("routes an interrupted transaction through the dedicated recovery action", () => {
    const recovering = { ...status, recoveryRequired: true };
    expect(modsApplyEnabled(recovering, { ...INSTALLED, addons: [] })).toBe(false);
    expect(modsStatusLine(recovering, INSTALLED)).toBe(
      "Finish the interrupted change before applying.",
    );
  });

  it("requires the cached library only when selecting its content", () => {
    const uncached = { ...stale, modsCached: false };
    expect(modsApplyEnabled(uncached, selection())).toBe(true);
    const directFlat = selection({ addons: [DIRECT_FLAT_TEXTURES_ID] });
    expect(modsApplyEnabled(uncached, directFlat)).toBe(true);
    expect(modsStatusLine(uncached, directFlat)).toBe(
      "Your Casual setup changes aren't in TF2 yet.",
    );
    const directDeveloper = selection({ addons: [DIRECT_DEVELOPER_TEXTURES_ID] });
    expect(modsApplyEnabled(uncached, directDeveloper)).toBe(true);
    expect(modsApplyEnabled(uncached, selection({ addons: [DIRECT_BURNING_OVERLAY_ID] }))).toBe(
      true,
    );
    expect(modsApplyEnabled(uncached, selection({ addons: [DIRECT_SENTRY_OVERLAY_ID] }))).toBe(
      true,
    );
    expect(
      modsApplyEnabled(
        uncached,
        selection({
          addons: [DIRECT_BURNING_OVERLAY_ID, DIRECT_SENTRY_OVERLAY_ID],
        }),
      ),
    ).toBe(true);
    expect(
      modsApplyEnabled(
        uncached,
        selection({
          addons: [DIRECT_FLAT_TEXTURES_ID, DIRECT_DEVELOPER_TEXTURES_ID],
        }),
      ),
    ).toBe(true);
    expect(
      modsApplyEnabled(uncached, selection({ addons: [DIRECT_FLAT_TEXTURES_ID, "factory new"] })),
    ).toBe(false);
    expect(modsApplyEnabled(uncached, INSTALLED)).toBe(false);
    expect(modsApplyEnabled(null, selection())).toBe(false);
    expect(modsStatusLine(uncached, INSTALLED)).toContain("Turn that add-on off");
    expect(modsStatusLine(uncached, selection())).toBe(
      "Your Casual setup changes aren't in TF2 yet.",
    );
  });

  it("says what is waiting for TF2, and that applying turns Preload on when it is off", () => {
    // The apply bar's line, worded like the Crosshair and Viewmodels bars.
    expect(modsStatusLine(status, INSTALLED)).toBe("Up to date");
    expect(modsStatusLine(status, selection())).toBe(
      "Your Casual setup changes aren't in TF2 yet.",
    );
    expect(modsStatusLine(status, selection(), true)).toBe(
      "Your Casual setup changes aren't in TF2 yet. Applying turns Preload on.",
    );
    expect(modsStatusLine(stale, INSTALLED)).toBe(
      "TF2 updated, so your Casual setup needs applying again.",
    );
  });
});

describe("your mods", () => {
  const [local, gb] = PREVIEW_PROFILE_MODS;

  it("names the source and the size", () => {
    expect(modSourceLabel(local.source)).toBe("Local");
    expect(modSourceLabel(gb.source)).toBe("GameBanana");
    expect(modSourceLabel({ kind: "external" })).toBe("External");
    expect(modMetaLine(local)).toBe("Local · 12.0 MB");
    expect(modMetaLine(gb)).toBe("GameBanana · 58.9 MB");
    expect(modMetaLine({ ...local, source: { kind: "external" } })).toBe("External · 12.0 MB");
  });

  it("only offers a link for a pack that has a page", () => {
    expect(modSourceUrl(local.source)).toBeNull();
    expect(modSourceUrl(gb.source)).toBe("https://gamebanana.com/mods/618734");
    expect(modSourceUrl({ kind: "gamebanana", id: 7, url: "https://evil.example/fake" })).toBe(
      "https://gamebanana.com/mods/7",
    );
    expect(
      modSourceUrl({ kind: "gamebanana", id: 7, url: "https://gamebanana.com/sounds/7" }),
    ).toBe("https://gamebanana.com/sounds/7");
  });

  it("looks up what came from GameBanana", () => {
    expect(gameBananaIdOf(local)).toBeNull();
    expect(gameBananaIdOf(gb)).toBe(618_734);
    expect(isGameBananaInstalled(PREVIEW_PROFILE_MODS, 618_734)).toBe(true);
    expect(isGameBananaInstalled(PREVIEW_PROFILE_MODS, 602_110)).toBe(false);
    expect(isGameBananaInstalled([], 618_734)).toBe(false);
    // Sounds and mods number their listings separately.
    expect(isGameBananaInstalled(PREVIEW_PROFILE_MODS, 618_734, "sound")).toBe(false);
    const sound = {
      ...PREVIEW_PROFILE_MODS[1],
      source: {
        kind: "gamebanana" as const,
        id: 27_865,
        url: "https://gamebanana.com/sounds/27865",
      },
    };
    expect(isGameBananaInstalled([sound], 27_865, "sound")).toBe(true);
    expect(isGameBananaInstalled([sound], 27_865, "mod")).toBe(false);
  });

  it("makes a selector-safe test id", () => {
    expect(modDomId("Clean Rocket Trails!")).toBe("clean-rocket-trails-");
  });
});

describe("gamebanana browser", () => {
  it("keeps mature content off until it is asked for", () => {
    // No storage at all (or a blocked one) must never open the filter.
    expect(readMaturePreference()).toBe(false);
    const store = new Map<string, string>();
    const stub = {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
      },
    };
    vi.stubGlobal("window", stub);
    try {
      expect(readMaturePreference()).toBe(false);
      writeMaturePreference(true);
      expect(store.get(MATURE_STORAGE_KEY)).toBe("1");
      expect(readMaturePreference()).toBe(true);
      writeMaturePreference(false);
      expect(store.get(MATURE_STORAGE_KEY)).toBe("0");
      expect(readMaturePreference()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("flags exactly the fixtures that are meant to be flagged", () => {
    const flagged = PREVIEW_GAMEBANANA_RECORDS.filter((mod) => mod.mature).map((mod) => mod.name);
    expect(flagged).toEqual(["Flat Scattergun", "Vintage Sniper Rifle"]);
  });

  it("folds a long category list behind More", () => {
    // Six preview categories (Maps included) fold the last two behind More.
    expect(foldCategories(PREVIEW_GAMEBANANA_CATEGORIES).hidden).toHaveLength(2);
    const many = Array.from({ length: 7 }, (_, index) => ({ id: index, name: `c${index}` }));
    expect(foldCategories(many).shown).toHaveLength(4);
    expect(foldCategories(many).hidden).toHaveLength(3);
    expect(foldCategories(many.slice(0, 5)).hidden).toEqual([]);
  });
});

describe("particle file overlaps", () => {
  const library = [
    { name: "Square_Series", pcfFiles: ["RocketTrail.pcf", "explosion.pcf"] },
    { name: "Old_Trails", pcfFiles: ["rockettrail.pcf", "blood_trail.pcf"] },
  ];
  const sources = [
    { modId: "gb-1", name: "Clean Rocket Trails", pcfFiles: ["rockettrail.pcf"] },
    { modId: "gb-2", name: "Blood Mod", pcfFiles: ["npc_fx.pcf", "Explosion.pcf"] },
  ];

  it("maps files to the same stock slot the native planner patches", () => {
    expect(particleTarget("RocketTrail.pcf")).toBe("rockettrail.pcf");
    expect(particleTarget("particles/blood_trail.pcf")).toBe("npc_fx.pcf");
  });

  it("names every provider in queue order and the last one as the winner", () => {
    const conflicts = particleConflicts(
      {
        particleMods: ["Square_Series", "Old_Trails"],
        profileParticleMods: ["gb-2", "gb-1"],
      },
      library,
      sources,
    );
    expect(
      conflicts.map((conflict) => [
        conflict.file,
        conflict.providers.map((provider) => provider.label),
        conflict.winner.label,
      ]),
    ).toEqual([
      ["explosion.pcf", ["Square Series", "Blood Mod"], "Blood Mod"],
      ["npc_fx.pcf", ["Old Trails", "Blood Mod"], "Blood Mod"],
      [
        "rockettrail.pcf",
        ["Square Series", "Old Trails", "Clean Rocket Trails"],
        "Clean Rocket Trails",
      ],
    ]);
    // A single provider, or one mod listing a file twice, is not an overlap.
    expect(
      particleConflicts({ particleMods: [], profileParticleMods: ["gb-1"] }, library, [
        { modId: "gb-1", name: "Twice", pcfFiles: ["a.pcf", "A.pcf"] },
      ]),
    ).toEqual([]);
  });

  it("reorders the draft explicitly and never promises a library win over a profile mod", () => {
    const selection = {
      addons: [],
      particleMods: ["Square_Series", "Old_Trails"],
      profileParticleMods: ["gb-1"],
    };
    const [rockets] = particleConflicts(selection, library, sources).filter(
      (conflict) => conflict.file === "rockettrail.pcf",
    );
    const [square, old] = rockets.providers;
    expect(canPreferParticleProvider(rockets, square)).toBe(false);
    expect(canPreferParticleProvider(rockets, rockets.winner)).toBe(false);

    const libraryOnly = particleConflicts(
      { particleMods: ["Square_Series", "Old_Trails"], profileParticleMods: [] },
      library,
      sources,
    )[0];
    expect(canPreferParticleProvider(libraryOnly, libraryOnly.providers[0])).toBe(true);
    expect(preferParticleProvider(selection, square.key).particleMods).toEqual([
      "Old_Trails",
      "Square_Series",
    ]);
    expect(preferParticleProvider(selection, old.key)).toEqual(selection);
    const two = { ...selection, profileParticleMods: ["gb-1", "gb-2"] };
    expect(preferParticleProvider(two, "profile:gb-1").profileParticleMods).toEqual([
      "gb-2",
      "gb-1",
    ]);
  });

  it("explains each kind of skipped file", () => {
    expect(
      particleSkipAdvice("particles/x.pcf is 223 bytes over the stock budget even after shrinking"),
    ).toContain("Too big");
    expect(particleSkipAdvice("particles/x.pcf is too big for TF2 (223 bytes over)")).toBe(
      "Too big for TF2. A lighter version of the mod may fit.",
    );
    expect(particleSkipAdvice("overridden by Clean Rocket Trails")).toBe(
      "Clean Rocket Trails supplies this file instead.",
    );
    expect(particleSkipAdvice("changes spy disguises, which have to stay TF2's own")).toContain(
      "disguises",
    );
    expect(particleSkipAdvice("could not parse: bad header")).toContain("damaged");
    expect(particleSkipAdvice("uses an unsupported layout")).toBe(
      "Uses an unsupported layout. TF2's own file stays.",
    );
    expect(
      particleSkipAdvice("isn't one of TF2's own particle files, so it can't load on Casual"),
    ).toBe("Isn't one of TF2's own particle files, so it can't load on Casual.");
    // It is patched all the same, so nothing of TF2's stays.
    expect(particleSkipAdvice("was already modified before execs first patched it")).toContain(
      "verify the game files in Steam",
    );
  });
});

describe("modOwnsPack", () => {
  const mod = { pack: "Cool Hits.vpk", inactivePack: undefined } as ModRecord;
  it("matches a conflict notice's pack name to its record", () => {
    expect(modOwnsPack(mod, "cool hits.vpk")).toBe(true);
    expect(modOwnsPack(mod, "Cool Hits")).toBe(true);
    expect(modOwnsPack(mod, "other")).toBe(false);
    expect(modOwnsPack({ ...mod, pack: "stored-1", inactivePack: "creator" }, "creator")).toBe(
      true,
    );
  });
});
