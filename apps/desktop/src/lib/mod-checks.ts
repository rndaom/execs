import type { ModRecord, PreloaderStatusPayload } from "./bridge";
import { casualState } from "./casual-ui";
import type { Check, CheckChoice } from "./checks";

export type ModCheckWork = {
  onDownload: (mod: ModRecord) => Promise<boolean>;
  onRemove: (mod: ModRecord) => Promise<boolean>;
  onRecover: () => Promise<boolean>;
  /** Applies the Casual setup that TF2 took out. */
  onApplyAgain: () => Promise<boolean>;
  onShowInCasual: () => Promise<boolean>;
  onOpenCasual: () => void;
};

/** Packs that TF2 can't read, and what an update or a crash did to Casual setup. */
export function modChecks(
  payload: PreloaderStatusPayload | null,
  mods: readonly ModRecord[],
  profile: string,
  running: boolean,
  work: ModCheckWork,
): Check[] {
  if (!payload) return [];
  const { status, contentAudit } = payload;
  const checks: Check[] = [];
  for (const { pack } of contentAudit?.unusable?.filter(({ damaged }) => damaged) ?? []) {
    const mod = mods.find((entry) => entry.pack === pack && !entry.inactivePack);
    if (!mod) continue;
    const again: CheckChoice[] =
      mod.source.kind === "gamebanana"
        ? [
            {
              id: "download",
              label: "Download it again",
              note: "From GameBanana",
              run: async () =>
                (await work.onDownload(mod)) ? { said: `${mod.name} works again` } : null,
            },
          ]
        : [];
    checks.push({
      id: `damaged:${mod.id}`,
      icon: "damaged",
      title: `${mod.name} is damaged`,
      why: "TF2 can't read it, so it does nothing.",
      files: [`tf/custom/${pack}`],
      choices: [
        ...again,
        {
          id: "remove",
          label: "Remove it",
          forGood: true,
          run: async () =>
            (await work.onRemove(mod)) ? { said: `${mod.name} removed from ${profile}` } : null,
        },
      ],
    });
  }
  const open: CheckChoice = {
    id: "open",
    label: "Open Casual setup",
    free: true,
    run: async () => {
      work.onOpenCasual();
      return null;
    },
  };
  if (payload.recoveryRequired)
    checks.push({
      id: "casual:recover",
      icon: "damaged",
      title: "A Casual setup change was interrupted",
      why: "Nothing else can change before it is finished.",
      choices: [
        {
          id: "finish",
          label: "Finish it",
          // It is what keeps everything else busy.
          free: true,
          blocked: running ? "Close TF2 first" : undefined,
          run: async () => ((await work.onRecover()) ? { said: "Casual setup is complete" } : null),
        },
      ],
    });
  else if (payload.repairInProgress)
    checks.push({
      id: "casual:repair",
      icon: "file",
      title: "Steam is checking TF2's files",
      why: "Casual setup needs to know when it is done.",
      choices: [open],
    });
  else if (status.untrackedModified.length > 0) {
    const count = status.untrackedModified.length;
    checks.push({
      id: "casual:changed",
      icon: "file",
      title: `Something else changed ${count === 1 ? "a file" : `${count} files`} of TF2`,
      why: `Casual setup needs ${count === 1 ? "it" : "them"} as Steam delivers ${count === 1 ? "it" : "them"}.`,
      files: status.untrackedModified,
      choices: [open],
    });
  } else if (status.stale)
    checks.push({
      id: "casual:stale",
      icon: "off",
      title: "Your Casual setup is gone from TF2",
      why: "The last TF2 update removed it.",
      choices: [
        {
          id: "apply",
          label: "Put it back",
          run: async () => ((await work.onApplyAgain()) ? { said: "Casual setup is back" } : null),
        },
      ],
    });
  else if (casualState(payload) === "half" && status.gameinfoBypassWanted)
    checks.push({
      id: "casual:off",
      icon: "off",
      title: "Your mods are only partly on in Casual",
      why: "The last TF2 update turned off their textures in a match.",
      choices: [
        {
          id: "on",
          label: "Turn them back on",
          run: async () =>
            (await work.onShowInCasual()) ? { said: "Mods show in Casual again" } : null,
        },
      ],
    });
  return checks;
}
