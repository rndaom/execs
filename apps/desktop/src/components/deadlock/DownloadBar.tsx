import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { DeadlockDownloads } from "../../deadlock-scene/downloads";
import { canStopInstall, INSTALL_STAGE } from "../../lib/gamebanana-browser-ui";
import { formatModBytes } from "../../lib/mods-ui";
import { Spinner } from "../ui/Spinner";

function TransferRate({ bytes }: { bytes: number }) {
  const received = useRef(bytes);
  received.current = bytes;
  const [rate, setRate] = useState<number | null>(null);
  useEffect(() => {
    let previous = 0;
    let start = performance.now();
    // Sample even when progress events stop, so a stalled transfer shows zero.
    const timer = setInterval(() => {
      const now = performance.now();
      const delta = Math.max(0, received.current - previous);
      setRate(Math.round((delta * 1000) / Math.max(1, now - start)));
      start = now;
      previous = received.current;
    }, 2000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span className="hidden w-20 text-right md:inline">
      {rate === null ? null : `${formatModBytes(rate)}/s`}
    </span>
  );
}

/** The same list stays in reach when a hero, picture or page is closed. */
export function DownloadBar({
  downloads,
  queuedOnly = false,
}: {
  downloads: DeadlockDownloads;
  queuedOnly?: boolean;
}) {
  const all = useSyncExternalStore(downloads.subscribe, downloads.snapshot);
  const rows = queuedOnly ? all.filter((row) => row.stage === "queued") : all;
  if (!rows.length) return null;
  return (
    <ol
      aria-label="Mod downloads"
      data-testid={queuedOnly ? "deadlock-queued" : "deadlock-downloads"}
      className={
        queuedOnly
          ? "mt-3 max-h-24 overflow-auto border-t border-edge pt-2"
          : "max-h-[121px] shrink-0 overflow-auto border-b border-edge bg-panel"
      }
    >
      {rows.map((row, i) => {
        const { stage, totalBytes, downloadedBytes, name } = row;
        const percent =
          stage === "downloading" && totalBytes
            ? Math.min(100, Math.round((downloadedBytes * 100) / totalBytes))
            : null;
        return (
          <li
            key={`${row.section}:${row.id}`}
            className={`t-meta flex h-10 items-center gap-3 ${queuedOnly ? "" : "bg-panel px-6"} ${i === 0 && !queuedOnly ? "sticky top-0" : ""}`}
          >
            <span
              className={`tnum flex shrink-0 items-center gap-2 text-ink-muted ${queuedOnly ? "" : "w-36"}`}
            >
              {stage === "queued" || stage === "choosing" ? null : <Spinner size={14} />}
              {INSTALL_STAGE[stage]}
              {percent !== null ? ` ${percent}%` : null}
            </span>
            <span className="min-w-0 truncate text-ink" title={name}>
              {name}
            </span>
            {row.count > 1 ? (
              <span className="tnum shrink-0">
                {row.index + 1} of {row.count}
              </span>
            ) : null}
            <span className="tnum ml-auto flex shrink-0 items-center gap-4">
              {stage === "downloading" ? (
                <>
                  <TransferRate key={row.fileId} bytes={downloadedBytes} />
                  <span className="hidden sm:inline">
                    {formatModBytes(downloadedBytes)}
                    {totalBytes ? ` / ${formatModBytes(totalBytes)}` : null}
                  </span>
                </>
              ) : null}
              {percent !== null && totalBytes ? (
                <span
                  className="hidden h-1 w-36 overflow-hidden rounded-full bg-edge md:block"
                  role="progressbar"
                  aria-label={name}
                  aria-valuenow={percent}
                >
                  <span className="block h-full bg-brand" style={{ width: `${percent}%` }} />
                </span>
              ) : null}
              {canStopInstall(row, "deadlock") ? (
                <button
                  type="button"
                  className="btn btn-ghost min-h-0! py-1!"
                  aria-label={`Cancel ${name}`}
                  onClick={() => downloads.cancel(row)}
                >
                  Cancel
                </button>
              ) : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
