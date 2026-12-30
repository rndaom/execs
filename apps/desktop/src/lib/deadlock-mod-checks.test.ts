import { expect, it, vi } from "vitest";
import type { DeadlockModConflict, DeadlockModView } from "./bridge";
import { deadlockModChecks } from "./deadlock-mod-checks";

const mod = (id: string, more: Partial<DeadlockModView> = {}) =>
  ({ id, name: id.toUpperCase(), enabled: true, ...more }) as DeadlockModView;
const conflict = (winnerId: string, loserId: string, sharedCount = 2) =>
  ({
    winnerId,
    loserId,
    sharedCount,
    samplePaths: ["panorama/a.css"],
  }) as unknown as DeadlockModConflict;

function setup(mods: DeadlockModView[], conflicts: DeadlockModConflict[] = []) {
  const settled = new Set<string>();
  const change = vi.fn(async () => true);
  const source = (now = conflicts) =>
    deadlockModChecks("dl-main", mods, now, {
      change,
      isSettled: (key) => settled.has(key),
      settle: (...keys) => {
        for (const key of keys) settled.add(key);
      },
      unsettle: (...keys) => {
        for (const key of keys) settled.delete(key);
      },
    });
  return { change, source };
}

it("lets the player pick the winner, once for each pair", async () => {
  const { change, source } = setup([mod("a"), mod("b"), mod("c")], [conflict("a", "c")]);
  const [clash] = source().checks;
  expect(clash.why).toContain("the same 2 files");
  expect(clash.files).toEqual(["panorama/a.css", "and 1 more"]);
  expect(clash.choices.map(({ label, on, note }) => [label, on, note])).toEqual([
    ["A", true, "Wins now"],
    ["C", undefined, undefined],
  ]);
  const said = await clash.choices[1].run();
  expect(change).toHaveBeenCalledWith({ order: ["c", "a", "b"] }, "C");
  expect(said?.said).toBe("C wins");
  // The new winner was the player's own choice.
  expect(source([conflict("c", "a")]).checks).toEqual([]);
  expect(await said?.undo?.()).toBe(true);
  expect(change).toHaveBeenLastCalledWith({ order: ["a", "b", "c"] }, "C");
  expect(source().checks).toHaveLength(1);
});

it("keeps the question when the order could not be saved", async () => {
  const { change, source } = setup([mod("a"), mod("b")], [conflict("a", "b")]);
  change.mockResolvedValue(false);
  expect(await source().checks[0].choices[1].run()).toBeNull();
  expect(source([conflict("b", "a")]).checks).toHaveLength(1);
});

it("remembers what stays as it is without changing a file", async () => {
  const { change, source } = setup([mod("a"), mod("b")], [conflict("a", "b")]);
  const said = await source().checks[0].choices[0].run();
  expect(change).not.toHaveBeenCalled();
  expect(source().checks).toEqual([]);
  await said?.undo?.();
  expect(source().checks).toHaveLength(1);
});

it("offers one answer for three pairs or more", async () => {
  const mods = ["a", "b", "c", "d"].map((id) => mod(id));
  const two = [conflict("a", "b"), conflict("a", "c")];
  expect(setup(mods, two).source().groups).toEqual([]);
  const { source } = setup(mods, [...two, conflict("a", "d")]);
  const [group] = source().groups ?? [];
  expect(group.of).toHaveLength(3);
  await group.choice.run();
  expect(source().checks).toEqual([]);
});

it("ignores mods that are off", () => {
  const mods = [mod("a"), mod("b", { enabled: false })];
  expect(setup(mods, [conflict("a", "b")]).source().checks).toEqual([]);
});

it("offers to turn off mods that an update left behind", async () => {
  const layoutIssues = [{ layoutPath: "top_bar.vxml_c", missingIds: ["x"] }];
  const { change, source } = setup([mod("a", { layoutIssues }), mod("b")]);
  const [old] = source().checks;
  expect(old.title).toBe("A is older than Deadlock's last update");
  const said = await old.choices[0].run();
  expect(change).toHaveBeenLastCalledWith({ switches: [{ id: "a", enabled: false }] }, "A");
  await said?.undo?.();
  expect(change).toHaveBeenLastCalledWith({ switches: [{ id: "a", enabled: true }] }, "A");
  await old.choices[1].run();
  expect(source().checks).toEqual([]);
});
