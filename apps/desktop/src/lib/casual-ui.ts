import type { Api } from "./api";
import type { PreloaderStatusPayload } from "./bridge";
import type { ParticleConflict, ParticleProvider } from "./mods-ui";

// ---------------------------------------------------------------------------
// What a mod's particles change
// ---------------------------------------------------------------------------

export type ParticleKind = "rockets" | "explosions" | "healing" | "blood" | "crits";

const PARTICLE_KINDS: readonly { kind: ParticleKind; label: string; files: RegExp }[] = [
  { kind: "rockets", label: "Rocket trails", files: /^rocket/ },
  { kind: "explosions", label: "Explosions", files: /explo|bigboom|stickybomb/ },
  { kind: "healing", label: "Healing beam", files: /^(medicgun|heal)/ },
  { kind: "blood", label: "Blood", files: /blood/ },
  { kind: "crits", label: "Crits", files: /^crit/ },
];

/**
 * What these particle files are for, by their names in TF2. `kind` is null when
 * the mod is mostly about something else, or about nothing in particular.
 */
export function particleSubject(files: readonly string[]): {
  kind: ParticleKind | null;
  label: string;
} {
  // The copies for other graphics settings say nothing new.
  const names = new Set(
    files.map((file) =>
      (file.replace(/\\/g, "/").split("/").pop() ?? file)
        .toLowerCase()
        .replace(/\.pcf$/, "")
        .replace(/_(dx\d+(_slow)?|high)$/, ""),
    ),
  );
  const found = PARTICLE_KINDS.map((entry) => ({
    ...entry,
    count: [...names].filter((name) => entry.files.test(name)).length,
  })).filter(({ count }) => count > 0);
  const most = found.reduce((best, entry) => Math.max(best, entry.count), 0);
  const known = found.reduce((sum, { count }) => sum + count, 0);
  return {
    kind: most * 2 >= names.size ? (found.find(({ count }) => count === most)?.kind ?? null) : null,
    label: [
      ...found.map(({ label }) => label),
      ...(known < names.size ? [known > 0 ? "other effects" : "Effects"] : []),
    ].join(", "),
  };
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
