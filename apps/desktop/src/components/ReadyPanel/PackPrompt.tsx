import { useState } from "react";
import type { AbsorbDelta, PackAction, PackDecision } from "../../lib/bridge";
import {
  CFG_FILES,
  type PackAnswer,
  packAnswers,
  packConsequence,
  packDecisions,
} from "../../lib/pack-prompt-ui";
import { PanelItem, PanelPick, PanelRows } from "../../scene/panel/Panel";
import { Modal } from "../ui/Modal";

export function PackPrompt({
  delta,
  profileName,
  busy,
  onChoice,
  onDefer,
  onRefresh,
}: {
  delta: AbsorbDelta | null;
  profileName: string;
  busy: boolean;
  onChoice: (choices: PackDecision[]) => void;
  onDefer: () => void;
  onRefresh: () => void;
}) {
  // Reset the local choices for each complete native snapshot, even when its
  // pack names happen to match a previous profile or deferred review.
  const [draft, setDraft] = useState<{ delta: AbsorbDelta | null; answers: PackAnswer[] }>({
    delta,
    answers: delta ? packAnswers(delta) : [],
  });
  if (draft.delta !== delta) {
    setDraft({ delta, answers: delta ? packAnswers(delta) : [] });
  }
  const answers = draft.delta === delta ? draft.answers : delta ? packAnswers(delta) : [];
  const decisions = packDecisions(answers);
  const apply = () => {
    if (!busy && delta && decisions) onChoice(decisions);
  };
  return (
    <Modal
      open={delta !== null}
      testId="absorb-pack-prompt"
      title="Custom files changed"
      description={
        <>
          Choose what to save in <strong className="break-words">{profileName}</strong>.
        </>
      }
      onClose={() => {
        if (!busy) onDefer();
      }}
      onDefaultAction={apply}
    >
      <div className="max-h-[50dvh] overflow-y-auto pr-1">
        <PanelRows>
          {answers.map(({ pack, choice }, index) => {
            const added = delta?.packsAdded.includes(pack) ?? false;
            const cfgs = pack === CFG_FILES ? delta?.cfgsMissing : undefined;
            return (
              <PanelItem
                key={pack}
                testId={`pack-choice-${index}`}
                name={pack}
                note={
                  added
                    ? "Added to TF2"
                    : cfgs
                      ? `Missing from TF2: ${cfgs.map((path) => path.slice(CFG_FILES.length + 1)).join(", ")}`
                      : "Missing from TF2"
                }
              >
                <PanelPick<PackAction>
                  label={`What to do with ${pack}`}
                  value={choice}
                  disabled={busy}
                  options={
                    added
                      ? [
                          { id: "add", label: "Add to profile" },
                          { id: "keep", label: "Leave in TF2" },
                        ]
                      : [
                          { id: "restore", label: "Restore" },
                          ...(cfgs ? [] : [{ id: "keep" as const, label: "Keep saved" }]),
                          { id: "remove", label: "Delete saved copy", danger: true },
                        ]
                  }
                  onPick={(next) =>
                    setDraft({
                      delta,
                      answers: answers.map((answer) =>
                        answer.pack === pack ? { pack, choice: next } : answer,
                      ),
                    })
                  }
                />
                {choice ? <small>{packConsequence(choice, added)}</small> : null}
              </PanelItem>
            );
          })}
        </PanelRows>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="absorb-pack-update"
          disabled={busy || decisions === null}
          onClick={apply}
          className="btn btn-primary"
        >
          Apply choices
        </button>
        <button type="button" disabled={busy} onClick={onDefer} className="btn btn-ghost">
          Decide later
        </button>
        <button type="button" disabled={busy} onClick={onRefresh} className="btn btn-ghost">
          Refresh
        </button>
      </div>
    </Modal>
  );
}
