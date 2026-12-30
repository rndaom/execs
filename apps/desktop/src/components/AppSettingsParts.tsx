import { CaretRight } from "@phosphor-icons/react";
import { type ComponentProps, type ReactNode, useId, useState } from "react";
import { PanelItem, PanelRows } from "../scene/panel/Panel";
import { Switch } from "./ui/Switch";
import "../app-settings.css";

/** Rows that belong together. */
export function SettingsCard({ children }: { children: ReactNode }) {
  return <div className="app-card">{children}</div>;
}

/** One line of a card. With details, a click opens them below it. */
export function SettingsRow({
  name,
  value,
  warn = false,
  picture,
  startOpen = false,
  testId,
  onPick,
  children,
}: {
  name: string;
  value?: ReactNode;
  warn?: boolean;
  /** Always in sight below the line. */
  picture?: ReactNode;
  /** The details are open until the player closes them. */
  startOpen?: boolean;
  testId?: string;
  /** What a click does instead of opening details. */
  onPick?: () => void;
  children?: ReactNode;
}) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const details = useId();
  const open = chosen ?? startOpen;
  return (
    <div className="app-row">
      <button
        type="button"
        className="app-open"
        data-setting={name}
        data-testid={testId}
        aria-expanded={onPick ? undefined : open}
        aria-controls={onPick ? undefined : details}
        onClick={onPick ?? (() => setChosen(!open))}
      >
        <b>{name}</b>
        <span className={warn ? "text-warn" : undefined}>{value}</span>
        <CaretRight size={14} weight="bold" aria-hidden="true" />
      </button>
      {picture}
      {onPick ? null : (
        <div id={details} className="app-details" hidden={!open}>
          {children}
        </div>
      )}
    </div>
  );
}

/** A line with its own control at the end. */
export function SettingsLine({
  name,
  value,
  children,
}: {
  name: string;
  value?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="app-row app-line" data-setting={name}>
      <b>{name}</b>
      <span>{value}</span>
      {children}
    </div>
  );
}

export function SettingsActions({
  first = false,
  children,
}: {
  /** Nothing stands above them in their group. */
  first?: boolean;
  children: ReactNode;
}) {
  return <div className={`panel-actions flex-wrap gap-y-1 ${first ? "" : "mt-3"}`}>{children}</div>;
}

export function SettingsAction(button: Omit<ComponentProps<"button">, "type" | "className">) {
  return <button type="button" className="panel-link" {...button} />;
}

export function SettingsNote(text: ComponentProps<"p">) {
  return <p className="panel-note" {...text} />;
}

/** A folder, written out in full, or another plain fact. */
export function SettingsText({ children, ...text }: ComponentProps<"p">) {
  return (
    <p className="break-words" {...text}>
      {typeof children === "string" ? foldAtSlashes(children) : children}
    </p>
  );
}

/** Lets a long path continue on the next line after a slash, not in a folder's name. */
export function foldAtSlashes(text: string): ReactNode {
  return text.split(/(?<=[\\/])/).flatMap((part, index) => [
    // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one path don't move.
    index > 0 ? <wbr key={index} /> : null,
    part,
  ]);
}

export function SettingsSwitch({ label, ...control }: ComponentProps<typeof Switch>) {
  return (
    <div className="panel-switch">
      <span>{label}</span>
      <Switch label={label} {...control} />
    </div>
  );
}

export function SettingsList({ children }: { children: ReactNode }) {
  return <PanelRows>{children}</PanelRows>;
}

export function SettingsListItem({
  name,
  note,
  value,
  testId,
}: {
  name: ReactNode;
  note: ReactNode;
  value: ReactNode;
  testId: string;
}) {
  return (
    <PanelItem
      testId={testId}
      name={name}
      note={note}
      end={<span className="tnum text-ink-muted">{value}</span>}
    />
  );
}
