import type { AbsorbDelta, CustomFolderRepair, HudOwnershipReview, PackDecision } from "./bridge";
import { type Check, type CheckGroup, type CheckSource, GROUP_FROM, type Said } from "./checks";

/** Answers for the missing cfgs as a whole; a pack name never contains a slash. */
export const CFG_FILES = "tf/cfg";

const counted = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

export type PackWork = {
  answer: (decisions: PackDecision[]) => Promise<boolean>;
  /** Takes back a "keep". */
  reopen: (pack: string) => Promise<boolean>;
};

/** One question for each custom pack that the profile and TF2 don't agree on. */
export function packChecks(
  delta: AbsorbDelta,
  profile: string,
  nameOf: (pack: string) => string,
  { answer, reopen }: PackWork,
): CheckSource {
  const settle = async (
    decisions: PackDecision[],
    said: string,
    undo?: Said["undo"],
  ): Promise<Said | null> => ((await answer(decisions)) ? { said, undo } : null);
  const added = delta.packsAdded.map((pack): Check => {
    const name = nameOf(pack);
    return {
      id: `added:${pack}`,
      icon: "pack",
      title: `${name} is new in TF2`,
      why: `${profile} doesn't have it yet.`,
      files: [`tf/custom/${pack}`],
      choices: [
        {
          id: "add",
          label: `Add it to ${profile}`,
          note: `In TF2 only while ${profile} is active`,
          run: () => settle([{ pack, choice: "add" }], `${name} is in ${profile}`),
        },
        {
          id: "keep",
          label: "Leave it in TF2",
          note: "You can't switch profiles while it is there",
          run: () =>
            settle([{ pack, choice: "keep" }], `${name} stays in TF2 only`, () => reopen(pack)),
        },
      ],
    };
  });
  const gone = delta.packsRemoved.map((pack): Check => {
    const name = nameOf(pack);
    return {
      id: `gone:${pack}`,
      icon: "pack",
      title: `${name} is gone from TF2`,
      why: `${profile} still has its copy.`,
      files: [`tf/custom/${pack}`],
      choices: [
        {
          id: "restore",
          label: "Put it back",
          run: () => settle([{ pack, choice: "restore" }], `${name} is back in TF2`),
        },
        {
          id: "keep",
          label: "Leave it out for now",
          note: `Comes back the next time you switch to ${profile}`,
          run: () =>
            settle([{ pack, choice: "keep" }], `${name} stays out for now`, () => reopen(pack)),
        },
        {
          id: "remove",
          label: `Delete ${profile}'s copy`,
          forGood: true,
          run: () => settle([{ pack, choice: "remove" }], `${name} deleted from ${profile}`),
        },
      ],
    };
  });
  const missing = delta.cfgsMissing;
  const one = missing.length === 1;
  const cfgs: Check[] =
    missing.length === 0
      ? []
      : [
          {
            id: "cfgs",
            icon: "file",
            title: one
              ? `${missing[0].split("/").pop()} is gone from TF2`
              : `${missing.length} cfg files are gone from TF2`,
            why: `${profile} still has ${one ? "its copy" : "its copies"}.`,
            files: missing,
            choices: [
              {
                id: "restore",
                label: one ? "Put it back" : "Put them back",
                run: () =>
                  settle(
                    [{ pack: CFG_FILES, choice: "restore" }],
                    `${counted(missing.length, "cfg file")} back in TF2`,
                  ),
              },
              {
                id: "remove",
                label: `Delete ${profile}'s ${one ? "copy" : "copies"}`,
                forGood: true,
                run: () =>
                  settle(
                    [{ pack: CFG_FILES, choice: "remove" }],
                    `${counted(missing.length, "cfg file")} deleted from ${profile}`,
                  ),
              },
            ],
          },
        ];
  const groups: CheckGroup[] = [];
  if (added.length >= GROUP_FROM)
    groups.push({
      id: "added",
      title: `${added.length} new packs`,
      of: added.map(({ id }) => id),
      choice: {
        id: "add-all",
        label: `Add them all to ${profile}`,
        run: () =>
          settle(
            delta.packsAdded.map((pack) => ({ pack, choice: "add" })),
            `${added.length} packs are in ${profile}`,
          ),
      },
    });
  if (gone.length >= GROUP_FROM)
    groups.push({
      id: "gone",
      title: `${gone.length} missing packs`,
      of: gone.map(({ id }) => id),
      choice: {
        id: "restore-all",
        label: "Put them all back",
        run: () =>
          settle(
            delta.packsRemoved.map((pack) => ({ pack, choice: "restore" })),
            `${gone.length} packs are back in TF2`,
          ),
      },
    });
  return { checks: [...added, ...gone, ...cfgs], groups };
}

const listed = (names: readonly string[]) =>
  names.length < 2 ? names.join() : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** TF2 uses some folder names itself, so a pack with one of them never loads. */
export function folderCheck(
  profile: { id: string; name: string },
  folders: readonly string[],
  plan: readonly CustomFolderRepair[] | null,
  problem: string | null,
  onRename: () => Promise<boolean>,
): Check {
  const one = folders.length === 1;
  return {
    id: `folders:${profile.id}`,
    icon: "folder",
    title: `TF2 can't load ${one ? "a folder" : counted(folders.length, "folder")} of ${profile.name}`,
    why: `TF2 uses the ${one ? "name" : "names"} ${listed(folders)} itself.`,
    files: plan?.map(({ from, to }) => `${from} → ${to}`),
    problem,
    choices: [
      {
        id: "rename",
        label: one ? "Rename it" : "Rename them",
        note: "The files inside stay the same",
        run: async () =>
          (await onRename())
            ? { said: one ? "The folder has a new name" : "The folders have new names" }
            : null,
      },
    ],
  };
}

/** A profile has one HUD; the player picks which. */
export function hudCheck(
  review: HudOwnershipReview,
  profile: string,
  hudOf: (folder: string) => { name: string; picture?: string },
  onUse: (folder: string) => Promise<boolean>,
): Check {
  const { candidates, selectedHud, managedOptionFiles, resetOptions } = review;
  const huds = candidates.map((candidate) => ({ ...candidate, ...hudOf(candidate.folder) }));
  // Half of them with a picture says less than none.
  const pictured = huds.every(({ picture }) => picture);
  const resets = (folder: string) =>
    resetOptions || (folder !== selectedHud && managedOptionFiles.length > 0);
  return {
    id: `hud:${review.profileId}`,
    title: `Which HUD should ${profile} use?`,
    why:
      huds.length === 2
        ? "There are two, and only one can work."
        : `There ${huds.length === 1 ? "is one" : `are ${huds.length}`}, and none is picked yet.`,
    files: huds.some(({ folder }) => resets(folder)) ? managedOptionFiles : undefined,
    pair: true,
    foot: huds.length > 1 ? "The other one is kept as a copy under HUD." : undefined,
    choices: huds.map(({ folder, name, picture, source }) => ({
      id: folder,
      label: name,
      note: [
        folder === selectedHud
          ? `${profile} uses it now`
          : source === "live"
            ? "New in TF2"
            : `Saved in ${profile}`,
        ...(resets(folder) ? ["HUD options start afresh"] : []),
      ].join(" · "),
      picture: pictured ? picture : undefined,
      on: folder === selectedHud,
      run: async () => ((await onUse(folder)) ? { said: `${profile} uses ${name}` } : null),
    })),
  };
}
