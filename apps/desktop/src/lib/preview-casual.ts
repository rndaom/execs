import type { ModRecord, ParticleSource, PreloaderStatusPayload } from "./bridge";
import { PREVIEW_MODS_STATUS } from "./mods-ui";
import { COMFIG_MODULE_PREVIEWS } from "./tf2-previews";

const mod = (id: string, name: string, listing?: number): ModRecord => ({
  id,
  name,
  source: listing
    ? { kind: "gamebanana", id: listing, url: `https://gamebanana.com/mods/${listing}` }
    : { kind: "local" },
  pack: `${id}.vpk`,
  files: 6,
  bytes: 4_200_000,
  installedAt: "2026-09-01T09:20:00Z",
});

const HEALING = mod("gb-601", "Soft Healing Beam", 601);
const TRAILS = mod("gb-602", "Clean Rocket Trails", 602);
const SMOKE = mod("gb-603", "No Explosion Smoke", 603);

/** Mods with and without a picture, and with `problems` everything that can be wrong at once. */
export function previewCasual(problems: boolean): {
  mods: ModRecord[];
  sources: ParticleSource[];
  payload: PreloaderStatusPayload;
  pictures: [key: string, picture: string][];
} {
  const mods = [
    HEALING,
    TRAILS,
    SMOKE,
    mod("rockets", "my_rockets"),
    mod("blood", "Less blood"),
    mod("mixed", "Everything a little nicer"),
  ];
  const files: Record<string, string[]> = {
    [HEALING.id]: ["medicgun_beam.pcf", "medicgun_beam_dx80.pcf"],
    [TRAILS.id]: ["rockettrail.pcf", "rockettrail_dx80.pcf"],
    [SMOKE.id]: ["explosion.pcf", "bigboom.pcf"],
    rockets: ["rockettrail.pcf", "rocketbackblast.pcf"],
    blood: ["blood_impact.pcf", ...(problems ? ["blood_trail_new.pcf"] : [])],
    mixed: ["muzzle_flash.pcf", "crit.pcf", "water.pcf", "smoke_blackbillow.pcf"],
  };
  const sources = mods.map(({ id, name }) => ({
    modId: id,
    name,
    pcfFiles: files[id],
    unavailableReason:
      problems && id === "blood"
        ? "Can't load on Casual: blood_trail_new.pcf isn't among TF2's own particle files."
        : undefined,
  }));
  // A different place for each, as authors' pictures are.
  const place = (id: string) => {
    const { media } = COMFIG_MODULE_PREVIEWS[id];
    return media.kind === "image" ? media.afterSrc : "";
  };
  return {
    mods,
    sources,
    payload: {
      ...PREVIEW_MODS_STATUS,
      preloadLaunchInSteam: !problems,
      profileParticleSources: sources,
      status: {
        ...PREVIEW_MODS_STATUS.status,
        gameinfoBypassed: !problems,
        gameinfoBypassWanted: true,
        particleMods: problems ? ["Toon_Pack"] : [],
        profileParticleMods: problems ? [TRAILS.id, "rockets"] : [HEALING.id, "rockets"],
        skipped: problems ? PREVIEW_MODS_STATUS.status.skipped : [],
        untrackedModified: problems ? PREVIEW_MODS_STATUS.status.untrackedModified : [],
      },
    },
    pictures: [
      [`${HEALING.id}|${HEALING.installedAt}|wide`, place("texture_quality")],
      [`${TRAILS.id}|${TRAILS.installedAt}|wide`, place("3dsky")],
      [`${SMOKE.id}|${SMOKE.installedAt}|wide`, place("anti_aliasing")],
    ],
  };
}
