import { ArrowCounterClockwise, Mouse, Plus, X } from "@phosphor-icons/react";
import "./binds.css";

export type RowBinding = {
  key: string;
  /** What the key cap says. */
  label: string;
  /** Where the key comes from. */
  title: string;
};

/** A recorded key that already does something else. */
export type BindConflict = {
  /** What the key cap says, and what the key does already. */
  label: string;
  taken: string;
  /** The two answers, where the key stays with what it does already. */
  words?: { assign: string; keep: string };
  onAssign: () => void;
  onKeep: () => void;
};

/**
 * One action and its keys. Recording and the question about a taken key happen
 * inside the row at its own height, so the list never moves meanwhile.
 */
export function BindRow({
  id,
  label,
  keys,
  listening,
  replaces,
  notice,
  canRecord,
  onRecord,
  onRemove,
  keyNotice,
  conflict,
  full = false,
  onReset,
}: {
  id: string;
  label: string;
  keys: RowBinding[];
  listening: boolean;
  /** The key the recorded one takes the place of; null when it is a key more. */
  replaces: string | null;
  notice: string | null;
  canRecord: boolean;
  onRecord: (replaces: string | null) => void;
  onRemove: (binding: RowBinding) => void;
  keyNotice: string | null;
  conflict: BindConflict | null;
  /** The game takes no more keys for this action. */
  full?: boolean;
  /** Back to the game's own keys, while the row has others. */
  onReset?: () => void;
}) {
  // The row changes its first key, which is marked while it waits for another.
  const first = keys.length > 0 ? keys[0].key : null;
  const adding = listening && replaces === null;
  const replaced = keys.find(({ key }) => key === replaces);
  const spoken = first
    ? `Change ${keys[0].label} for ${label}${
        keys.length > 1 ? `. Keys: ${keys.map((key) => key.label).join(", ")}` : ""
      }`
    : `Set a key for ${label}`;
  const taken = conflict?.taken ?? null;
  return (
    <li
      data-setting={label}
      data-testid={`bind-row-${id}`}
      data-recording={listening ? "true" : "false"}
      className="bind-row"
    >
      <div>
        {/* The whole row records; the keys and buttons above it take their own clicks. */}
        <button
          type="button"
          id={`bind-record-${id}`}
          data-bind-navigation
          data-testid={`bind-record-${id}`}
          disabled={!canRecord}
          aria-label={listening ? `Stop recording for ${label}` : spoken}
          aria-pressed={listening}
          aria-describedby={`bind-hint-${id}`}
          onClick={() => onRecord(first)}
          className="bind-record"
        />
        <span className="bind-name">
          <b title={label}>{label}</b>
          <small
            id={`bind-hint-${id}`}
            data-testid={listening && notice ? "bind-recorder-notice" : undefined}
            aria-live="polite"
            title={taken ?? undefined}
          >
            {listening
              ? (notice ??
                `Press a key${replaced ? ` instead of ${replaced.label}` : ""} · Esc cancels`)
              : taken}
          </small>
        </span>
        {onReset && !listening && !conflict ? (
          <button
            type="button"
            data-bind-navigation
            data-testid={`bind-reset-${id}`}
            disabled={!canRecord}
            aria-label={`Reset ${label}`}
            title="Back to the game's own"
            className="bind-reset"
            onClick={onReset}
          >
            <ArrowCounterClockwise size={14} />
          </button>
        ) : null}
        {conflict ? (
          <span key="choice" data-testid={`bind-conflict-${id}`} className="bind-choice">
            <button
              type="button"
              className="panel-link"
              aria-label={`Use ${conflict.label} for ${label}`}
              onClick={conflict.onAssign}
            >
              {conflict.words?.assign ?? "Use here"}
            </button>
            <button type="button" className="panel-link" onClick={conflict.onKeep}>
              {conflict.words?.keep ?? "Keep"}
            </button>
          </span>
        ) : (
          <span key="keys" data-testid={`bind-key-${id}`} className="bind-keys">
            {adding || (first && canRecord && !full) ? (
              <button
                type="button"
                // While it records, a click on it is Mouse 1.
                data-bind-navigation={adding ? undefined : true}
                data-testid={`bind-add-${id}`}
                data-recording={adding}
                aria-label={`Add a key for ${label}`}
                title={adding ? "Click here for Mouse 1" : "Add another key"}
                tabIndex={first ? undefined : -1}
                className="bind-add"
                onClick={() => onRecord(null)}
              >
                {adding ? <Mouse size={14} /> : <Plus size={14} />}
              </button>
            ) : null}
            {keys.map((binding) => (
              <KeyCap
                key={binding.key}
                actionId={id}
                actionLabel={label}
                binding={binding}
                recording={listening && binding.key === replaces}
                disabled={!canRecord}
                // The row itself does the same for its first key.
                tabbable={binding.key !== first}
                onRecord={() => onRecord(binding.key)}
                onRemove={onRemove}
              />
            ))}
            {keys.length === 0 ? <span className="bind-none">Not bound</span> : null}
          </span>
        )}
      </div>
      {keyNotice ? (
        <p
          data-testid={`bind-key-notice-${id}`}
          role="status"
          className="panel-note bind-note text-warn"
        >
          {keyNotice}
        </p>
      ) : null}
    </li>
  );
}

function KeyCap({
  actionId,
  actionLabel,
  binding,
  recording,
  disabled,
  tabbable,
  onRecord,
  onRemove,
}: {
  actionId: string;
  actionLabel: string;
  binding: RowBinding;
  recording: boolean;
  disabled: boolean;
  tabbable: boolean;
  onRecord: () => void;
  onRemove: (binding: RowBinding) => void;
}) {
  const name = binding.label;
  return (
    <span
      data-testid={`bind-cap-${actionId}-${binding.key}`}
      data-recording={recording}
      className="bind-cap"
    >
      <button
        type="button"
        data-bind-navigation={recording ? undefined : true}
        data-testid={`bind-change-${actionId}-${binding.key}`}
        disabled={disabled}
        tabIndex={tabbable ? undefined : -1}
        aria-label={`Change ${name} for ${actionLabel}`}
        title={recording ? "Click here for Mouse 1" : binding.title}
        className="bind-change"
        onClick={onRecord}
      >
        <span>{name}</span>
        {recording ? <Mouse size={14} aria-hidden="true" /> : null}
      </button>
      <button
        type="button"
        data-bind-navigation
        data-testid={`bind-remove-${actionId}-${binding.key}`}
        disabled={disabled}
        aria-label={`Remove ${name} from ${actionLabel}`}
        className="bind-remove"
        onClick={() => onRemove(binding)}
      >
        <X size={9} weight="bold" aria-hidden="true" />
      </button>
    </span>
  );
}
