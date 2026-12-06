import { useEffect, useState } from "react";
import type { DeadlockArchiveVpkEntry } from "../../lib/bridge";
import { formatDeadlockBytes } from "../../lib/deadlock-ui";
import { Modal } from "../ui/Modal";
import { OptionTile } from "../ui/OptionTile";

export type DeadlockStagedPrompt = {
  stagingId: string;
  archiveName: string;
  displayName: string;
  entries: DeadlockArchiveVpkEntry[];
};

/**
 * Multi-VPK archive picker shared across Deadlock Mods and Sounds GameBanana
 * installs and local archive imports.
 */
export function DeadlockStagedVpkModal({
  open,
  prompt,
  locked,
  running = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  prompt: DeadlockStagedPrompt | null;
  locked: boolean;
  running?: boolean;
  onConfirm: (selectedPaths: string[]) => Promise<void>;
  onCancel: () => Promise<void>;
}) {
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const installLocked = locked || running;

  useEffect(() => {
    void prompt?.stagingId;
    setSelectedPaths([]);
  }, [prompt?.stagingId]);

  return (
    <Modal
      open={prompt !== null && open}
      title={prompt ? `Choose files from ${prompt.displayName}` : ""}
      description={
        prompt
          ? `${prompt.archiveName} contains ${prompt.entries.length} .vpk mods. Select which ones to install.`
          : undefined
      }
      testId="deadlock-vpk-choice"
      className="fixed top-1/2 left-1/2 max-h-[calc(100dvh-2rem)] w-[min(40rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto sm:p-6"
      onClose={() => {
        if (!locked) void onCancel();
      }}
    >
      {prompt ? (
        <>
          <div className="mt-3 flex items-center justify-end gap-2">
            <button
              type="button"
              className="btn btn-quiet"
              disabled={installLocked}
              onClick={() => setSelectedPaths(prompt.entries.map((entry) => entry.archivePath))}
            >
              Select all
            </button>
            <button
              type="button"
              className="btn btn-quiet"
              disabled={installLocked || selectedPaths.length === 0}
              onClick={() => setSelectedPaths([])}
            >
              Clear
            </button>
          </div>
          <fieldset
            aria-label="Mods in archive"
            className="m-0 mt-2 grid max-h-[55vh] gap-2 overflow-y-auto border-0 p-0 pb-4"
          >
            {prompt.entries.map((entry, index) => {
              const selected = selectedPaths.includes(entry.archivePath);
              const metaParts = [
                `${entry.filesCount} ${entry.filesCount === 1 ? "file" : "files"}`,
                formatDeadlockBytes(entry.bytes),
              ];
              if (entry.builtForClient) {
                metaParts.push(`Build ${entry.builtForClient}`);
              }
              return (
                <OptionTile
                  key={entry.archivePath}
                  id={`deadlock-vpk-choice-${index}`}
                  type="checkbox"
                  value={entry.archivePath}
                  testId={`deadlock-vpk-entry-${index}`}
                  selected={selected}
                  disabled={installLocked}
                  title={entry.title}
                  description={<span className="font-mono break-all">{entry.archivePath}</span>}
                  meta={<span className="t-meta tnum">{metaParts.join(" · ")}</span>}
                  onSelect={() =>
                    setSelectedPaths((current) =>
                      current.includes(entry.archivePath)
                        ? current.filter((path) => path !== entry.archivePath)
                        : [...current, entry.archivePath],
                    )
                  }
                />
              );
            })}
          </fieldset>
          {running ? (
            <p className="t-meta mb-3 text-ink-muted">
              Close Deadlock before installing selected mods.
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2 border-t border-edge pt-3">
            <button
              type="button"
              className="btn btn-quiet"
              disabled={locked}
              onClick={() => void onCancel()}
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="deadlock-vpk-install-selected"
              className="btn btn-primary"
              disabled={installLocked || selectedPaths.length === 0}
              onClick={() => void onConfirm(selectedPaths)}
            >
              Install selected ({selectedPaths.length})
            </button>
          </div>
        </>
      ) : null}
    </Modal>
  );
}
