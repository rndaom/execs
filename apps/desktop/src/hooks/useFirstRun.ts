import { useCallback, useEffect, useRef, useState } from "react";
import type { Api } from "../lib/api";
import type { FirstRunKind, ProfileLibrary, StartFrom, Tf2Install } from "../lib/bridge";
import {
  type ComfigPresetId,
  canApplyWizard,
  defaultStartFrom,
  type OfficialAddonId,
  toggleAddon,
} from "../lib/first-run-ui";
import { wizardSpec } from "../SetupWizard";
import type { SetOperationError } from "./useOperationErrors";
import type { SwitchProgressController } from "./useSwitchProgress";

export type FirstRunState = {
  kind: FirstRunKind | null;
  reasons: string[];
  /** Why the install could not be checked; `retry` checks it again. */
  problem: string | null;
  retry: () => void;
  preset: ComfigPresetId;
  addons: OfficialAddonId[];
  /** The Create-new wizard is open over an existing library. */
  creating: boolean;
  /** Where the new profile's `config.cfg` comes from. */
  startFrom: StartFrom;
  setPreset: (preset: ComfigPresetId) => void;
  toggleAddon: (id: OfficialAddonId) => void;
  setStartFrom: (next: StartFrom) => void;
  openCreate: () => void;
  cancelCreate: () => void;
  /** `switchAfter: false` creates the profile without switching TF2 to it. */
  applyWizard: (name: string, switchAfter?: boolean) => Promise<boolean>;
  clear: () => void;
  reset: () => void;
};

/** First-run classification plus the setup / create-new wizard. */
export function useFirstRun(
  api: Api,
  {
    confirmed,
    library,
    busy,
    running,
    progress,
    setError,
    setBusy,
    setLibrary,
    seedCreating = false,
  }: {
    confirmed: Tf2Install | null;
    library: ProfileLibrary | null;
    busy: boolean;
    running: boolean;
    progress: SwitchProgressController;
    setError: SetOperationError;
    setBusy: (busy: boolean) => void;
    setLibrary: (library: ProfileLibrary) => void;
    /** `?preview=create` opens straight into the Create-new wizard. */
    seedCreating?: boolean;
  },
): FirstRunState {
  const [kind, setKind] = useState<FirstRunKind | null>(null);
  const kindNow = useRef(kind);
  kindNow.current = kind;
  const [reasons, setReasons] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [preset, setPreset] = useState<ComfigPresetId>("medium");
  const [addons, setAddons] = useState<OfficialAddonId[]>([]);
  const [creating, setCreating] = useState(seedCreating);
  // `null` = the user has not picked, so the default tracks the library: the
  // library often arrives after this hook first runs (and `?preview=create`
  // seeds the wizard open before it loads at all).
  const [chosenStartFrom, setChosenStartFrom] = useState<StartFrom | null>(null);
  const startFrom = chosenStartFrom ?? defaultStartFrom(library);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` checks again on request.
  useEffect(() => {
    setProblem(null);
    if (!confirmed || !library) {
      return;
    }
    if (library.rootMismatch || !library.usable || library.profiles.length > 0) {
      setKind(null);
      setReasons([]);
      return;
    }
    let cancelled = false;
    api
      .classifyFirstRun()
      .then((result) => {
        if (!cancelled) {
          setKind(result.kind);
          setReasons(result.reasons);
          setError(null, "setup:read");
        }
      })
      .catch((err) => {
        if (!cancelled) {
          const message = err instanceof Error ? err.message : "Could not check your TF2 folder.";
          // The page that waits for this check shows it itself.
          if (kindNow.current === null) setProblem(message);
          else setError(message, "setup:read");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [api, attempt, confirmed, library, setError]);

  const retry = useCallback(() => setAttempt((current) => current + 1), []);

  const clear = useCallback(() => {
    setKind(null);
    setReasons([]);
  }, []);

  const openCreate = useCallback(() => {
    setCreating(true);
    setPreset("medium");
    setAddons([]);
    setChosenStartFrom(null);
    progress.cancel();
  }, [progress]);

  const cancelCreate = useCallback(() => {
    setCreating(false);
    setError(null, "setup:apply");
    progress.cancel();
  }, [progress, setError]);

  const applyWizard = useCallback(
    async (name: string, switchAfter = true) => {
      if (!canApplyWizard(name, running, busy) || progress.state.active) {
        return false;
      }
      if (switchAfter) progress.start();
      setBusy(true);
      try {
        const spec = wizardSpec(name, preset, addons);
        // With no active profile there is nothing to copy, so the wizard shows
        // no tiles and this stays "fresh".
        setLibrary(
          creating
            ? await api.createFreshProfile(spec, startFrom, switchAfter)
            : await api.applyUnusedWizard(spec),
        );
        if (switchAfter) progress.complete();
        setError(null, "setup:apply");
        setCreating(false);
        clear();
        return true;
      } catch (err) {
        let message = err instanceof Error ? err.message : "Could not apply that setup.";
        // Materialization commits the new profile before the live switch. If
        // the game starts or the switch is interrupted after that boundary,
        // deleting the profile would discard the only safe retry target (and
        // is itself forbidden while TF2 runs). Refresh the library so it is
        // visible and can be applied once the blocker is gone.
        try {
          const recovered = await api.getProfileLibrary();
          if (recovered.profiles.length > (library?.profiles.length ?? 0)) {
            setLibrary(recovered);
            setCreating(false);
            clear();
            message = `${message} The new profile was saved; apply it again when ready.`;
          }
        } catch {
          /* Preserve the original, more useful switch error. */
        }
        setError(message, "setup:apply");
        progress.cancel();
        return false;
      } finally {
        setBusy(false);
      }
    },
    [
      api,
      addons,
      busy,
      clear,
      creating,
      library,
      preset,
      progress,
      running,
      setBusy,
      setError,
      setLibrary,
      startFrom,
    ],
  );

  const reset = useCallback(() => {
    setKind(null);
    setReasons([]);
    setCreating(false);
    setPreset("medium");
    setAddons([]);
    setChosenStartFrom(null);
  }, []);

  return {
    kind,
    reasons,
    problem,
    retry,
    preset,
    addons,
    creating,
    startFrom,
    setPreset,
    toggleAddon: (id) => setAddons((current) => toggleAddon(current, id)),
    setStartFrom: setChosenStartFrom,
    openCreate,
    cancelCreate,
    applyWizard,
    clear,
    reset,
  };
}
