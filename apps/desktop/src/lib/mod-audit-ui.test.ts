import { describe, expect, it } from "vitest";
import type { PackContent, PreloaderStatusPayload } from "./bridge";
import { packAuditNotes, packCasualNote, packsCasualState } from "./mod-audit-ui";
import { PREVIEW_MODS_STATUS, PREVIEW_PROFILE_MODS } from "./mods-ui";

const pack: PackContent = {
  pack: "test.vpk",
  files: 2,
  restrictedSounds: false,
  soundScripts: [],
  exemptHitSounds: false,
  modelsMaterials: false,
  particles: false,
  other: false,
};
const payload: PreloaderStatusPayload = {
  ...PREVIEW_MODS_STATUS,
  contentAudit: { packs: [pack], overlaps: [], splitModels: [], incomplete: [], omittedDetails: 0 },
};

describe("installed pack Casual notes", () => {
  it("exempts hit and kill sounds while identifying restricted sounds and scripts", () => {
    const note = packCasualNote({ ...pack, exemptHitSounds: true }, undefined, payload);
    expect(note).toContain("hit and kill sounds work");
    expect(note).not.toContain("don't load");
    expect(
      packCasualNote(
        { ...pack, restrictedSounds: true, soundScripts: ["scripts/game_sounds_weapons.txt"] },
        undefined,
        payload,
      ),
    ).toContain("Its sounds and sound scripts don't load on Casual");
  });
  it("does not turn enabled preloading or an incomplete scan into a works claim", () => {
    const model = { ...pack, modelsMaterials: true };
    expect(packCasualNote(model, undefined, payload)).toContain("should load on Casual");
    expect(packCasualNote(model, undefined, { ...payload, profilePreload: false })).toContain(
      "need Show mods in Casual",
    );
    expect(
      packCasualNote(model, undefined, {
        ...payload,
        contentAudit: {
          packs: [pack],
          overlaps: [],
          splitModels: [],
          omittedDetails: 0,
          incomplete: ["unreadable"],
        },
      }),
    ).toContain("Some files could not be checked");
    expect(packCasualNote(undefined, undefined, payload)).toContain("unavailable");
  });
  it("explains unavailable particles even when they remain selected", () => {
    const mod = PREVIEW_PROFILE_MODS[0];
    expect(
      packCasualNote({ ...pack, particles: true }, mod, {
        ...payload,
        status: { ...payload.status, profileParticleMods: [mod.id] },
        profileParticleSources: [
          {
            modId: mod.id,
            name: mod.name,
            pcfFiles: ["new.pcf"],
            unavailableReason: "No stock carrier",
          },
        ],
      }),
    ).toContain("No stock carrier");
  });
  it("names a problem only for packs that have one and says the rest once", () => {
    const mods = PREVIEW_PROFILE_MODS.map((mod) => ({ ...mod }));
    const audit = (packs: PackContent[]): PreloaderStatusPayload => ({
      ...payload,
      profilePreload: true,
      preloadLaunchInSteam: true,
      status: { ...payload.status, gameinfoBypassed: true },
      contentAudit: { packs, overlaps: [], splitModels: [], incomplete: [], omittedDetails: 0 },
    });
    const found = audit([
      { ...pack, pack: mods[0].pack, restrictedSounds: true },
      { ...pack, pack: mods[1].pack, modelsMaterials: true },
    ]);
    const notes = packAuditNotes(mods, found);
    expect(notes[mods[0].id].problem).toBe("Sounds don't load on Casual");
    expect(notes[mods[1].id].problem).toBeNull();
    expect(packsCasualState(mods, found)).toBeNull();
    expect(packsCasualState(mods, { ...found, profilePreload: false })).toBe("needsSetup");
    expect(packsCasualState(mods, audit([]))).toBe("unchecked");
    expect(packAuditNotes(mods, audit([]))[mods[0].id]).toEqual({ problem: null, note: null });
    expect(packsCasualState([], audit([]))).toBeNull();
  });
  it("calls a pack damaged only when part of its file is missing", () => {
    const mods = PREVIEW_PROFILE_MODS.slice(0, 2);
    const notes = packAuditNotes(mods, {
      ...payload,
      contentAudit: {
        packs: [{ ...pack, pack: mods[0].pack, restrictedSounds: true }],
        overlaps: [],
        splitModels: [],
        incomplete: [],
        omittedDetails: 0,
        unusable: [
          { pack: mods[0].pack, damaged: true },
          { pack: mods[1].pack, damaged: false },
        ],
      },
    });
    expect(notes[mods[0].id]).toMatchObject({
      unusable: true,
      problem: "Damaged: part of the file is missing",
    });
    expect(notes[mods[1].id]).toMatchObject({ unusable: true, problem: null });
  });
});
