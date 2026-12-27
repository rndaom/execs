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
  /** The page is as tall as the window and its content scrolls by itself. */
  fill?: boolean;
  testId?: string;
  children: ReactNode;
}) {
  const notice = useContext(PanelNotice);
  const page = useRef<HTMLElement | null>(null);
  useShowFound(page, title, { tabs, tab, onTab });
  const tabbed = tabs && tabs.length > 1;
  return (
    <section ref={page} className="page" data-fill={fill || undefined} data-testid={testId}>
      <header className="page-top">
        <div>
          <h1 data-pane-heading tabIndex={-1}>
            {title}
          </h1>
          {note ? <p className="panel-note">{note}</p> : null}
        </div>
        {actions ? <div className="page-actions">{actions}</div> : null}
      </header>
      {tabbed || find ? (
        <div className="page-bar">
          {tabbed ? (
            <PanelTabs tabs={tabs} selected={tab ?? tabs[0].id} onSelect={(id) => onTab?.(id)} />
          ) : null}
          {find}
        </div>
      ) : null}
      {notice}
      {children}
    </section>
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
