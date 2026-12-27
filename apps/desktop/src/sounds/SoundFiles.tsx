import { type ReactNode, useState } from "react";
import { Modal } from "../components/ui/Modal";
import type { ContentIndex, HitsoundKind, HitsoundRecord } from "../lib/bridge";
import { choiceLabel, type SoundsDraft } from "../lib/hitsound-ui";
import { PanelGroup } from "../scene/panel/Panel";
import { SLOT_TITLES } from "./SoundSlot";

const KINDS = ["hit", "kill"] as const;
const MEMBERS: Record<HitsoundKind, string> = {
  hit: "sound/ui/hitsound.wav",
  kill: "sound/ui/killsound.wav",
};

/** The profile's own sound files, and what may keep TF2 from playing them. */
export function SoundFiles({
  record,
  draft,
  sources,
  sourcesError,
  removeBlocked,
  onUseSaved,
  onOpenModsPack,
  onRemove,
}: {
  record: HitsoundRecord | null;
  draft: SoundsDraft;
  sources: ContentIndex | null;
  sourcesError: string | null;
  /** Why the files can't be removed now. */
  removeBlocked: string | null;
  onUseSaved: (kind: HitsoundKind) => void;
  onOpenModsPack?: (pack: string) => void;
  onRemove: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const others = KINDS.flatMap((kind) =>
    (sources?.hits[MEMBERS[kind]] ?? []).map((source) => ({ kind, source })),
  );
  const issues = [
    ...new Set([...(sources?.incomplete ?? []), ...(sourcesError ? [sourcesError] : [])]),
  ];
  if (!record && others.length === 0 && issues.length === 0) return null;

  const saved = KINDS.flatMap((kind) => {
    const entry = record?.[kind];
    return entry ? [{ kind, entry }] : [];
  });
  const savedNames = saved
    .map(({ kind }) => `the ${SLOT_TITLES[kind].toLowerCase()}`)
    .join(" and ");
  const note = (id: string, text: ReactNode, alert = false) => (
    <p
      key={id}
      className="panel-note"
      data-testid={`sounds-${id}`}
      role={alert ? "alert" : undefined}
    >
      {text}
    </p>
  );
  return (
    <PanelGroup
      title="Sound files"
      action={
        record ? (
          <button
            type="button"
            className="panel-link"
            data-testid="sounds-remove"
            disabled={removeBlocked !== null}
            title={removeBlocked ?? undefined}
            onClick={() => setConfirming(true)}
          >
            Delete…
          </button>
        ) : null
      }
    >
      {record?.sourceChanged
        ? note(
            "source-changed",
            "A sound file was changed outside execs. Pick both sounds again, or delete the files.",
            true,
          )
        : null}
      {saved.map(({ kind, entry }) => {
        const name = choiceLabel({ kind: "installed", entry });
        const { choice } = draft[kind];
        if (choice.kind !== "stock" || choice.effect === 0) return null;
        return note(
          `saved-${kind}`,
          <>
            {SLOT_TITLES[kind]} “{name}” is saved, but {choiceLabel(choice)} plays.{" "}
            <button
              type="button"
              className="panel-link"
              data-testid={`sounds-use-saved-${kind}`}
              aria-label={`Use the saved ${kind} sound`}
              onClick={() => onUseSaved(kind)}
            >
              Use it
            </button>
          </>,
        );
      })}
      {saved.some(({ entry }) => entry.source === "community")
        ? note("retired-source", "A sound here is from a retired catalog. It still plays.")
        : null}
      {others.length > 0 ? (
        <div data-testid="sounds-source-conflicts">
          <p className="panel-note">
            Other packs replace these sounds too, so TF2 may play theirs:
          </p>
          {others.map(({ kind, source }) => (
            <p key={`${source.pack}:${source.member}:${source.kind}`} className="panel-note">
              {SLOT_TITLES[kind]}:{" "}
              <code>
                tf/custom/{source.pack}
                {source.kind === "loose" ? "/" : " → "}
                {source.member}
              </code>{" "}
              {onOpenModsPack ? (
                <button
                  type="button"
                  className="panel-link"
                  onClick={() => onOpenModsPack(source.pack)}
                >
                  Show in Mods
                </button>
              ) : null}
            </p>
          ))}
        </div>
      ) : null}
      {issues.map((issue) =>
        note(`source-incomplete-${issue}`, `Some packs couldn't be checked: ${issue}`),
      )}
      {record && !record.sourceChanged && saved.length > 0
        ? note("files", `This profile has its own file for ${savedNames}.`)
        : null}
      <Modal
        open={confirming}
        role="alertdialog"
        title="Delete the sound files?"
        description={`This deletes ${savedNames || "the sound pack"} from this profile, and TF2's own plays again. It can't be undone.`}
        onClose={() => setConfirming(false)}
      >
        <div className="pane-actions mt-5 justify-end">
          <button type="button" className="btn btn-ghost" onClick={() => setConfirming(false)}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            data-testid="sounds-remove-confirm"
            disabled={removeBlocked !== null}
            onClick={() => {
              setConfirming(false);
              onRemove();
            }}
          >
            Delete files
          </button>
        </div>
      </Modal>
    </PanelGroup>
  );
}
