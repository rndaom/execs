import { ArrowLeft } from "@phosphor-icons/react";
import { createContext, type ReactNode, useContext, useEffect, useRef } from "react";
import { useAppStatus } from "../hooks/useAppStatus";
import "../frame.css";
import "../setup.css";
import { OperationError } from "./ui/OperationError";
import { Wordmark } from "./ui/Wordmark";

/** Version, updates, help and App settings, below every page that has no Home row. */
export const SetupLinks = createContext<ReactNode>(null);

/** A `Page` over a row with its buttons, before a profile is open. */
export function SetupPage({
  onBack,
  back,
  error,
  actions,
  children,
}: {
  /** Shows the arrow beside the title. */
  onBack?: () => void;
  /** Where the arrow leads, read out to those who can't see it. */
  back?: string;
  error?: ReactNode;
  /** The page's buttons, the main one last. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const links = useContext(SetupLinks);
  const content = useRef<HTMLDivElement>(null);
  // What led here is gone, so the keyboard and screen readers carry on at the top.
  useEffect(() => {
    if (document.activeElement !== document.body) return;
    content.current
      ?.querySelector<HTMLElement>(".panel-back, [data-pane-heading]")
      ?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="frame">
      <div className="settings-scroll">
        <div ref={content} className="settings-content">
          {onBack ? (
            <button
              type="button"
              data-testid="page-back"
              className="panel-back"
              aria-label={back}
              onClick={onBack}
            >
              <ArrowLeft size={18} />
            </button>
          ) : null}
          <div className="settings-pane">{children}</div>
        </div>
      </div>
      {error}
      {actions || links ? (
        <div className="setup-row">
          {actions ? <div className="setup-actions">{actions}</div> : null}
          {links}
        </div>
      ) : null}
    </div>
  );
}

/** `SetupPage` with a header of its own, while there is no profile menu to show. */
export function SetupFrame({
  gameSwitcher,
  testId,
  ...page
}: {
  gameSwitcher?: ReactNode;
  testId?: string;
  onBack?: () => void;
  back?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { error, dismissError } = useAppStatus();
  return (
    <section className="setup" data-testid={testId}>
      <header data-reveal="header" className="setup-top">
        <Wordmark target />
        {gameSwitcher}
      </header>
      <SetupPage {...page} error={<OperationError message={error} onDismiss={dismissError} />} />
    </section>
  );
}
