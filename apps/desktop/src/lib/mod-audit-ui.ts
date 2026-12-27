import type { ModContentAudit, ModRecord, PackContent, PreloaderStatusPayload } from "./bridge";

/** Content expectations only: a static path scan cannot verify in-game results. */
export function packCasualNote(
  pack: PackContent | undefined,
  mod: ModRecord | undefined,
  payload: PreloaderStatusPayload | null,
): string {
  if (!pack || !payload?.contentAudit) return "Casual check unavailable.";
  const notes: string[] = [];
  if (payload.contentAudit.incomplete.length) notes.push("Some files could not be checked.");
  if (pack.restrictedSounds || pack.soundScripts.length) {
    const what = [
      pack.restrictedSounds ? "sounds" : "",
      pack.soundScripts.length ? "sound scripts" : "",
    ]
      .filter(Boolean)
      .join(" and ");
    notes.push(`Its ${what} don't load on Casual.`);
  }
  if (pack.exemptHitSounds) notes.push("Its hit and kill sounds work on Casual.");
  if (pack.modelsMaterials) {
    notes.push(
      payload.profilePreload && payload.preloadLaunchInSteam && payload.status.gameinfoBypassed
        ? "Its models and textures should load on Casual."
        : "Its models and textures need Preload on launch and Material bypass.",
    );
  }
  if (pack.particles) {
    const source = mod && payload.profileParticleSources?.find((value) => value.modId === mod.id);
    if (source?.unavailableReason) notes.push(`${source.unavailableReason}`);
    else if (source && payload.status.profileParticleMods?.includes(source.modId))
      notes.push("Its particles are on in Casual setup.");
    else notes.push("Its particles load on Casual only when they are on in Casual setup.");
  }
  if (pack.other) notes.push("Some of its files weren't checked.");
  if (!notes.length) notes.push("Casual doesn't block anything in it.");
  return notes.join(" ");
}

/** What keeps this pack from working on Casual, short enough for its line; null when nothing does. */
export function packCasualProblem(
  pack: PackContent | undefined,
  mod: ModRecord,
  payload: PreloaderStatusPayload | null,
): string | null {
  if (!pack) return null;
  if (pack.restrictedSounds) return "Sounds don't load on Casual";
  if (pack.soundScripts.length) return "Sound scripts don't load on Casual";
  const source = payload?.profileParticleSources?.find((value) => value.modId === mod.id);
  return pack.particles && source?.unavailableReason ? "Particles can't load on Casual" : null;
}

export type PackAuditNote = {
  /** Not a file execs can switch off or copy. */
  unusable?: boolean;
  problem: string | null;
  /** Everything the check says about the pack; null when it wasn't checked. */
  note: string | null;
};

export function packAuditNotes(
  mods: ModRecord[],
  payload: PreloaderStatusPayload | null,
): Record<string, PackAuditNote> {
  return Object.fromEntries(
    mods
      .filter((mod) => !mod.inactivePack)
      .map((mod) => {
        const unusable = payload?.contentAudit?.unusable?.find((entry) => entry.pack === mod.pack);
        if (unusable) {
          return [
            mod.id,
            {
              unusable: true,
              problem: unusable.damaged ? "Damaged: part of the file is missing" : null,
              note: unusable.damaged
                ? "Remove it, then add it again."
                : "execs can't switch this file off, only remove it.",
            },
          ];
        }
        const pack = payload?.contentAudit?.packs.find((entry) => entry.pack === mod.pack);
        return [
          mod.id,
          {
            problem: packCasualProblem(pack, mod, payload),
            note: pack ? packCasualNote(pack, mod, payload) : null,
          },
        ];
      }),
  );
}

/** What holds for the packs together, so no pack has to repeat it. */
export function packsCasualState(
  mods: ModRecord[],
  payload: PreloaderStatusPayload | null,
): "unchecked" | "needsSetup" | null {
  const audit = payload?.contentAudit;
  const names = new Set(mods.filter((mod) => !mod.inactivePack).map((mod) => mod.pack));
  if (!audit || names.size === 0) return null;
  const packs = audit.packs.filter((pack) => names.has(pack.pack));
  if (packs.length === 0) return "unchecked";
  const ready =
    payload.profilePreload && payload.preloadLaunchInSteam && payload.status.gameinfoBypassed;
  return !ready && packs.some((pack) => pack.modelsMaterials) ? "needsSetup" : null;
}

/** Packs that share files, mix a model's parts or replace TF2's sound scripts. */
export function fileCheckFindings(audit: ModContentAudit | undefined): number {
  if (!audit) return 0;
  return (
    audit.overlaps.length +
    audit.splitModels.length +
    audit.packs.filter((pack) => pack.soundScripts.length > 0).length
  );
}
