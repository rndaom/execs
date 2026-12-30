import { expect, it, vi } from "vitest";
import type { DeadlockGameinfo } from "./bridge";
import { gameinfoChecks, gameinfoFix } from "./deadlock-gameinfo-ui";

const FINE: DeadlockGameinfo = {
  state: "game",
  changes: [],
  sure: true,
  checked: [],
  modsOff: false,
  replaced: false,
  updating: false,
};
const LINE = { section: "ConVars", key: "r_farz", yours: "6000", game: null, fits: true };
const LEFT = { ...LINE, fits: false };

function asked(now: Partial<DeadlockGameinfo>, settled: string[] = []) {
  const work = {
    onFinish: vi.fn(async () => true),
    onRepair: vi.fn(async () => true),
    onOpen: vi.fn(),
    isSettled: (key: string) => settled.includes(key),
    settle: (key: string) => {
      settled.push(key);
    },
    unsettle: (key: string) => {
      settled.splice(settled.indexOf(key), 1);
    },
  };
  return {
    work,
    checks: gameinfoChecks({ ...FINE, ...now }, { id: "dl-main", name: "Main" }, work),
  };
}

it.each<[string, Partial<DeadlockGameinfo>, string | null, string | null]>([
  ["nothing", {}, null, null],
  ["an update", { modsOff: true, replaced: true }, "Your mods are off", "repair"],
  ["mods off for another reason", { modsOff: true, state: "yours" }, "Your mods are off", "repair"],
  ["not known who did it", { modsOff: true, state: "unsure" }, "Your mods are off", "repair"],
  [
    "an update that only took settings",
    { replaced: true, state: "updated" },
    "Some of your settings are off",
    "repair",
  ],
  ["Steam at work", { modsOff: true, updating: true }, "Your mods are off", "wait"],
  ["Steam at work with nothing missing", { updating: true }, null, null],
  [
    "a change that was cut off",
    { unfinished: "Main", modsOff: true, state: "unsure" },
    "Main is only partly in the game",
    "finish",
  ],
  [
    "one line left over",
    { state: "yours", changes: [LEFT] },
    "1 line of yours doesn't fit gameinfo.gi",
    null,
  ],
  [
    "lines of an earlier file",
    { state: "yours", changes: [LINE, LINE] },
    "2 lines of yours aren't in gameinfo.gi",
    null,
  ],
  [
    "a file someone replaced",
    { state: "unsure", sure: false, changes: [LINE] },
    "1 line of yours isn't in gameinfo.gi",
    null,
  ],
  [
    "sections that matchmaking checks",
    { state: "yours", checked: ["RenderSystem", "Particles"] },
    "Matchmaking may refuse your gameinfo.gi",
    null,
  ],
])("asks about what is wrong: %s", (_, now, title, fix) => {
  expect(asked(now).checks.map((check) => check.title)).toEqual(title ? [title] : []);
  expect(gameinfoFix({ ...FINE, ...now })).toBe(fix);
});

it("repairs only while Steam leaves the files alone", async () => {
  const off = { modsOff: true, replaced: true };
  const [now] = asked(off).checks;
  expect(await now.choices[0].run()).toEqual({ said: "Mods are on" });
  expect(asked({ ...off, updating: true }).checks[0].choices[0].blocked).toBe(
    "Steam is updating Deadlock",
  );
});

it("keeps the question when the repair fails", async () => {
  const { work, checks } = asked({ modsOff: true });
  work.onRepair.mockResolvedValue(false);
  expect(await checks[0].choices[0].run()).toBeNull();
});

it("shows the lines and says which don't fit", () => {
  const [check] = asked({ state: "updated", changes: [LINE, { ...LEFT, key: "rate" }] }).checks;
  expect(check.files).toEqual(["r_farz 6000", "rate 6000 · doesn't fit any more"]);
});

it("asks once about lines that are fine as they are, and again about others", async () => {
  const settled: string[] = [];
  const left = { state: "yours", changes: [LEFT] } as const;
  const leave = asked({ ...left, changes: [LEFT] }, settled).checks[0].choices[1];
  const said = await leave.run();
  expect(asked({ ...left, changes: [LEFT] }, settled).checks).toEqual([]);
  const other = { ...LEFT, yours: "7000" };
  expect(asked({ ...left, changes: [other] }, settled).checks).toHaveLength(1);
  expect(await said?.undo?.()).toBe(true);
  expect(asked({ ...left, changes: [LEFT] }, settled).checks).toHaveLength(1);
});
