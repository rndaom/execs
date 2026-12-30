import { CaretLeft, CaretRight } from "@phosphor-icons/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  ContextMenu,
  ContextMenuItem,
  type ContextMenuPosition,
} from "../../components/ui/ContextMenu";
import { whileHeld } from "../../hooks/useSetting";
import { useTry } from "./useTry";
import "./choices.css";

type Way = 1 | -1;
/** Holding an arrow goes on after a moment, a little faster than the keyboard does. */
const HOLD_MS = 400;
const REPEAT_MS = 60;

/** The arrows around a value. They show on the line that is pointed at. */
function Arrow({
  way,
  disabled,
  repeat = false,
  onStep,
}: {
  way: Way;
  disabled: boolean;
  repeat?: boolean;
  onStep: (way: Way) => void;
}) {
  const latest = useRef(onStep);
  latest.current = onStep;
  const timer = useRef(0);
  const held = useRef(false);
  const stop = () => window.clearTimeout(timer.current);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the last timer counts.
  useEffect(() => stop, []);
  useEffect(() => {
    if (disabled) window.clearTimeout(timer.current);
  }, [disabled]);
  const again = () => {
    held.current = true;
    whileHeld(() => latest.current(way));
    timer.current = window.setTimeout(again, REPEAT_MS);
  };
  const Caret = way === 1 ? CaretRight : CaretLeft;
  return (
    // The keyboard has the arrow keys on the line itself.
    <button
      type="button"
      tabIndex={-1}
      className="panel-choice-step"
      data-way={way}
      aria-label={way === 1 ? "Next" : "Previous"}
      disabled={disabled}
      onClick={() => {
        // The click that ends a hold is no step of its own.
        if (!held.current) onStep(way);
        held.current = false;
      }}
      onPointerDown={() => {
        held.current = false;
        if (repeat) timer.current = window.setTimeout(again, HOLD_MS);
      }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
    >
      <Caret size={14} weight="bold" aria-hidden="true" />
    </button>
  );
}

/**
 * One of a few choices, as a name and a word. The arrows step through them; a
 * click on the line shows them all, or takes the other one when there are two.
 */
export function PanelChoice<Id extends string | number>({
  label,
  setting = label,
  options,
  value,
  disabled = false,
  title,
  onPick,
}: {
  label: string;
  /** Its full name, where the panel's title says part of it. */
  setting?: string;
  /** From the least to the most, where there is such an order. */
  options: readonly { id: Id; label: string }[];
  value: Id;
  disabled?: boolean;
  title?: string;
  onPick: (id: Id) => void;
}) {
  const [menu, setMenu] = useState<ContextMenuPosition | null>(null);
  const row = useRef<HTMLDivElement>(null);
  const place = options.findIndex(({ id }) => id === value);
  const word = options[place]?.label ?? String(value);
  const pick = (id: Id | undefined) => {
    if (id !== undefined && id !== value) onPick(id);
  };
  const step = (way: Way) => pick(options[place + way]?.id);
  const other = options.length === 2 ? options[place === 0 ? 1 : 0] : null;
  return (
    <div ref={row} className="panel-choice" data-setting={setting} title={title}>
      <button
        type="button"
        className="panel-choice-line"
        aria-label={`${setting}: ${word}`}
        aria-haspopup={other ? undefined : "menu"}
        aria-expanded={other ? undefined : menu !== null}
        disabled={disabled}
        onClick={() => {
          if (other) return pick(other.id);
          const box = row.current?.getBoundingClientRect();
          if (box) setMenu({ x: box.right - 176, y: box.bottom + 2 });
        }}
        onKeyDown={(event) => {
          const way = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : null;
          if (!way) return;
          event.preventDefault();
          step(way);
        }}
      >
        {label}
      </button>
      <Arrow way={-1} disabled={disabled || place <= 0} onStep={step} />
      <span className="panel-choice-value">{word}</span>
      <Arrow way={1} disabled={disabled || place === options.length - 1} onStep={step} />
      {menu ? (
        <ContextMenu label={setting} position={menu} narrow onClose={() => setMenu(null)}>
          {options.map(({ id, label: name }) => (
            <ContextMenuItem
              key={id}
              chosen={id === value}
              onSelect={() => {
                setMenu(null);
                pick(id);
              }}
            >
              {name}
            </ContextMenuItem>
          ))}
        </ContextMenu>
      ) : null}
    </div>
  );
}

/** A number, to step through or to type. */
export function PanelStep({
  label,
  value,
  min,
  max,
  step = 1,
  unit = "",
  shown,
  disabled = false,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  /** Its value in words while nothing is typed, such as "None" for 0. */
  shown?: string;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  useEffect(() => {
    if (disabled) setTyped(null);
  }, [disabled]);
  const digits = step < 1 ? 2 : 0;
  const bounded = (next: number) => Math.min(max, Math.max(min, Number(next.toFixed(digits))));
  // What came from a file can lie between two steps, or outside of them all.
  const own = String(Number(value.toFixed(2)));
  const by = (way: Way) => {
    setTyped(null);
    const next = bounded(value + way * step);
    if (next !== value) onChange(next);
  };
  const parsed = typed === null || typed.trim() === "" ? null : Number(typed.replace(",", "."));
  const valid = parsed !== null && Number.isFinite(parsed) && parsed >= min && parsed <= max;
  const text = typed ?? shown ?? own;
  return (
    <label className="panel-choice" data-setting={label}>
      <span className="panel-choice-line">{label}</span>
      <Arrow way={-1} repeat disabled={disabled || value <= min} onStep={by} />
      <span className="panel-choice-value tnum">
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          style={{ width: `${Math.max(1, text.length)}ch` }}
          value={text}
          disabled={disabled}
          aria-invalid={(typed !== null && !valid) || undefined}
          onFocus={(event) => event.target.select()}
          onChange={(event) => {
            const next = event.target.value;
            setTyped(next);
            const number = next.trim() === "" ? Number.NaN : Number(next.replace(",", "."));
            if (Number.isFinite(number) && number >= min && number <= max) onChange(number);
          }}
          onKeyDown={(event) => {
            const way = event.key === "ArrowUp" ? 1 : event.key === "ArrowDown" ? -1 : null;
            if (!way) return;
            event.preventDefault();
            by(way);
          }}
          // What was kept shows again once the field is left.
          onBlur={() => setTyped(null)}
        />
        {typed === null && shown ? null : unit}
      </span>
      <Arrow way={1} repeat disabled={disabled || value >= max} onStep={by} />
    </label>
  );
}

/** A line that leads to more, with how much is there. */
export function PanelLead({
  label,
  value,
  onOpen,
}: {
  label: string;
  value?: string | number | null;
  onOpen: () => void;
}) {
  return (
    <button type="button" className="panel-choice panel-lead" data-setting={label} onClick={onOpen}>
      <span className="panel-choice-line">{label}</span>
      <span className="panel-choice-value tnum">{value}</span>
      <CaretRight size={14} weight="bold" aria-hidden="true" />
    </button>
  );
}

/** Ready-made looks as pictures. A ring marks the one in use. */
export function PanelLooks({
  label,
  small = false,
  testId,
  children,
}: {
  label: string;
  /** Three in a row instead of two. */
  small?: boolean;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <ul
      className="panel-looks"
      aria-label={label}
      data-setting={label}
      data-small={small || undefined}
      data-testid={testId}
    >
      {children}
    </ul>
  );
}

export function PanelLook({
  name,
  picture,
  on,
  blocked,
  title,
  onPick,
  onTry,
}: {
  name: string;
  picture: ReactNode;
  on: boolean;
  blocked: string | null;
  title?: string;
  onPick: () => void;
  /** Shows the scene this way while the pointer or the keyboard is here. */
  onTry?: (here: boolean) => void;
}) {
  return (
    <li {...useTry(onTry)}>
      <button
        type="button"
        aria-pressed={on}
        disabled={blocked !== null}
        title={blocked ?? title}
        onClick={() => {
          if (!on) onPick();
        }}
      >
        <span className="panel-look-picture">{picture}</span>
        <b>{name}</b>
      </button>
    </li>
  );
}
