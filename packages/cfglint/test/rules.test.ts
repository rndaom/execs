import { describe, expect, it } from "vitest";
import { lint } from "../src/engine.ts";
import type { CfgFile, LintOptions } from "../src/types.ts";

const one = (text: string, path = "autoexec.cfg"): CfgFile[] => [{ path, text }];
const rules = (files: CfgFile[], opts: LintOptions = {}) => {
  const result = lint(files, opts);
  return { result, ids: result.findings.map((f) => `${f.tier}:${f.ruleId}`) };
};
/**
 * These fixtures are flat bundles (`autoexec.cfg`, `b.cfg`, …) with no `cfg/`
 * folder, so their execs only resolve with the opt-in bundle-relative match.
 */
const FLAT: LintOptions = { bundleRelativeExec: true };

describe("block-tier rules", () => {
  it("warns about a top-level unbindall without refusing the config", () => {
    const { result, ids } = rules(one("unbindall"));
    expect(ids).toContain("warn:unbindall");
    expect(result.ok).toBe(true);
  });

  it("blocks imported redirects and warns about sharing passwords", () => {
    const { ids } = rules(one('connect 203.0.113.7:27015\npassword "letmein"'));
    expect(ids).toContain("block:connect-redirect");
    expect(ids).toContain("warn:rcon-password");
  });

  it("warns about sharing rcon configuration", () => {
    const { ids } = rules(one("rcon_address 203.0.113.7\nrcon_password hunter2"));
    expect(ids.filter((i) => i === "warn:rcon-password")).toHaveLength(2);
  });

  it("blocks connect hidden inside a quoted, semicolon-packed bind", () => {
    const { ids } = rules(one('bind mouse1 "+attack; connect 203.0.113.7; password x"'));
    expect(ids).toContain("block:connect-redirect");
  });

  it("blocks unbindall obfuscated behind an alias", () => {
    const { ids } = rules(one('alias totally_safe "unbindall"\nbind mouse1 totally_safe'));
    expect(ids).toContain("block:unbindall");
  });

  it("blocks payloads hidden behind chained aliases", () => {
    const cfg = ['alias a3 "unbindall"', 'alias a2 "a3"', 'alias a1 "a2"', "bind mouse1 a1"].join(
      "\n",
    );
    expect(rules(one(cfg)).ids).toContain("block:unbindall");
  });

  it.each(["0.0", "00", "-0", "+0", ".5", "0e5", "false", '""', '" 0"'])(
    "treats con_enable %s as turning the console off",
    (value) => {
      expect(rules(one(`con_enable ${value}`)).ids).toContain("block:console-lockout");
    },
  );

  it.each(["1", "01", "1.0", "-1", "1e", "10e-1", '" 1"', "2 0"])(
    "leaves con_enable %s alone",
    (value) => {
      expect(rules(one(`con_enable ${value}`)).ids).not.toContain("block:console-lockout");
    },
  );

  it("leaves a bindtoggle on another key alone", () => {
    expect(rules(one("bindtoggle f cl_showfps")).ids).not.toContain("block:console-lockout");
  });

  it("blocks ESCAPE rebinding and console lockout", () => {
    expect(rules(one("bind escape kill")).ids).toContain("block:console-lockout");
    expect(rules(one("unbind escape")).ids).toContain("block:console-lockout");
    expect(rules(one("con_enable 0")).ids).toContain("block:console-lockout");
    expect(rules(one("bindtoggle ESCAPE cl_showfps")).ids).toContain("block:console-lockout");
    expect(rules(one('bind f "bindtoggle escape cl_showfps"')).ids).toContain(
      "block:console-lockout",
    );
  });

  it("accepts Source's reset prologue only for an explicitly engine-managed config", () => {
    const path = "tf/cfg/config.cfg";
    const source = [
      'cfgver "1"',
      "unbindall",
      'bind "w" "+forward"',
      'bind "ESCAPE" "cancelselect"',
      'con_enable "0"',
    ].join("\n");
    const result = lint(one(source, path), { engineManagedConfigPaths: [path] });

    expect(
      lint(one(source, path)).findings.map((finding) => `${finding.tier}:${finding.ruleId}`),
    ).toContain("warn:unbindall");
    expect(result.ok).toBe(true);
    expect(result.findings.filter((finding) => finding.tier === "block")).toEqual([]);
    expect(result.binds.get("escape")).toBe("cancelselect");
    expect(result.effective.get("con_enable")?.value).toBe("0");
    expect(
      lint(one('unbindall\nbind "ESCAPE" "escape"', path), {
        engineManagedConfigPaths: [path],
      }).ok,
    ).toBe(true);
  });

  it("keeps engine-managed exceptions narrow", () => {
    const path = "tf/cfg/config.cfg";
    const opts = { engineManagedConfigPaths: [path] };

    expect(lint(one('alias reset "unbindall"', path), opts).ok).toBe(false);
    expect(lint(one('bind mouse1 "unbindall"', path), opts).ok).toBe(false);
    expect(lint(one('bind escape "kill"', path), opts).ok).toBe(false);
    expect(lint(one("unbind escape", path), opts).ok).toBe(false);
    expect(lint(one("connect 203.0.113.7", path), opts).ok).toBe(false);
    expect(lint(one("unbindall", "tf/cfg/autoexec.cfg"), opts).ok).toBe(true);
  });

  it("blocks quit bound to a gameplay key, warns on other keys", () => {
    expect(rules(one('bind w "quit"')).ids).toContain("block:disruptive-bind");
    expect(rules(one('bind f11 "quit"')).ids).toContain("warn:disruptive-bind");
  });

  it("allows sv_cheats as a normal server-controlled cvar", () => {
    expect(rules(one("sv_cheats 1")).ids).not.toContain("block:sv-cheats");
    expect(rules(one("sv_cheats 1")).result.ok).toBe(true);
  });

  it("blocks aliases that shadow engine commands", () => {
    expect(rules(one('alias exec "echo gotcha"')).ids).toContain("block:alias-shadow");
    expect(rules(one('alias kill "say lol"')).ids).toContain("block:alias-shadow");
  });

  it("blocks exec of a file not in the bundle", () => {
    expect(rules(one("exec sketchy_payload")).ids).toContain("block:exec-external");
  });

  it("allows exec of well-known engine files", () => {
    expect(rules(one("exec config_default")).ids).not.toContain("block:exec-external");
  });

  it("resolves exec within the bundle, including subfolders", () => {
    const files: CfgFile[] = [
      { path: "autoexec.cfg", text: "exec extra/net" },
      { path: "extra/net.cfg", text: "cl_interp 0.033" },
    ];
    const { result, ids } = rules(files, FLAT);
    expect(ids).not.toContain("block:exec-external");
    expect(result.effective.get("cl_interp")?.value).toBe("0.033");
  });
});

describe("warn-tier rules", () => {
  it("warns on chat binds", () => {
    expect(rules(one('bind mouse1 "say nice shot"')).ids).toContain("warn:chat-bind");
  });

  it("warns on kill binds on gameplay keys only", () => {
    expect(rules(one('bind mouse4 "kill"')).ids).toContain("warn:kill-bind");
    expect(rules(one('bind f9 "kill"')).ids).not.toContain("warn:kill-bind");
  });

  it("warns on mouse tampering", () => {
    const { ids } = rules(one("sensitivity 1.6\nm_yaw 0.011"));
    expect(ids.filter((i) => i === "warn:mouse-tamper")).toHaveLength(2);
  });

  it("does not present unsourced tuning ranges as engine limits", () => {
    expect(rules(one("cl_interp 2")).ids).not.toContain("warn:net-extreme");
    expect(rules(one("cl_interp 0.033")).ids).not.toContain("warn:net-extreme");
    expect(rules(one("cl_cmdrate 1")).ids).not.toContain("warn:net-extreme");
  });

  it("warns on alias cycles instead of hanging", () => {
    const { ids } = rules(one('alias loop_a "loop_b"\nalias loop_b "loop_a"\nbind mouse1 loop_a'));
    expect(ids).toContain("warn:alias-depth");
  });

  it("warns on exec cycles instead of hanging", () => {
    const files: CfgFile[] = [
      { path: "a.cfg", text: "exec b" },
      { path: "b.cfg", text: "exec a" },
    ];
    expect(rules(files, FLAT).ids).toContain("warn:exec-cycle");
  });

  it("warns on exec chains deeper than 4", () => {
    const files: CfgFile[] = [
      { path: "autoexec.cfg", text: "exec c1" },
      { path: "c1.cfg", text: "exec c2" },
      { path: "c2.cfg", text: "exec c3" },
      { path: "c3.cfg", text: "exec c4" },
      { path: "c4.cfg", text: "exec c5" },
      { path: "c5.cfg", text: "volume 1" },
    ];
    expect(rules(files, FLAT).ids).toContain("warn:exec-depth");
  });

  it("warns on con_logfile and host_writeconfig", () => {
    const { ids } = rules(one("con_logfile capture.txt\nhost_writeconfig"));
    expect(ids).toContain("warn:con-logfile");
    expect(ids).toContain("warn:host-writeconfig");
  });
});

describe("clean configs and metadata", () => {
  it("passes a legitimate performance config with ok=true", () => {
    const cfg = [
      "// community fps config",
      "fov_desired 90",
      "viewmodel_fov 60",
      "cl_autoreload 1",
      "fps_max 240",
      "mat_phong 0",
      "r_shadows 0",
      'bind mouse3 "voice_menu_3"',
    ].join("\n");
    const { result } = rules(one(cfg));
    expect(result.findings.filter((f) => f.tier === "block")).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.effective.get("fov_desired")?.value).toBe("90");
  });

  it("evaluates last-write-wins across exec chains", () => {
    const files: CfgFile[] = [
      { path: "autoexec.cfg", text: "fov_desired 75\nexec override" },
      { path: "override.cfg", text: "fov_desired 90" },
    ];
    expect(rules(files, FLAT).result.effective.get("fov_desired")?.value).toBe("90");
  });

  it("records binds last-write-wins", () => {
    const { result } = rules(
      one('bind mouse3 "voicemenu 0 6"\nbind mouse3 "+use_action_slot_item"'),
    );
    expect(result.binds.get("mouse3")).toBe("+use_action_slot_item");
  });

  it("parses mastercomfig modules.cfg levels", () => {
    const files: CfgFile[] = [
      { path: "autoexec.cfg", text: "fov_desired 90" },
      { path: "modules.cfg", text: "texture_quality=high\nshadows=off\n// comment\n" },
    ];
    expect(rules(files).result.moduleLevels).toEqual({
      texture_quality: "high",
      shadows: "off",
    });
  });

  it("detects classes from file names", () => {
    const files: CfgFile[] = [
      { path: "scout.cfg", text: "viewmodel_fov 70" },
      { path: "heavyweapons.cfg", text: "viewmodel_fov 54" },
    ];
    expect(rules(files).result.classesTouched.sort()).toEqual(["heavy", "scout"]);
  });

  it("groups the summary by domain and drops default-equal values", () => {
    const { result } = rules(one("r_shadows 0\ncl_interp 0.033\nfov_desired 75"));
    const domains = result.summary.map((s) => s.domain);
    expect(domains).toContain("graphics");
    expect(domains).toContain("network");
    // fov_desired default is 75 — setting it to 75 changes nothing.
    const allCvars = result.summary.flatMap((s) => s.entries.map((e) => e.cvar));
    expect(allCvars).not.toContain("fov_desired");
  });

  it("drops defaults written as a different number", () => {
    const cvars = (source: string) =>
      lint(one(source)).summary.flatMap((section) => section.entries.map((entry) => entry.cvar));
    expect(cvars("r_drawviewmodel 1.0\nviewmodel_fov 54.0\nfov_desired 75.0\n")).toEqual([]);
    expect(cvars("fov_desired 75.5\n")).toEqual(["fov_desired"]);
    expect(cvars('r_drawviewmodel ""\n')).toEqual(["r_drawviewmodel"]);
  });

  it("builds the summary lazily and caches it", () => {
    const result = lint(one("r_shadows 0"));
    expect(result.summary).toBe(result.summary);
    expect(result.summary.flatMap((s) => s.entries).map((e) => e.cvar)).toContain("r_shadows");
  });

  it("flags unknown commands as info, never block", () => {
    const { result } = rules(one("totally_made_up_command 1"));
    expect(result.findings).toContainEqual(
      expect.objectContaining({ tier: "info", ruleId: "unknown-command" }),
    );
    expect(result.ok).toBe(true);
  });

  it("handles CRLF files identically to LF", () => {
    const lf = rules(one("sensitivity 2\nbind mouse1 +attack\n"));
    const crlf = rules(one("sensitivity 2\r\nbind mouse1 +attack\r\n"));
    expect(crlf.ids).toEqual(lf.ids);
    expect(crlf.result.binds.get("mouse1")).toBe("+attack");
  });

  it("sorts findings block first", () => {
    const { result } = rules(one("unbindall\nconnect 203.0.113.7"));
    expect(result.findings[0].tier).toBe("block");
  });
});

describe("advisory (provided-file) paths", () => {
  it("demotes block findings in advisory files to advisory warns and keeps ok true", () => {
    const files: CfgFile[] = [
      {
        path: "tf/custom/somehud/cfg/hud_reset.cfg",
        text: 'bind mouse2 "unbindall"\nsv_cheats 1\n',
      },
    ];
    const result = lint(files, { advisoryPaths: ["tf/custom/somehud/cfg/hud_reset.cfg"] });
    const demoted = result.findings.filter((f) => f.advisory);
    expect(demoted).toHaveLength(1);
    for (const finding of demoted) {
      expect(finding.tier).toBe("warn");
    }
    expect(result.findings.some((f) => f.tier === "block")).toBe(false);
    expect(result.ok).toBe(true);
  });

  it("keeps blocking the same content in non-advisory files", () => {
    const files: CfgFile[] = [
      { path: "tf/cfg/overrides/autoexec.cfg", text: 'bind mouse2 "unbindall"\n' },
      { path: "tf/custom/somehud/cfg/hud_reset.cfg", text: "unbindall\n" },
    ];
    const result = lint(files, { advisoryPaths: ["tf/custom/somehud/cfg/hud_reset.cfg"] });
    const strict = result.findings.filter((f) => f.tier === "block");
    expect(strict).toHaveLength(1);
    expect(strict[0].file).toBe("tf/cfg/overrides/autoexec.cfg");
    expect(result.ok).toBe(false);
  });

  it("demotes a dynamic reset authored by an advisory file", () => {
    const files: CfgFile[] = [
      { path: "tf/custom/somehud/cfg/hud_extra.cfg", text: 'alias hud_reset "unbindall"\n' },
      { path: "tf/cfg/overrides/autoexec.cfg", text: "hud_reset\n" },
    ];
    const result = lint(files, { advisoryPaths: ["tf/custom/somehud/cfg/hud_extra.cfg"] });
    expect(result.findings.some((f) => f.tier === "block")).toBe(false);
    expect(
      result.findings.some(
        (f) =>
          f.advisory &&
          f.ruleId === "unbindall" &&
          f.file === "tf/custom/somehud/cfg/hud_extra.cfg",
      ),
    ).toBe(true);
    expect(result.ok).toBe(true);
  });

  it("still blocks a user-authored alias payload even when invoked from anywhere", () => {
    const files: CfgFile[] = [
      { path: "tf/cfg/overrides/autoexec.cfg", text: 'alias boom "unbindall"\nboom\n' },
    ];
    const result = lint(files, { advisoryPaths: [] });
    expect(result.findings.some((f) => f.tier === "block" && f.ruleId === "unbindall")).toBe(true);
    expect(result.ok).toBe(false);
  });

  it("does not demote findings in a strict file that execs an advisory file", () => {
    const files: CfgFile[] = [
      { path: "tf/cfg/overrides/autoexec.cfg", text: "exec missing_target\nunbindall\n" },
      { path: "tf/custom/somehud/cfg/extra.cfg", text: "echo hi\n" },
    ];
    const result = lint(files, { advisoryPaths: ["tf/custom/somehud/cfg/extra.cfg"] });
    expect(
      result.findings.some((f) => f.tier === "block" && f.file === "tf/cfg/overrides/autoexec.cfg"),
    ).toBe(true);
    expect(result.ok).toBe(false);
  });
});
