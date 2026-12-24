import { describe, expect, it } from "vitest";
import { lint } from "../src/engine.ts";

describe("deadlock cfglint mode", () => {
  it.each(["", "tf/cfg/"])("scans both spellings of %sautoexec.cfg", (prefix) => {
    const result = lint(
      [
        { path: `${prefix}Autoexec.cfg`, text: "connect 127.0.0.1" },
        { path: `${prefix}autoexec.cfg`, text: "unbindall" },
      ],
      { game: prefix ? "tf2" : "deadlock", trust: "provided", bundleRelativeExec: !prefix },
    );
    expect(result.findings.map((finding) => finding.ruleId)).toEqual(
      expect.arrayContaining(["execution-search-path", "connect-redirect", "unbindall"]),
    );
  });

  it("accepts Source 2 and Deadlock convars without unknown-command noise", () => {
    const res = lint(
      [
        {
          path: "autoexec.cfg",
          text: [
            "fps_max 240",
            "volume 0.5",
            "sensitivity 1.35",
            "citadel_crosshair_pip_gap 4",
            "citadel_hud_objective_health_enabled 1",
            "r_fullscreen_gamma 2.2",
            "snd_mixahead 0.025",
            "cl_interp_ratio 1",
            "cq_netgraph 1",
            'bind "q" "+in_ability1"',
            'bind "mouse1" "+attack"',
            'alias "+dashjump" "+in_dash; +jump"',
            "+dashjump",
          ].join("\n"),
        },
      ],
      { game: "deadlock", trust: "self", bundleRelativeExec: true },
    );

    expect(res.findings).toEqual([]);
  });

  it("still flags dangerous commands, self-harm, unbindall, and typos", () => {
    const res = lint(
      [
        {
          path: "autoexec.cfg",
          text: [
            'rcon_password "secret"',
            "connect 127.0.0.1:27015",
            "unbindall",
            "citdel_typo 1",
          ].join("\n"),
        },
      ],
      { game: "deadlock", trust: "provided", bundleRelativeExec: true },
    );

    const rules = new Set(res.findings.map((f) => f.ruleId));
    expect(rules.has("rcon-password")).toBe(true);
    expect(rules.has("connect-redirect")).toBe(true);
    expect(rules.has("unbindall")).toBe(true);
    expect(rules.has("unknown-command")).toBe(true);
    const typo = res.findings.find((f) => f.ruleId === "unknown-command");
    expect(typo?.message).toContain("citdel_typo");
    // Must not emit TF2 cvar typo suggestions in Deadlock mode.
    expect(typo?.message).not.toContain("did you mean");
  });

  it("detects alias and exec cycles in Deadlock mode without reporting TF2 classes", () => {
    const res = lint(
      [
        {
          path: "autoexec.cfg",
          text: ["alias loop_a loop_b", "alias loop_b loop_a", "loop_a", "exec sub.cfg"].join("\n"),
        },
        {
          path: "sub.cfg",
          text: "exec autoexec.cfg\n",
        },
        {
          path: "scout.cfg",
          text: "fps_max 144\n",
        },
      ],
      { game: "deadlock", trust: "self", bundleRelativeExec: true },
    );

    const rules = new Set(res.findings.map((f) => f.ruleId));
    expect(rules.has("alias-depth")).toBe(true);
    expect(rules.has("exec-cycle")).toBe(true);
    expect(res.classesTouched).toEqual([]);
  });

  it("keeps default TF2 behavior unchanged when game is omitted or tf2", () => {
    const cfg = [
      {
        path: "tf/cfg/scout.cfg",
        text: "citadel_crosshair_pip_gap 4\ncl_interp_ratio 2\n",
      },
    ];
    const omitted = lint(cfg);
    const explicitTf2 = lint(cfg, { game: "tf2" });

    expect(omitted.classesTouched).toEqual(["scout"]);
    expect(explicitTf2.classesTouched).toEqual(["scout"]);
    expect(omitted.findings.some((f) => f.ruleId === "unknown-command")).toBe(true);
    expect(explicitTf2.findings).toEqual(omitted.findings);
  });

  it("allows TF2-only command names as Deadlock aliases while still blocking Deadlock commands", () => {
    const allowed = lint(
      [
        {
          path: "autoexec.cfg",
          text: [
            'alias build "echo build"',
            'alias destroy "echo destroy"',
            'alias disguise "echo disguise"',
            'alias save "echo save"',
            'alias load "echo load"',
            'alias use "+use"',
            'alias ping "+in_ping"',
            'alias +taunt "echo taunt"',
            'alias +zoom "+attack2"',
          ].join("\n"),
        },
      ],
      { game: "deadlock", trust: "self", bundleRelativeExec: true },
    );

    expect(allowed.ok).toBe(true);
    expect(allowed.findings).toEqual([]);

    const blocked = lint(
      [
        {
          path: "autoexec.cfg",
          text: ['alias echo "quit"', 'alias bind "echo nope"', 'alias exec "echo nope"'].join(
            "\n",
          ),
        },
      ],
      { game: "deadlock", trust: "self", bundleRelativeExec: true },
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.findings.filter((f) => f.ruleId === "alias-shadow")).toHaveLength(3);
  });

  it("distinguishes Deadlock commands, convars, and actions and avoids TF2 summary defaults", () => {
    const res = lint(
      [
        {
          path: "autoexec.cfg",
          text: [
            'echo "ready"',
            "record match01",
            "fps_max 300",
            "volume 0.6",
            "host_writeconfig",
          ].join("\n"),
        },
      ],
      { game: "deadlock", trust: "self", bundleRelativeExec: true },
    );

    // Commands do not appear in effective convars.
    expect(res.effective.has("echo")).toBe(false);
    expect(res.effective.has("record")).toBe(false);
    expect(res.effective.get("fps_max")?.value).toBe("300");
    expect(res.effective.get("volume")?.value).toBe("0.6");

    // Summary does not drop fps_max 300 as a TF2 default or attach TF2 help text.
    const allSummaryEntries = res.summary.flatMap((section) => section.entries);
    const fpsEntry = allSummaryEntries.find((entry) => entry.cvar === "fps_max");
    expect(fpsEntry).toBeDefined();
    expect(fpsEntry?.defaultValue).toBeUndefined();
    expect(fpsEntry?.help).toBeUndefined();

    // host_writeconfig names Deadlock instead of TF2.
    const hw = res.findings.find((f) => f.ruleId === "host-writeconfig");
    expect(hw?.message).toContain("Deadlock");
    expect(hw?.message).not.toContain("TF2");

    // Invalid +/- prefixes on convars or commands are flagged.
    const invalidSigned = lint(
      [
        {
          path: "autoexec.cfg",
          text: ["+volume 1", "-fps_max 144", "+echo hi", "-quit"].join("\n"),
        },
      ],
      { game: "deadlock", trust: "self", bundleRelativeExec: true },
    );
    const unknownNames = invalidSigned.findings
      .filter((f) => f.ruleId === "unknown-command")
      .map((f) => f.message);
    expect(unknownNames).toHaveLength(4);
  });

  it("expands user aliases that reuse Deadlock +/- action names at call sites", () => {
    const res = lint(
      [
        {
          path: "autoexec.cfg",
          text: ['alias +jump "quit"', 'bind w "+jump"', 'alias +zoom "fps_max 144"', "+zoom"].join(
            "\n",
          ),
        },
      ],
      { game: "deadlock", trust: "self", bundleRelativeExec: true },
    );

    expect(res.findings.some((f) => f.ruleId === "disruptive-bind")).toBe(true);
    expect(res.effective.get("fps_max")?.value).toBe("144");
  });
});
