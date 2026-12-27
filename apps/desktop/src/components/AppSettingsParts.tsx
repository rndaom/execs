import type { ComponentProps, ReactNode } from "react";
import { PanelGroup, PanelItem, PanelPick, PanelRows } from "../scene/panel/Panel";
import { Switch } from "./ui/Switch";

export function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  return <PanelGroup title={title}>{children}</PanelGroup>;
}

export function SettingsActions({
  first = false,
  children,
}: {
  /** Nothing stands above them in their group. */
  first?: boolean;
  children: ReactNode;
}) {
  return <div className={`panel-actions flex-wrap gap-y-1 ${first ? "" : "mt-2"}`}>{children}</div>;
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

export function SettingsChoice<Id extends string>({
  label,
  options,
  value,
  disabled,
  onChange,
}: {
  label: string;
  options: { id: Id; label: string }[];
  value: Id;
  disabled: boolean;
  onChange: (id: Id) => void;
}) {
  return (
    <PanelPick
      title
      label={label}
      options={options}
      value={value}
      disabled={disabled}
      onPick={onChange}
    />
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
  name: string;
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
