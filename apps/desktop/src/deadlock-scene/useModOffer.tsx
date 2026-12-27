import { useCallback, useEffect, useMemo, useState } from "react";
import { useOpenLink } from "../hooks/useOpenLink";
import type { GameBananaMod } from "../lib/bridge";
import { deadlockInstalledFileIds } from "../lib/deadlock-ui";
import type { ModInstallResult } from "../lib/mods-ui";
import { ModPictures } from "../scene/ModPictures";
import { useSceneInstall } from "../scene/useSceneInstall";
import type { DeadlockPanelHost } from "./panel/host";

const NONE: ReadonlySet<number> = new Set();

/** The GameBanana mod a panel shows over the scene, from its pictures to its install. */
export function useModOffer(
  host: DeadlockPanelHost,
  {
    install: put = host.mods.install,
  }: {
    install?: (mod: GameBananaMod, fileIds: number[]) => Promise<ModInstallResult>;
  } = {},
) {
  const { api, detail, blocked, onAside } = host;
  const openLink = useOpenLink();
  const [shown, show] = useState<GameBananaMod | null>(null);
  const { install, get, choose, cancel, leave } = useSceneInstall(
    api,
    (mod, _fileId, fileIds) => put(mod, fileIds),
    // The pictures stay when they show another mod by now.
    (mod) => show((current) => (current?.id === mod.id ? null : current)),
    "deadlock",
  );
  const close = useCallback(() => {
    show(null);
    leave();
  }, [leave]);
  const files = useMemo(() => deadlockInstalledFileIds(detail.mods), [detail.mods]);
  const have = shown ? (files.get(`${shown.section}:${shown.id}`) ?? NONE) : NONE;

  useEffect(() => {
    if (!shown) return;
    onAside(
      <ModPictures
        key={`${shown.section}:${shown.id}`}
        game="deadlock"
        mod={shown}
        install={install?.id === shown.id ? install : null}
        blocked={
          blocked ??
          (install?.at === "installing" && install.id !== shown.id
            ? "Another mod is still installing."
            : null)
        }
        installed={have.size > 0}
        several={{ have, onChoose: (ids) => void choose(shown, ids) }}
        onGet={() => void get(shown, have.size > 0)}
        onChoose={(id) => void choose(shown, id)}
        onCancel={(fileId) => cancel(shown, fileId)}
        onOpen={() => void openLink(shown.url)}
        onClose={close}
      />,
      close,
    );
  }, [shown, install, blocked, have, get, choose, cancel, close, onAside, openLink]);
  // Only what this panel put there is taken away.
  useEffect(() => {
    if (!shown) return;
    return () => onAside(null);
  }, [shown, onAside]);

  return {
    shown,
    install,
    show: useCallback(
      (mod: GameBananaMod | null) => {
        leave();
        show(mod);
      },
      [leave],
    ),
  };
}
