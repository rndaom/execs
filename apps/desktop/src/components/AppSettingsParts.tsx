import { type ComponentProps, createContext, type ReactNode, useContext, useId } from "react";
import { PanelGroup, PanelItem, PanelPick, PanelRows } from "../scene/panel/Panel";
import { Segmented } from "./ui/Segmented";
import { Switch } from "./ui/Switch";

/**
 * App settings are a page beside Home in TF2 and a pane beside the sidebar in
 * Deadlock. They say and do the same; these parts take the look of the place.
 */
export const AppSettingsPage = createContext(false);

export function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  if (useContext(AppSettingsPage)) return <PanelGroup title={title}>{children}</PanelGroup>;
  return (
    <section
      aria-labelledby={id}
      className="grid min-w-0 gap-3 border-edge border-t pt-5 pb-2 first:border-t-0 first:pt-0 md:grid-cols-[minmax(160px,0.5fr)_minmax(0,1fr)] md:gap-5"
    >
      <h2 id={id} className="t-section">
        {title}
      </h2>
      <div className="min-w-0">{children}</div>
    </section>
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
  return useContext(AppSettingsPage) ? (
    <div className={`panel-actions flex-wrap gap-y-1 ${first ? "" : "mt-2"}`}>{children}</div>
  ) : (
    <div className={`flex flex-wrap items-center gap-2 ${first ? "" : "mt-3"}`}>{children}</div>
  );
}

export function SettingsAction({
  icon,
  trail,
  children,
  ...button
}: Omit<ComponentProps<"button">, "type" | "className"> & { icon?: ReactNode; trail?: ReactNode }) {
  const page = useContext(AppSettingsPage);
  return (
    <button type="button" className={page ? "panel-link" : "btn btn-ghost"} {...button}>
      {page ? null : icon}
      {children}
      {page ? null : trail}
    </button>
  );
}

export function SettingsNote({ className = "mt-2", ...text }: ComponentProps<"p">) {
  return (
    <p className={useContext(AppSettingsPage) ? "panel-note" : `t-meta ${className}`} {...text} />
  );
}

/** A folder, written out in full, or another plain fact. */
export function SettingsText({ children, ...text }: ComponentProps<"p">) {
  return useContext(AppSettingsPage) ? (
    <p className="break-words" {...text}>
      {typeof children === "string" ? foldAtSlashes(children) : children}
    </p>
  ) : (
    <p className="t-body min-w-0 break-all text-ink-muted" {...text}>
      {children}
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

export function SettingsSwitch({
  label,
  checked,
  disabled,
  testId,
  onChange,
}: ComponentProps<typeof Switch>) {
  const control = (
    <Switch
      label={label}
      checked={checked}
      disabled={disabled}
      testId={testId}
      onChange={onChange}
    />
  );
  return useContext(AppSettingsPage) ? (
    <div className="panel-switch">
      <span>{label}</span>
      {control}
    </div>
  ) : (
    <div className="flex min-h-8 items-center justify-between gap-4">
      <span className="t-row">{label}</span>
      {control}
    </div>
  );
}

export function SettingsChoice<Id extends string>({
  label,
  options,
  value,
  disabled,
  testIdPrefix,
  onChange,
}: {
  label: string;
  options: { id: Id; label: string }[];
  value: Id;
  disabled: boolean;
  testIdPrefix: string;
  onChange: (id: Id) => void;
}) {
  return useContext(AppSettingsPage) ? (
    <PanelPick
      title
      label={label}
      options={options}
      value={value}
      disabled={disabled}
      onPick={onChange}
    />
  ) : (
    <div className="flex min-h-11 flex-wrap items-center justify-between gap-3">
      <span className="t-row">{label}</span>
      <Segmented
        label={label}
        options={options}
        value={value}
        disabled={disabled}
        testIdPrefix={testIdPrefix}
        onChange={onChange}
      />
    </div>
  );
}

export function SettingsList({ children }: { children: ReactNode }) {
  return useContext(AppSettingsPage) ? (
    <PanelRows>{children}</PanelRows>
  ) : (
    <ul className="divide-y divide-edge">{children}</ul>
  );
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
  return useContext(AppSettingsPage) ? (
    <PanelItem
      testId={testId}
      name={name}
      note={note}
      end={<span className="tnum text-ink-muted">{value}</span>}
    />
  ) : (
    <li data-testid={testId} className="flex min-w-0 items-baseline justify-between gap-4 py-2">
      <span className="min-w-0">
        <span className="t-row block">{name}</span>
        {note ? <span className="t-meta block">{note}</span> : null}
      </span>
      <span className="t-row shrink-0 tabular-nums">{value}</span>
    </li>
  );
}
