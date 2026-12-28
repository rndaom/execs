import { Modal } from "./ui/Modal";

/** Asks before a mod is removed: no copy of it is kept to undo that. */
export function RemoveModDialog({
  name,
  note,
  blocked,
  onRemove,
  onClose,
}: {
  /** Null while nothing is asked. */
  name: string | null;
  /** How to get it back. */
  note?: string;
  blocked: string | null;
  onRemove: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      open={name !== null}
      role="alertdialog"
      testId="scene-remove-confirm"
      title={`Remove ${name ?? ""}?`}
      description={note}
      onClose={onClose}
    >
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-danger"
          disabled={blocked !== null}
          onClick={onRemove}
        >
          Remove mod
        </button>
      </div>
    </Modal>
  );
}
