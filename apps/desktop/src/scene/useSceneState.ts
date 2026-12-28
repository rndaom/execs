import { useCallback, useEffect, useRef, useState } from "react";
import type { SceneState } from "../lib/bridge";

/**
 * What the scene can show for the active profile. The last answer stays in
 * place while a newer one is read, so a save never empties the page.
 */
export function useSceneState<State extends { available: boolean } = SceneState>(
  api: { sceneState: () => Promise<State> },
  active: boolean,
  /** Changes whenever the profile's own files may have changed. */
  key: string,
  game = "TF2",
) {
  const [state, setState] = useState<{ key: string; asked: number; value: State } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const request = useRef(0);
  const unreadable = `${game}'s files could not be read.`;

  // biome-ignore lint/correctness/useExhaustiveDependencies: a retry asks for the same key again.
  useEffect(() => {
    if (!active) return;
    const token = ++request.current;
    api
      .sceneState()
      .then((value) => {
        if (token !== request.current) return;
        setState({ key, asked: token, value });
        setError(value.available ? null : unreadable);
      })
      .catch((err) => {
        if (token !== request.current) return;
        setError(err instanceof Error ? err.message : unreadable);
      });
    return () => {
      request.current += 1;
    };
  }, [api, active, key, attempt]);

  const retry = useCallback(() => {
    setError(null);
    setAttempt((count) => count + 1);
  }, []);
  return {
    state: state?.value ?? null,
    /** The state was read for this very key. */
    current: state?.key === key,
    /** When the state was asked for; `asks` counts on. */
    asked: state?.asked ?? 0,
    asks: request,
    error,
    retry,
  };
}
