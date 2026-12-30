import type { ModRecord, ParticleSource, PreloaderStatusPayload } from "./bridge";
import { PREVIEW_MODS_STATUS } from "./mods-ui";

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

/** Stands in for what an author made. */
const AUTHORS_PICTURE = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 270"><rect width="480" height="270" fill="#3a3632"/><text x="240" y="145" fill="#a69c92" font-family="sans-serif" font-size="24" text-anchor="middle">Author\'s picture</text></svg>',
)}`;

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
      [`${HEALING.id}|${HEALING.installedAt}|wide`, AUTHORS_PICTURE],
      [`${TRAILS.id}|${TRAILS.installedAt}|wide`, AUTHORS_PICTURE],
    ],
  };
}
