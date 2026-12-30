import { Warning } from "@phosphor-icons/react";
import { Children, type CSSProperties, type ReactNode, useContext, useRef } from "react";
import { useShowFound } from "./found";
import { PanelNotice, type PanelTab, PanelTabs } from "./Panel";
import "./panel.css";
import "./page.css";

/** A panel as wide as the window: the same parts, below one title row. */
export function Page({
  title,
  note,
  actions,
  tabs,
  tab,
  onTab,
  find,
  inline = false,
  fill = false,
  testId,
  children,
}: {
  title: string;
  /** One short line below the title, such as whose backpack this is. */
  note?: ReactNode;
  /** `panel-link` buttons, and a real button only for the one thing the page is for. */
  actions?: ReactNode;
  tabs?: readonly PanelTab[];
  tab?: string;
  onTab?: (id: string) => void;
  /** A `PanelFind`, at the end of the tabs' line. */
  find?: ReactNode;
  /** The tabs are on the title's own line. */
  inline?: boolean;
  /** The page is as tall as the window and its content scrolls by itself. */
  fill?: boolean;
  testId?: string;
  children: ReactNode;
}) {
  const notice = useContext(PanelNotice);
  const page = useRef<HTMLElement | null>(null);
  useShowFound(page, title, { tabs, tab, onTab });
  const words =
    tabs && tabs.length > 1 ? (
      <PanelTabs tabs={tabs} selected={tab ?? tabs[0].id} onSelect={(id) => onTab?.(id)} />
    ) : null;
  return (
    <section ref={page} className="page" data-fill={fill || undefined} data-testid={testId}>
      <header className="page-top" data-inline={inline || undefined}>
        <div>
          <h1 data-pane-heading tabIndex={-1}>
            {title}
          </h1>
          {note ? <p className="panel-note">{note}</p> : null}
        </div>
        {inline ? words : null}
        {actions ? <div className="page-actions">{actions}</div> : null}
      </header>
      {(words && !inline) || find ? (
        <div className="page-bar">
          {inline ? null : words}
          {find}
        </div>
      ) : null}
      {notice}
      {children}
    </section>
  );
}

/** One line about the page, or with `problem` about what needs the player, and what settles it. */
export function PageLine({
  problem = false,
  testId,
  actions,
  children,
}: {
  problem?: boolean;
  testId?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className="page-line"
      role={problem ? "alert" : undefined}
      data-problem={problem || undefined}
      data-testid={testId}
    >
      <span>
        {problem ? <Warning size={17} aria-hidden="true" /> : null}
        {children}
      </span>
      {actions}
    </div>
  );
}

/**
 * `PageColumn`s side by side, as many as fit, each as wide as a panel's list.
 * With `flow`, groups run on from one column to the next by themselves: for long
 * lists only, because a group that grows can push others to the next column.
 */
export function PageColumns({ flow = false, children }: { flow?: boolean; children: ReactNode }) {
  return (
    <div
      className="page-columns"
      data-flow={flow || undefined}
      style={{ "--page-count": Children.toArray(children).length } as CSSProperties}
    >
      {children}
    </div>
  );
}

/** Groups that stay below each other. */
export function PageColumn({ children }: { children: ReactNode }) {
  return <div className="page-column">{children}</div>;
}
