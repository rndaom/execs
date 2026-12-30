import { useCallback, useEffect, useRef, useState } from "react";
import type { Api } from "../lib/api";
import {
  type CustomFolderRepair,
  type HudCatalogEntry,
  type HudOwnershipReview,
  invokeErrorMessage,
  type LaunchSyncStatus,
} from "../lib/bridge";
import { type Check, type CheckSource, type ChecksStore, useAddChecks } from "../lib/checks";
import { hudPictures, hudShownName } from "../lib/hud-ui";
import { launchCheck } from "../lib/launch-checks";
import { folderCheck, hudCheck, packChecks } from "../lib/pack-checks";
import type { SetOperationError } from "./useOperationErrors";
import type { ProfileLibraryState } from "./useProfileLibrary";

/** The name a pack has on the Mods page, or its file name. */
function usePackNames(api: Api, delta: ProfileLibraryState["packChanges"]) {
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const wanted = delta !== null;
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    void api
      .getActiveProfileDetail()
      .then((detail) => {
        if (current) setNames(new Map((detail?.mods ?? []).map(({ pack, name }) => [pack, name])));
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [api, wanted]);
  return (pack: string) => names.get(pack) ?? pack.replace(/\.vpk$/i, "");
}

/** What TF2 asks the player: the list's questions, and those in the way of something else. */
export function useTf2Checks({
  api,
  store,
  active,
  profiles,
  launchSync,
  guard,
  setError,
  setBusy,
  onHudUsed,
  onLaunchSaved,
}: {
  api: Api;
  store: ChecksStore;
  /** TF2 is the game on screen and its profiles are open. */
  active: boolean;
  profiles: ProfileLibraryState;
  launchSync: LaunchSyncStatus | null;
  /** Saves what still waits first; null when the player stays. */
  guard: <T>(work: () => Promise<T>) => Promise<T | null>;
  setError: SetOperationError;
  setBusy: (busy: boolean) => void;
  onHudUsed: () => Promise<void>;
  onLaunchSaved: () => Promise<void>;
}) {
  const { library } = profiles;
  const own = library?.profiles.find(({ id }) => id === library.activeProfileId) ?? null;
  const nameOf = usePackNames(api, profiles.packChanges);

  // --- an interrupted switch ------------------------------------------------
  const pending = library?.pendingSwitchProfileId ?? null;
  const target = library?.profiles.find(({ id }) => id === pending)?.name ?? "the other profile";
  useEffect(() => {
    // Nothing else works before it is finished.
    if (active && pending) store.open();
  }, [active, pending, store]);

  // --- folder names ---------------------------------------------------------
  const unsafe = own?.unsafeCustomFolders ?? [];
  const unsafeKey = own && unsafe.length > 0 ? JSON.stringify([own.id, unsafe]) : null;
  const [renames, setRenames] = useState<{ key: string; plan: CustomFolderRepair[] } | null>(null);
  const ownId = own?.id;
  useEffect(() => {
    if (!unsafeKey || !ownId) return;
    let current = true;
    void api
      .planCustomFolderRepair(ownId)
      .then((plan) => {
        if (current) setRenames({ key: unsafeKey, plan });
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [api, unsafeKey, ownId]);
  const plan = renames?.key === unsafeKey ? renames.plan : null;

  // --- which HUD ------------------------------------------------------------
  const [hudReview, setHudReview] = useState<HudOwnershipReview | null>(null);
  const [catalog, setCatalog] = useState<HudCatalogEntry[]>([]);
  const hudRead = useRef(0);
  const askHud = useCallback(
    (profileId: string, asked = true) => {
      const read = ++hudRead.current;
      void api.getHudOwnership(profileId).then(
        (review) => {
          if (read !== hudRead.current) return;
          setHudReview(review.reviewRequired && review.candidates.length > 0 ? review : null);
          setError(null, "hud:ownership");
          if (review.candidates.length === 0)
            setError("No HUD folders were found for this profile.", "hud:ownership");
          else if (asked) store.open();
        },
        (err) => {
          if (read === hudRead.current) setError(invokeErrorMessage(err), "hud:ownership");
        },
      );
      void api
        .getHudCatalog()
        .then(({ entries }) => setCatalog(entries))
        .catch(() => {});
    },
    [api, setError, store],
  );
  // A question that was settled by hand goes away with the next read of the profile.
  const { refreshKey } = profiles;
  const hudFor = hudReview?.profileId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey is the next read.
  useEffect(() => {
    if (hudFor) askHud(hudFor, false);
  }, [refreshKey]);
  const pickHud = async (folder: string) => {
    if (!hudReview) return false;
    const { profileId, fingerprint } = hudReview;
    setBusy(true);
    try {
      await api.selectProfileHud(profileId, folder, fingerprint);
      hudRead.current += 1;
      setHudReview(null);
      setError(null, "hud:ownership");
      await onHudUsed().catch((err) => setError(invokeErrorMessage(err), "hud:ownership"));
      return true;
    } catch (err) {
      // An old review must never be answered again.
      askHud(profileId, false);
      setError(invokeErrorMessage(err), "hud:ownership");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const hudProfile = library?.profiles.find(({ id }) => id === hudReview?.profileId) ?? null;
  const hud =
    hudReview && hudProfile
      ? hudCheck(
          hudReview,
          hudProfile.name,
          (folder) => {
            const entry = catalog.find(({ id }) => id.toLowerCase() === folder.toLowerCase());
            return {
              name: hudShownName(catalog, folder),
              picture: entry && hudPictures(entry, null)[0]?.url,
            };
          },
          pickHud,
        )
      : null;

  // --- launch options -------------------------------------------------------
  const pickLaunch = async (whose: "profile" | "steam") => {
    if (!launchSync || !own) return null;
    setBusy(true);
    try {
      const { steamWrite } = await api.setProfileLaunchOptions(
        launchSync.profileOptions,
        own.id,
        launchSync.reviewToken ?? undefined,
        whose === "steam",
      );
      if (whose === "profile" && steamWrite !== "written") {
        setError(
          steamWrite === "steam_open"
            ? "Close Steam, then choose again."
            : "Could not write Steam's launch options.",
          "launch:options",
        );
        return null;
      }
      setError(null, "launch:options");
      return { said: whose === "steam" ? `${own.name} has Steam's options` : "Steam has them now" };
    } catch (err) {
      setError(invokeErrorMessage(err), "launch:options");
      return null;
    } finally {
      setBusy(false);
      await onLaunchSaved().catch(() => {});
    }
  };

  const checks: (Check | null)[] = [];
  let packs: CheckSource = { checks: [] };
  if (pending)
    checks.push({
      id: "switch",
      icon: "damaged",
      title: `The switch to ${target} was interrupted`,
      why: "TF2 may have files of two profiles now.",
      choices: [
        {
          id: "finish",
          label: "Finish it",
          run: async () =>
            (await guard(() => profiles.switchProfile(pending)))
              ? { said: `${target} is active` }
              : null,
        },
      ],
    });
  if (own) {
    // Another profile's HUD is only in the way of the switch to it.
    if (hudReview?.profileId === own.id) checks.push(hud);
    if (unsafe.length > 0)
      checks.push(
        folderCheck(own, unsafe, plan, null, async () => {
          const renamed = await guard(async () =>
            profiles.repairFolders(own.id, plan ?? (await api.planCustomFolderRepair(own.id))),
          );
          return renamed === true;
        }),
      );
    if (profiles.packChanges)
      packs = packChecks(profiles.packChanges, own.name, nameOf, {
        answer: profiles.answerPackChanges,
        reopen: profiles.reopenPackChange,
      });
  }
  const found: CheckSource = {
    checks: [...checks.filter((check) => check !== null), ...packs.checks],
    groups: packs.groups,
  };
  useAddChecks("1:tf2", active ? found : null, store);
  const launch = own && launchCheck(launchSync, own.name, pickLaunch, { game: "TF2" });
  useAddChecks("3:tf2-launch", active && launch ? { checks: [launch] } : null, store);

  return {
    askHud,
    forgetHud: () => {
      hudRead.current += 1;
      setHudReview(null);
    },
    /** A profile that can't become active before its HUD is picked. */
    switchHud: hudReview && hudReview.profileId !== own?.id ? hud : null,
  };
}
