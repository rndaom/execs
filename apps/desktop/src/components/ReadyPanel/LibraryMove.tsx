import { useEffect, useState } from "react";
import type { LibraryMoveReview } from "../../lib/bridge";
import { Page } from "../../scene/panel/Page";
import { foldAtSlashes } from "../AppSettingsParts";
import { SetupPage } from "../SetupFrame";
import { Loading } from "../ui/Spinner";

/**
 * Shown when the saved profiles belong to another TF2 folder. After Steam
 * moves TF2 to another drive or library, the old folder is gone and the
 * profiles can be pointed at this install instead of disappearing.
 */
export function LibraryMove({
  running,
  busy,
  onReview,
  onMove,
  onChangeInstall,
}: {
  running: boolean;
  busy: boolean;
  onReview: () => Promise<LibraryMoveReview | null>;
  onMove: () => Promise<void>;
  onChangeInstall: () => void;
}) {
  const [review, setReview] = useState<LibraryMoveReview | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    onReview()
      .then((next) => {
        if (!cancelled) setReview(next);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [onReview]);

  const count = review?.profileCount ?? 0;
  const profiles = count === 1 ? "1 profile" : `${count} profiles`;
  return (
    <SetupPage
      actions={
        <>
          <button type="button" onClick={onChangeInstall} disabled={busy} className="btn btn-ghost">
            Change TF2 folder
          </button>
          {review && !review.blockedReason ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || running}
              title={running ? "Close TF2 before moving your profiles." : undefined}
              onClick={() => void onMove()}
            >
              Move profiles here
            </button>
          ) : null}
        </>
      }
    >
      <Page title="Your profiles are for another TF2 folder" testId="library-move">
        <div className="mt-5 grid max-w-[62ch] gap-2 text-ink-muted">
          {failed ? (
            <p>Choose that folder with Change TF2 folder.</p>
          ) : !review ? (
            <p>
              <Loading>Checking your profiles…</Loading>
            </p>
          ) : (
            <>
              <p>
                {profiles} {count === 1 ? "was" : "were"} saved for TF2 at{" "}
                <span className="break-words text-ink">{foldAtSlashes(review.libraryRoot)}</span>.
              </p>
              <p>
                {review.blockedReason ??
                  "TF2 isn't there any more. If it moved here, move your profiles too. Their files stay the same and nothing in TF2 changes."}
              </p>
            </>
          )}
        </div>
      </Page>
    </SetupPage>
  );
}
