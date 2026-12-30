import { expect, it, vi } from "vitest";
import type { ModRecord, PreloaderStatusPayload } from "./bridge";
import { modChecks } from "./mod-checks";
import { PREVIEW_MODS_STATUS, PREVIEW_PROFILE_MODS } from "./mods-ui";

const [LOCAL, DOWNLOADED] = PREVIEW_PROFILE_MODS;

function asked(
  more: Partial<PreloaderStatusPayload>,
  status: Partial<PreloaderStatusPayload["status"]> = {},
  { mods = PREVIEW_PROFILE_MODS, running = false }: { mods?: ModRecord[]; running?: boolean } = {},
) {
  const work = {
    onDownload: vi.fn(async () => true),
    onRemove: vi.fn(async () => true),
    onRecover: vi.fn(async () => true),
    onApplyAgain: vi.fn(async () => true),
    onShowInCasual: vi.fn(async () => true),
    onOpenCasual: vi.fn(),
  };
  const payload = {
    ...PREVIEW_MODS_STATUS,
    ...more,
    status: { ...PREVIEW_MODS_STATUS.status, untrackedModified: [], ...status },
  };
  return { work, checks: modChecks(payload, mods, "Main", running, work) };
}
const damaged = (...packs: string[]) => ({
  contentAudit: {
    packs: [],
    overlaps: [],
    splitModels: [],
    incomplete: [],
    omittedDetails: 0,
    unusable: packs.map((pack) => ({ pack, damaged: true })),
  },
});

it("asks nothing while everything works", () => {
  expect(asked({}).checks).toEqual([]);
});

it("downloads a damaged pack again where it came from GameBanana", async () => {
  const { work, checks } = asked(damaged(LOCAL.pack, DOWNLOADED.pack));
  expect(checks.map(({ choices }) => choices.map(({ id }) => id))).toEqual([
    ["remove"],
    ["download", "remove"],
  ]);
  expect(await checks[1].choices[0].run()).toEqual({ said: "Clean Rocket Trails works again" });
  expect(work.onDownload).toHaveBeenCalledWith(DOWNLOADED);
  expect(checks[0].choices[0].forGood).toBe(true);
});

it("leaves out a damaged pack that is off or gone", () => {
  expect(asked(damaged("other.vpk")).checks).toEqual([]);
  const off = { ...DOWNLOADED, inactivePack: "x.off" };
  expect(asked(damaged(DOWNLOADED.pack), {}, { mods: [off] }).checks).toEqual([]);
});

it("finishes an interrupted change also while that keeps the rest busy", () => {
  const [now] = asked({ recoveryRequired: true }).checks;
  expect(now.choices[0]).toMatchObject({ free: true, blocked: undefined });
  const [playing] = asked({ recoveryRequired: true }, {}, { running: true }).checks;
  expect(playing.choices[0].blocked).toBe("Close TF2 first");
});

it("says one thing about Casual setup at a time", async () => {
  const { work, checks } = asked({}, { stale: true, untrackedModified: ["a.pcf"] });
  expect(checks.map(({ id }) => id)).toEqual(["casual:changed"]);
  expect(await checks[0].choices[0].run()).toBeNull();
  expect(work.onOpenCasual).toHaveBeenCalledOnce();
  const gone = asked({}, { stale: true });
  expect(await gone.checks[0].choices[0].run()).toEqual({ said: "Casual setup is back" });
  expect(gone.work.onApplyAgain).toHaveBeenCalledOnce();
});

it("asks to turn the textures on only when an update turned them off", () => {
  const half = { gameinfoBypassed: false };
  expect(asked({ profilePreload: true }, { ...half, gameinfoBypassWanted: false }).checks).toEqual(
    [],
  );
  expect(
    asked({ profilePreload: true }, { ...half, gameinfoBypassWanted: true }).checks[0].id,
  ).toBe("casual:off");
});
