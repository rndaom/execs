import type { ProfileLibraryState } from "../../hooks/useProfileLibrary";
import type { Check } from "../../lib/checks";
import { folderCheck } from "../../lib/pack-checks";
import { CheckAsk } from "../checks/Checks";

function handoffCheck(profiles: ProfileLibraryState, onOpenProfiles: () => void): Check | null {
  const { switchHandoff: handoff, library } = profiles;
  if (!handoff) return null;
  const name =
    library?.profiles.find(({ id }) => id === library.activeProfileId)?.name ?? "the profile";
  if (handoff.kind === "kept")
    return {
      id: "kept",
      icon: "pack",
      title: `Add these packs to ${name}?`,
      why: handoff.message,
      choices: [
        {
          id: "add",
          label: `Add them to ${name}`,
          run: async () =>
            (await profiles.captureKeptPacks()) ? { said: `They are in ${name}` } : null,
        },
      ],
    };
  return {
    id: "retained",
    icon: "pack",
    title: "Save this setup first",
    why: handoff.message,
    choices: [
      {
        id: "profiles",
        label: "Open profiles",
        free: true,
        run: async () => {
          profiles.dismissSwitchHandoff();
          onOpenProfiles();
          return null;
        },
      },
    ],
  };
}

function retiredCheck(profiles: ProfileLibraryState): Check | null {
  const review = profiles.retiredCasualReview;
  if (!review) return null;
  const gone = [
    ...review.addonsToRemove,
    ...review.particleModsToRemove.map((name) => name.replace(/_/g, " ")),
  ];
  return {
    id: "retired",
    icon: "pack",
    title: `${review.name} has ${gone.length === 1 ? "a mod" : `${gone.length} mods`} that can't be installed`,
    why: `execs no longer downloads ${gone.length > 3 ? "them" : new Intl.ListFormat("en").format(gone)}, and this computer has no copy.`,
    files: gone.length > 3 ? gone : undefined,
    foot: "Its other mods stay.",
    problem: review.error,
    choices: [
      {
        id: "remove",
        label: "Remove them and switch",
        run: async () =>
          (await profiles.confirmRetiredCasualReview())
            ? { said: `${review.name} is active` }
            : null,
      },
    ],
  };
}

/** Questions in the way of a switch, or of what was picked in the profile menu. */
export function ProfileQuestions({
  profiles,
  switchHud,
  onForgetHud,
  onOpenProfiles,
}: {
  profiles: ProfileLibraryState;
  switchHud: Check | null;
  onForgetHud?: () => void;
  onOpenProfiles: () => void;
}) {
  const repair = profiles.folderRepair;
  return (
    <>
      <CheckAsk
        testId="folder-repair-review"
        check={
          repair &&
          folderCheck(
            repair,
            repair.plan.map(({ from }) => from),
            repair.plan,
            repair.error ?? null,
            () => profiles.repairFolders(repair.id, repair.plan),
          )
        }
        onClose={profiles.cancelFolderRepair}
      />
      <CheckAsk
        testId="switch-handoff-prompt"
        check={handoffCheck(profiles, onOpenProfiles)}
        onClose={profiles.dismissSwitchHandoff}
      />
      <CheckAsk
        testId="retired-casual-review"
        check={retiredCheck(profiles)}
        onClose={profiles.cancelRetiredCasualReview}
      />
      <CheckAsk testId="switch-hud" check={switchHud} onClose={() => onForgetHud?.()} />
    </>
  );
}
