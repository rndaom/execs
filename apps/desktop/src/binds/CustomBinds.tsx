import type { ReactNode } from "react";
import type { validateCustomBind } from "../lib/binds-ui";
import { PageColumn, PageColumns } from "../scene/panel/Page";
import { PanelGroup, PanelRows } from "../scene/panel/Panel";

/** A command of one's own and its key, beside the keys that already run one. */
export function CustomBinds({
  titled,
  command,
  placeholder = "say gg; voicemenu 2 6",
  validation,
  onCommand,
  recorder,
  children,
}: {
  /** Needed below the other categories; the page's own tab says it otherwise. */
  titled: boolean;
  command: string;
  placeholder?: string;
  validation: ReturnType<typeof validateCustomBind>;
  onCommand: (command: string) => void;
  /** The row that records the key for `command`. */
  recorder: ReactNode;
  /** A row for each key that runs a command. */
  children: ReactNode[];
}) {
  const findings = validation.findings.filter((finding) => finding.tier !== "block").slice(0, 5);
  return (
    <PageColumns>
      <PageColumn>
        <PanelGroup title={titled ? "Custom commands" : "New command"}>
          <div data-bind-navigation>
            <input
              type="text"
              data-testid="bind-custom-command"
              className="bind-command"
              aria-label="Command"
              aria-describedby="bind-custom-feedback"
              aria-invalid={command.length > 0 && validation.problem !== null}
              autoComplete="off"
              spellCheck={false}
              value={command}
              maxLength={1024}
              placeholder={placeholder}
              onChange={(event) => onCommand(event.target.value)}
            />
            <div id="bind-custom-feedback" aria-live="polite">
              {command && validation.problem ? (
                <p className="panel-note text-warn">{validation.problem}</p>
              ) : null}
              {findings.map((finding) => (
                <p key={`${finding.ruleId}-${finding.from}-${finding.to}`} className="panel-note">
                  {finding.message}
                </p>
              ))}
            </div>
          </div>
          <PanelRows>{recorder}</PanelRows>
        </PanelGroup>
      </PageColumn>
      {children.length > 0 ? (
        <PageColumn>
          <PanelGroup title="Your commands">
            <PanelRows>{children}</PanelRows>
          </PanelGroup>
        </PageColumn>
      ) : null}
    </PageColumns>
  );
}
