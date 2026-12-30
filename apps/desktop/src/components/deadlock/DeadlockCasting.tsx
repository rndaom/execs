import { Check } from "@phosphor-icons/react";
import { useState } from "react";
import {
  DEADLOCK_ALT_CAST_OPTIONS,
  DEADLOCK_QUICK_CAST_OPTIONS,
  DEADLOCK_QUICK_CAST_SLOTS,
  type DeadlockBindsDraft,
  effectiveAltCast,
  effectiveQuickCast,
  hasQuickCastPressAndHoldConflict,
} from "../../lib/deadlock-binds-ui";
import {
  ContextMenu,
  ContextMenuItem,
  type ContextMenuPosition,
  ContextMenuSeparator,
} from "../ui/ContextMenu";

type Change = (name: string, edit: (next: DeadlockBindsDraft) => void) => void;

/** How abilities and items are cast, in one line below the keys. */
export function DeadlockCasting({
  draft,
  live,
  blocked,
  onChange,
}: {
  draft: DeadlockBindsDraft;
  live: DeadlockBindsDraft;
  /** Why it can't be changed right now. */
  blocked: string | null;
  onChange: Change;
}) {
  return (
    <div className="board-casting">
      {/* biome-ignore lint/a11y/useSemanticElements: a line of buttons, not a set of fields. */}
      <div role="group" aria-label="Quick cast">
        <span>Quick cast</span>
        {DEADLOCK_QUICK_CAST_SLOTS.map(({ field, label }) => (
          <CastPill
            key={field}
            label={field === "itemQuickCast" ? "Items" : label.replace(/ \(.*/, "")}
            setting={`${label} quick cast`}
            options={DEADLOCK_QUICK_CAST_OPTIONS}
            value={effectiveQuickCast(field, draft, live)}
            changed={draft[field] !== undefined}
            blocked={blocked}
            onPick={(mode) =>
              onChange(`${label} quick cast`, (next) => {
                if (mode === null) delete next[field];
                else next[field] = mode;
              })
            }
          />
        ))}
      </div>
      <CastPill
        label="Alternate cast"
        setting="Alternate cast mode"
        options={DEADLOCK_ALT_CAST_OPTIONS}
        value={effectiveAltCast(draft, live)}
        changed={draft.altCastMode !== undefined}
        blocked={blocked}
        onPick={(mode) =>
          onChange("alternate cast", (next) => {
            if (mode === null) delete next.altCastMode;
            else next.altCastMode = mode;
          })
        }
      />
      {hasQuickCastPressAndHoldConflict(draft, live) ? (
        <p role="status" className="panel-note text-warn">
          Press & hold conflicts with Quick, which casts on release.
        </p>
      ) : null}
    </div>
  );
}

function CastPill({
  label,
  setting,
  options,
  value,
  changed,
  blocked,
  onPick,
}: {
  label: string;
  /** Its full name. */
  setting: string;
  options: readonly { id: string; label: string }[];
  value: number;
  /** The profile has its own. */
  changed: boolean;
  blocked: string | null;
  /** Null goes back to what Deadlock has. */
  onPick: (mode: number | null) => void;
}) {
  const [menu, setMenu] = useState<ContextMenuPosition | null>(null);
  const word = options.find(({ id }) => Number(id) === value)?.label ?? String(value);
  const pick = (mode: number | null) => {
    setMenu(null);
    if (mode !== value) onPick(mode);
  };
  return (
    <>
      <button
        type="button"
        className="cast-pill"
        data-setting={setting}
        aria-label={`${setting}: ${word}`}
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        title={blocked ?? undefined}
        disabled={blocked !== null}
        onClick={(event) => {
          const { left, bottom } = event.currentTarget.getBoundingClientRect();
          setMenu({ x: left, y: bottom + 4 });
        }}
      >
        {label} <b>{word}</b>
      </button>
      {menu ? (
        <ContextMenu label={setting} position={menu} onClose={() => setMenu(null)}>
          {options.map(({ id, label: name }) => (
            <ContextMenuItem
              key={id}
              checked={Number(id) === value}
              onSelect={() => pick(Number(id))}
            >
              {name}
              {Number(id) === value ? (
                <Check
                  size={14}
                  weight="bold"
                  className="ml-2 inline text-brand"
                  aria-hidden="true"
                />
              ) : null}
            </ContextMenuItem>
          ))}
          {changed ? (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem onSelect={() => pick(null)}>Back to Deadlock's own</ContextMenuItem>
            </>
          ) : null}
        </ContextMenu>
      ) : null}
    </>
  );
}
