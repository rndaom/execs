import type { AbsorbDelta, PackAction, PackDecision } from "./bridge";

/** Answers for the missing cfgs as a whole; a pack name never contains a slash. */
export const CFG_FILES = "tf/cfg";

/** An answer still to give is null. */
export type PackAnswer = { pack: string; choice: PackAction | null };

/**
 * What the review starts with. A missing pack has no answer yet: one of them
 * deletes its only copy, so the player always chooses there.
 */
export function packAnswers(delta: AbsorbDelta): PackAnswer[] {
  return [
    ...delta.packsAdded.map((pack) => ({ pack, choice: "add" as const })),
    ...delta.packsRemoved.map((pack) => ({ pack, choice: null })),
    ...(delta.cfgsMissing.length > 0 ? [{ pack: CFG_FILES, choice: "restore" as const }] : []),
  ];
}

/** The decisions once every pack has an answer, or null before that. */
export function packDecisions(answers: readonly PackAnswer[]): PackDecision[] | null {
  const decisions = answers.flatMap(({ pack, choice }) => (choice ? [{ pack, choice }] : []));
  return decisions.length === answers.length ? decisions : null;
}

export function packConsequence(action: PackAction, added: boolean): string {
  switch (action) {
    case "add":
      return "In TF2 only while this profile is active.";
    case "remove":
      return "Switching back won't bring it back.";
    case "restore":
      return "Puts it back in TF2 now.";
    case "keep":
      return added
        ? "Not saved. You can't switch profiles until you add it or take it out of TF2."
        : "Stays out of TF2 for now. Switching away and back restores it.";
  }
}
