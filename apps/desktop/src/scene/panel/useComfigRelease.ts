import { useEffect, useState } from "react";
import type { Api } from "../../lib/api";
import type { ProfileDetail } from "../../lib/bridge";
import {
  type ComfigReleaseView,
  type ComfigUiState,
  comfigReleaseView,
  hasBaseVpk,
} from "../../lib/comfig-ui";

const PACKAGE = /^tf\/custom\/mastercomfig-[^/]+\.vpk$/i;

/** The profile's mastercomfig release against the latest one; null without mastercomfig. */
export function useComfigRelease(
  api: Pick<Api, "checkComfigRelease">,
  detail: ProfileDetail,
  state: ComfigUiState | null,
): (ComfigReleaseView & { name: string; retry: (() => void) | null }) | null {
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<{ key: string; latest?: string; error?: string } | null>(
    null,
  );
  // An update changes the packages, and then the answer is asked for again.
  const key = JSON.stringify([
    state !== null,
    detail.id,
    state?.release,
    detail.files.filter((file) => PACKAGE.test(file.path)).map((file) => file.sha256),
    attempt,
  ]);
  const used = state !== null;
  useEffect(() => {
    if (!used) return;
    let gone = false;
    const tell = (result: { latest?: string; error?: string }) => {
      if (!gone) setAnswer({ key, ...result });
    };
    api.checkComfigRelease(detail.id).then(
      (latest) => tell({ latest }),
      (error: unknown) =>
        tell({
          error: error instanceof Error ? error.message : "Could not check mastercomfig updates.",
        }),
    );
    return () => {
      gone = true;
    };
  }, [api, used, detail.id, key]);
  if (!state) return null;
  const current = answer?.key === key ? answer : null;
  const installed = state.release?.version ?? null;
  const view = comfigReleaseView({
    installed,
    packagesInstalled: hasBaseVpk(detail.files.map((file) => file.path)),
    latest: current?.latest ?? null,
    error: current?.error ?? null,
  });
  return {
    ...view,
    name: installed ? `mastercomfig ${installed}` : "mastercomfig",
    retry: current?.error ? () => setAttempt((count) => count + 1) : null,
  };
}
