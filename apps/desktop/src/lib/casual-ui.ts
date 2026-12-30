import type { Api } from "./api";
import type { PreloaderStatusPayload } from "./bridge";
import type { ParticleConflict, ParticleProvider } from "./mods-ui";

// ---------------------------------------------------------------------------
// What a mod's particles change
// ---------------------------------------------------------------------------

const PARTICLE_KINDS: readonly { label: string; files: RegExp }[] = [
  { label: "Rocket trails", files: /^rocket/ },
  { label: "Explosions", files: /explo|bigboom|stickybomb/ },
  { label: "Healing beam", files: /^(medicgun|heal)/ },
  { label: "Blood", files: /blood/ },
  { label: "Crits", files: /^crit/ },
];

/** What these particle files are for, by their names in TF2. */
export function particleSubject(files: readonly string[]): string {
  const names = files.map((file) =>
    (file.replace(/\\/g, "/").split("/").pop() ?? file).toLowerCase(),
  );
  const found = PARTICLE_KINDS.filter(({ files: its }) => names.some((name) => its.test(name)));
  const known = names.every((name) => found.some(({ files: its }) => its.test(name)));
  return [
    ...found.map(({ label }) => label),
    ...(known && found.length > 0 ? [] : [found.length > 0 ? "other effects" : "Effects"]),
  ].join(", ");
}

// ---------------------------------------------------------------------------
// Overlapping files
// ---------------------------------------------------------------------------

export type ParticleOverlap = {
  files: string[];
  providers: ParticleProvider[];
  winner: ParticleProvider;
};

/** One entry for all files that the same mods share, because a choice between them holds for all. */
export function particleOverlaps(conflicts: readonly ParticleConflict[]): ParticleOverlap[] {
  const groups = new Map<string, ParticleOverlap>();
  for (const { file, providers, winner } of conflicts) {
    const key = JSON.stringify(providers.map((provider) => provider.key));
    const group = groups.get(key);
    if (group) group.files.push(file);
    else groups.set(key, { files: [file], providers, winner });
  }
  return [...groups.values()];
}

// ---------------------------------------------------------------------------
// Show mods in Casual
// ---------------------------------------------------------------------------

/**
 * Showing mods in Casual takes two things: this profile loads them when TF2
 * starts, and gameinfo.txt lets them stay in a match. `half` is a profile that
 * loads them without the second one. The file is the same for all profiles, so
 * one that doesn't load them is off, whatever the file says.
 */
export function casualState(payload: PreloaderStatusPayload | null): "off" | "half" | "on" {
  if (!payload?.profilePreload) return "off";
  return payload.status.gameinfoBypassed ? "on" : "half";
}

type CasualApi = Pick<Api, "setProfilePreload" | "setGameinfoBypass">;

/**
 * Turns both on or off, each only where it isn't already. Loading comes first
 * and goes last, so what an interruption leaves is `half`, which the page shows.
 */
export async function showModsInCasual(
  api: CasualApi,
  payload: PreloaderStatusPayload,
  show: boolean,
  onChanged: (payload: PreloaderStatusPayload) => void,
): Promise<void> {
  const { status } = payload;
  if (show) {
    if (!payload.profilePreload || !payload.preloadLaunchInSteam)
      onChanged(await api.setProfilePreload(true));
    if (!status.gameinfoBypassed) onChanged(await api.setGameinfoBypass(true));
    return;
  }
  let failed: { reason: unknown } | null = null;
  if (status.gameinfoFound && (status.gameinfoBypassed || status.gameinfoBypassWanted)) {
    try {
      onChanged(await api.setGameinfoBypass(false));
    } catch (reason) {
      // A gameinfo.txt that can't be put back must not keep the mods on.
      failed = { reason };
    }
  }
  if (payload.profilePreload) onChanged(await api.setProfilePreload(false));
  if (failed) throw failed.reason;
}

/** Which of TF2's own files this changes, before the first change and after it. */
export function changedFilesLine(payload: PreloaderStatusPayload | null): string {
  const particles = payload?.status.patchedFiles.length ?? 0;
  const gameinfo = payload?.status.gameinfoBypassed === true;
  if (particles === 0 && !gameinfo)
    return "This changes TF2's particle files and gameinfo.txt, and TF2 opens a map for a moment when it starts. execs keeps the originals.";
  const what = [
    particles > 0 ? `${particles} of TF2's particle files` : null,
    gameinfo ? (particles > 0 ? "gameinfo.txt" : "TF2's gameinfo.txt") : null,
  ].filter(Boolean);
  const several = particles > 1 || what.length > 1;
  return `${what.join(" and ")} ${several ? "are" : "is"} changed. execs keeps the ${several ? "originals" : "original"}.`;
}
