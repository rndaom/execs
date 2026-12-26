import { describe, expect, it } from "vitest";
import {
  canCreateNew,
  canExportProfile,
  canImportProfile,
  canSaveCurrent,
  duplicateProfileName,
  emptyLibrary,
  hasPackChanges,
  libraryStatusCopy,
  newlyImportedProfile,
  previewImportedLibrary,
  previewPackDelta,
  previewSavedLibrary,
  previewSwitchLibrary,
  profileNameProblem,
  shouldAbsorbOnLockChange,
  switchStepIndex,
} from "./library-ui";

const ready = emptyLibrary("/tf2", true);

describe("library UI helpers", () => {
  it("reports a new import by id, including duplicate names, and stays quiet on cancel", () => {
    const before = previewSavedLibrary("/tf2", "Main");
    expect(newlyImportedProfile(before, structuredClone(before))).toBeNull();
    const added = { ...before.profiles[0], id: "new-id" };
    const after = { ...before, profiles: [...before.profiles, added] };
    expect(newlyImportedProfile(before, after)).toEqual(added);
    expect(after.activeProfileId).toBe(before.activeProfileId);
  });
  it("describes empty, counted, and mismatched libraries", () => {
    expect(libraryStatusCopy(ready)).toBe("No profiles yet");
    expect(
      libraryStatusCopy({
        ...ready,
        profiles: [{ id: "a", name: "Main", createdAt: "", updatedAt: "" }],
      }),
    ).toBe("1 profile");
    expect(
      libraryStatusCopy({
        ...ready,
        profiles: [
          { id: "a", name: "Main", createdAt: "", updatedAt: "" },
          { id: "b", name: "Alt", createdAt: "", updatedAt: "" },
        ],
      }),
    ).toBe("2 profiles");
    expect(libraryStatusCopy({ ...ready, rootMismatch: true, usable: false })).toBe(
      "Profiles belong to another TF2 install.",
    );
    expect(
      libraryStatusCopy({
        ...ready,
        pendingSwitchProfileId: "a",
        profiles: [{ id: "a", name: "Recovered", createdAt: "", updatedAt: "" }],
      }),
    ).toBe("Switch to Recovered to finish recovery.");
  });

  it("saves only when the library is usable and unlocked", () => {
    expect(canSaveCurrent(ready, false, "Main")).toBe(true);
    expect(canSaveCurrent(ready, false, "  ")).toBe(false);
    expect(canSaveCurrent(ready, true, "Main")).toBe(false);
    expect(canSaveCurrent({ ...ready, usable: false, rootMismatch: true }, false, "Main")).toBe(
      false,
    );
  });

  it("flags pack add/remove for the absorb prompt", () => {
    expect(hasPackChanges(previewPackDelta())).toBe(true);
    expect(
      hasPackChanges({
        ownedChanged: ["tf/cfg/config.cfg"],
        ownedMissing: [],
        packsAdded: [],
        packsRemoved: [],
        cfgsMissing: [],
        configCfg: true,
      }),
    ).toBe(false);
  });

  it("builds a two-profile switch preview and orders steps", () => {
    const library = previewSwitchLibrary("/tf2");
    expect(library.profiles.map((profile) => profile.name)).toEqual(["Main", "Alt"]);
    expect(library.activeProfileId).toBe("preview-1");
    expect(switchStepIndex("write")).toBe(3);
    expect(switchStepIndex("done")).toBe(5);
  });

  it("builds a saved-preview library with an active profile", () => {
    const saved = previewSavedLibrary("/tf2", "Main");
    expect(saved.profiles).toHaveLength(1);
    expect(saved.profiles[0].name).toBe("Main");
    expect(saved.activeProfileId).toBe(saved.profiles[0].id);
  });

  it("exports while running and refuses import while running", () => {
    expect(canExportProfile(ready, false)).toBe(true);
    expect(canExportProfile(ready, true)).toBe(true);
    expect(canExportProfile({ ...ready, usable: false, rootMismatch: true }, false)).toBe(false);
    expect(canImportProfile(ready, false)).toBe(true);
    expect(canImportProfile(ready, true)).toBe(false);
    expect(canImportProfile({ ...ready, usable: false, rootMismatch: true }, false)).toBe(false);
    expect(canCreateNew(ready)).toBe(false);
    expect(canCreateNew(previewSavedLibrary("/tf2"))).toBe(true);
    expect(
      canCreateNew({ ...previewSavedLibrary("/tf2"), usable: false, rootMismatch: true }),
    ).toBe(false);
  });

  it("builds an import-preview library without stealing active", () => {
    const imported = previewImportedLibrary("/tf2");
    expect(imported.profiles.map((profile) => profile.name)).toEqual(["Main", "Imported"]);
    expect(imported.activeProfileId).toBe("preview-1");
    expect(imported.activeProfileId).not.toBe("preview-2");
  });
});

describe("shouldAbsorbOnLockChange", () => {
  it("treats unknown -> closed as a quit", () => {
    expect(shouldAbsorbOnLockChange(null, false)).toBe(true);
  });

  it("treats running -> closed as a quit", () => {
    expect(shouldAbsorbOnLockChange(true, false)).toBe(true);
  });

  it("ignores a repeated closed report", () => {
    expect(shouldAbsorbOnLockChange(false, false)).toBe(false);
  });

  it("never absorbs while TF2 is starting or running", () => {
    expect(shouldAbsorbOnLockChange(null, true)).toBe(false);
    expect(shouldAbsorbOnLockChange(false, true)).toBe(false);
    expect(shouldAbsorbOnLockChange(true, true)).toBe(false);
  });
});

describe("profile name rules", () => {
  it("matches native rename validation", () => {
    expect(profileNameProblem("Main")).toBeNull();
    expect(profileNameProblem("  Casual ✨ 日本  ")).toBeNull();
    expect(profileNameProblem("é".repeat(80))).toBeNull();
    expect(profileNameProblem("")).toBe("Enter a name.");
    expect(profileNameProblem("   ")).toBe("Enter a name.");
    expect(profileNameProblem("x".repeat(81))).toBe("Use 80 characters or fewer.");
    expect(profileNameProblem("tab\there")).toBe("Remove tabs and line breaks.");
  });
});

describe("duplicate profile names", () => {
  it("suggests a copy name within the limit", () => {
    expect(duplicateProfileName("Main")).toBe("Main copy");
    expect(duplicateProfileName("  Casual  ")).toBe("Casual copy");
    const long = duplicateProfileName("é".repeat(80));
    expect([...long].length).toBe(80);
    expect(long.endsWith(" copy")).toBe(true);
  });
});
