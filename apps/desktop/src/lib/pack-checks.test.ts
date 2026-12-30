import { expect, it, vi } from "vitest";
import type { AbsorbDelta, HudOwnershipReview } from "./bridge";
import { emptyAbsorbDelta } from "./library-ui";
import { folderCheck, hudCheck, packChecks } from "./pack-checks";

function packs(delta: Partial<AbsorbDelta>) {
  const work = { answer: vi.fn(async () => true), reopen: vi.fn(async () => true) };
  const name = (pack: string) => pack.replace(".vpk", "");
  return { work, ...packChecks({ ...emptyAbsorbDelta(), ...delta }, "Main", name, work) };
}
const pick = (check: { choices: readonly { id: string }[] }, id: string) => {
  const found = check.choices.find((choice) => choice.id === id);
  if (!found) throw Error(`no ${id}`);
  return found as import("./checks").CheckChoice;
};

it("answers one pack and leaves the others", async () => {
  const { work, checks } = packs({ packsAdded: ["a.vpk"], packsRemoved: ["b.vpk"] });
  expect(checks.map(({ title }) => title)).toEqual(["a is new in TF2", "b is gone from TF2"]);
  expect(await pick(checks[1], "restore").run()).toEqual({ said: "b is back in TF2" });
  expect(work.answer).toHaveBeenCalledExactlyOnceWith([{ pack: "b.vpk", choice: "restore" }]);
});

it("takes back only what changed no file", async () => {
  const { work, checks } = packs({ packsAdded: ["a.vpk"], packsRemoved: ["b.vpk"] });
  const kept = await pick(checks[1], "keep").run();
  await kept?.undo?.();
  expect(work.reopen).toHaveBeenCalledWith("b.vpk");
  expect((await pick(checks[1], "remove").run())?.undo).toBeUndefined();
  expect(pick(checks[1], "remove").forGood).toBe(true);
  expect((await pick(checks[0], "add").run())?.undo).toBeUndefined();
});

it("keeps the question when nothing was saved", async () => {
  const { work, checks } = packs({ packsAdded: ["a.vpk"] });
  work.answer.mockResolvedValue(false);
  expect(await pick(checks[0], "add").run()).toBeNull();
});

it("asks about missing cfgs together, without a way to only ignore them", async () => {
  const { work, checks } = packs({ cfgsMissing: ["tf/cfg/a.cfg", "tf/cfg/b.cfg"] });
  expect(checks).toHaveLength(1);
  expect(checks[0].choices.map(({ id }) => id)).toEqual(["restore", "remove"]);
  await pick(checks[0], "restore").run();
  expect(work.answer).toHaveBeenCalledWith([{ pack: "tf/cfg", choice: "restore" }]);
});

it("offers one answer for three packs of a kind", async () => {
  const { work, groups } = packs({ packsAdded: ["a", "b", "c"], packsRemoved: ["d", "e"] });
  expect(groups?.map(({ id }) => id)).toEqual(["added"]);
  await groups?.[0].choice.run();
  expect(work.answer).toHaveBeenCalledWith(
    ["a", "b", "c"].map((pack) => ({ pack, choice: "add" })),
  );
});

const REVIEW: HudOwnershipReview = {
  profileId: "main",
  selectedHud: "rayshud",
  candidates: [
    { folder: "rayshud", source: "profile", files: 41 },
    { folder: "toonhud", source: "live", files: 82 },
  ],
  fingerprint: "review-1",
  reviewRequired: true,
  managedOptionFiles: ["tf/cfg/overrides/execs_hud_crosshair.cfg"],
  resetOptions: false,
};

it("says which HUD is in use, and where picking one resets its options", async () => {
  const use = vi.fn(async () => true);
  const check = hudCheck(REVIEW, "Main", (folder) => ({ name: folder }), use);
  expect(check.choices.map(({ note }) => note)).toEqual([
    "Main uses it now",
    "New in TF2 · HUD options start afresh",
  ]);
  expect(await check.choices[1].run()).toEqual({ said: "Main uses toonhud" });
  expect(use).toHaveBeenCalledWith("toonhud");
});

it("shows pictures only when every HUD has its own", () => {
  const some = hudCheck(
    REVIEW,
    "Main",
    (name) => ({ name, picture: name === "rayshud" ? "ray.webp" : undefined }),
    async () => true,
  );
  expect(some.choices.map(({ picture }) => picture)).toEqual([undefined, undefined]);
  const all = hudCheck(
    REVIEW,
    "Main",
    (name) => ({ name, picture: `${name}.webp` }),
    async () => true,
  );
  expect(all.choices[1].picture).toBe("toonhud.webp");
});

it("names the folders and what they become", () => {
  const plan = [{ from: "materials", to: "custom-materials" }];
  const check = folderCheck({ id: "m", name: "Main" }, ["materials"], plan, null, async () => true);
  expect(check.title).toBe("TF2 can't load a folder of Main");
  expect(check.files).toEqual(["materials → custom-materials"]);
});
