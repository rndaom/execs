import { type ReactNode, useEffect, useState } from "react";
import type { DeadlockArchiveVpkEntry } from "../../lib/bridge";
import { formatDeadlockBytes } from "../../lib/deadlock-ui";
import { Modal } from "../ui/Modal";
import "../../scene/scene.css";

export type DeadlockStagedPrompt = {
  stagingId: string;
  archiveName: string;
  displayName: string;
  entries: DeadlockArchiveVpkEntry[];
};

/** Which mods of an archive to install, when it has more than one. */
export function DeadlockStagedVpkModal({
  open,
  prompt,
  locked,
  running = false,
  queued,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  prompt: DeadlockStagedPrompt | null;
  locked: boolean;
  running?: boolean;
  queued?: ReactNode;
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
      title={prompt?.displayName ?? ""}
      description={
        prompt
          ? `${prompt.archiveName} has ${prompt.entries.length} mods. Choose those you want.`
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
          <div className="panel-actions mt-3">
            <button
              type="button"
              className="panel-link"
              disabled={installLocked}
              onClick={() => setSelectedPaths(prompt.entries.map((entry) => entry.archivePath))}
            >
              All
            </button>
            <button
              type="button"
              className="panel-link"
              disabled={installLocked || selectedPaths.length === 0}
              onClick={() => setSelectedPaths([])}
            >
              None
            </button>
          </div>
          <ul className="scene-files max-h-[50vh]!" aria-label="Mods in the archive">
            {prompt.entries.map((entry, index) => {
              const selected = selectedPaths.includes(entry.archivePath);
              const facts = [
                entry.archivePath,
                `${entry.filesCount} ${entry.filesCount === 1 ? "file" : "files"}`,
                formatDeadlockBytes(entry.bytes),
                entry.builtForClient ? `made for build ${entry.builtForClient}` : null,
              ];
              return (
                <li key={entry.archivePath}>
                  <button
                    type="button"
                    data-testid={`deadlock-vpk-entry-${index}`}
                    aria-pressed={selected}
                    disabled={installLocked}
                    onClick={() =>
                      setSelectedPaths((current) =>
                        selected
                          ? current.filter((path) => path !== entry.archivePath)
                          : [...current, entry.archivePath],
                      )
                    }
                  >
                    <b>{entry.title}</b>
                    <small>{facts.filter(Boolean).join(" · ")}</small>
                  </button>
                </li>
              );
            })}
          </ul>
          {queued}
          <div className="mt-5 flex items-center justify-end gap-2">
            {running ? (
              <p className="panel-note mt-0! flex-1">Close Deadlock to install them.</p>
            ) : null}
            <button
              type="button"
              className="btn btn-ghost"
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
              {selectedPaths.length > 1 ? `Install ${selectedPaths.length} mods` : "Install"}
            </button>
          </div>
        </>
      ) : null}
    </Modal>
  );
}
