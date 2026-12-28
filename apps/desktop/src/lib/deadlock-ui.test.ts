import { describe, expect, it } from "vitest";
import {
  deadlockForbiddenTokens,
  deadlockInstalledFileIds,
  hasLaunchToken,
  keptMessage,
  lintDeadlockCfgFiles,
  moveModId,
  toggleLaunchToken,
  validateDeadlockCfgPath,
} from "./deadlock-ui";

describe("deadlock-ui helpers", () => {
  it("toggles launch options cleanly without dropping Steam wrappers", () => {
    const start = "gamemoderun %command% -novid";
    expect(hasLaunchToken(start, "-novid")).toBe(true);
    expect(hasLaunchToken(start, "-console")).toBe(false);

    const added = toggleLaunchToken(start, "-console");
    expect(added).toBe("gamemoderun %command% -novid -console");
    expect(toggleLaunchToken(added, "-novid")).toBe("gamemoderun %command% -console");
    expect(toggleLaunchToken(toggleLaunchToken(added, "-novid"), "-console")).toBe(
      "gamemoderun %command%",
    );
  });

  it("flags Deadlock forbidden launch tokens outside the wrapper", () => {
    expect(deadlockForbiddenTokens("gamemoderun %command% -novid -autoconfig +quit")).toEqual([
      "-autoconfig",
      "+quit",
    ]);
    expect(deadlockForbiddenTokens("mangohud %command% -console -vulkan")).toEqual([]);
  });

  it("validates user cfg paths and protects Valve configs", () => {
    expect(validateDeadlockCfgPath("autoexec")).toBeNull();
    expect(validateDeadlockCfgPath("helpers/jump.cfg")).toBeNull();
    expect(validateDeadlockCfgPath("citadel_server.cfg")).toContain("protected");
    expect(validateDeadlockCfgPath("sub/citadel_hero.cfg")).toContain("protected");
    expect(validateDeadlockCfgPath("binds.vcfg")).toContain("protected");
    expect(validateDeadlockCfgPath("video.txt")).toContain("protected");
    expect(validateDeadlockCfgPath("../evil.cfg")).toContain("relative");
    expect(validateDeadlockCfgPath("autoexec.cfg", ["autoexec.cfg"])).toContain("already exists");
  });

  it("reorders mod ids cleanly within bounds", () => {
    const ids = ["a", "b", "c"];
    expect(moveModId(ids, "b", -1)).toEqual(["b", "a", "c"]);
    expect(moveModId(ids, "b", 1)).toEqual(["a", "c", "b"]);
    expect(moveModId(ids, "a", -1)).toEqual(["a", "b", "c"]);
    expect(moveModId(ids, "c", 1)).toEqual(["a", "b", "c"]);
  });

  it("lints Deadlock cfg files in Source 2 mode", () => {
    const clean = lintDeadlockCfgFiles([
      {
        path: "autoexec.cfg",
        text: 'fps_max 240\ncitadel_crosshair_pip_gap 4\nbind "q" "+in_ability1"\n',
        readOnly: false,
      },
    ]);
    expect(clean.findings).toEqual([]);

    const unsafe = lintDeadlockCfgFiles([
      {
        path: "autoexec.cfg",
        text: 'rcon_password "secret"\nunbind escape\n',
        readOnly: false,
      },
    ]);
    expect(unsafe.findings.some((f) => f.ruleId === "rcon-password")).toBe(true);
    expect(unsafe.findings.some((f) => f.tier === "block")).toBe(true);
  });

  it("collects installed GameBanana file IDs per listing", () => {
    const map = deadlockInstalledFileIds([
      {
        id: "m1",
        name: "HUD++",
        source: {
          kind: "gameBanana",
          id: 900_001,
          section: "mod",
          fileId: 11,
          fileName: "main.rar",
          pageUrl: "https://gamebanana.com/mods/900001",
        },
        enabled: true,
        blobSha256: "a",
        bytes: 100,
        filesCount: 1,
        originalName: "pak01_dir.vpk",
        installedAt: 1,
        clientMismatch: false,
        conflictCount: 0,
      },
      {
        id: "m2",
        name: "Local",
        source: { kind: "local", fileName: "local.vpk" },
        enabled: true,
        blobSha256: "b",
        bytes: 100,
        filesCount: 1,
        originalName: "pak02_dir.vpk",
        installedAt: 1,
        clientMismatch: false,
        conflictCount: 0,
      },
    ]);
    expect([...(map.get("mod:900001") ?? [])]).toEqual([11]);
    expect(map.size).toBe(1);
  });

  it("says where mods found in the game folder were saved", () => {
    expect(
      keptMessage({ keptMods: { count: 3, profileName: "Previous setup", newProfile: true } }),
    ).toBe("Saved 3 existing mods as Previous setup");
    expect(
      keptMessage({ keptMods: { count: 0, profileName: "Previous setup", newProfile: true } }),
    ).toBe("Saved your existing setup as Previous setup");
    expect(keptMessage({ keptMods: { count: 1, profileName: "Main", newProfile: false } })).toBe(
      "Added 1 mod from the game folder to Main",
    );
    expect(keptMessage({})).toBeNull();
    const edited = (...files: string[]) =>
      keptMessage({ keptEdits: { files, profileName: "Main", newProfile: false } });
    expect(edited("gameinfo.gi")).toBe("Saved your edits to gameinfo.gi in Main");
    expect(edited("gameinfo.gi", "autoexec.cfg")).toBe(
      "Saved your edits to gameinfo.gi and autoexec.cfg in Main",
    );
    expect(edited("a.cfg", "b.cfg", "c.cfg")).toBe("Saved your edits to 3 files in Main");
    expect(keptMessage(undefined)).toBeNull();
  });
});
