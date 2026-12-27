import type { ReactNode } from "react";
import { SetupFrame } from "./components/SetupFrame";
import { useAppStatus } from "./hooks/useAppStatus";
import { Page, PageColumn, PageColumns } from "./scene/panel/Page";
import { PanelGroup, PanelRow, PanelRows } from "./scene/panel/Panel";

/** First launch with a setup already in TF2: it becomes the first profile. */
export function FirstRunExisting({
  path,
  draftName,
  reasons,
  gameSwitcher,
  onDraftName,
  onSave,
  onChange,
}: {
  path: string;
  draftName: string;
  reasons: string[];
  gameSwitcher?: ReactNode;
  onDraftName: (name: string) => void;
  onSave: () => void;
  onChange: () => void;
}) {
  const { running, busy } = useAppStatus();
  const canSave = !running && !busy && draftName.trim().length > 0;

  return (
    <SetupFrame
      testId="first-run-existing"
      gameSwitcher={gameSwitcher}
      actions={
        <>
          {running ? <p className="t-meta mr-2">Close TF2 to save your setup.</p> : null}
          <button
            type="submit"
            form="first-run-save-form"
            disabled={!canSave}
            className="btn btn-primary"
          >
            Save profile
          </button>
        </>
      }
    >
      <Page
        title="Keep your setup"
        note={path}
        actions={
          <button type="button" className="panel-link" onClick={onChange} disabled={busy}>
            Change TF2 folder
          </button>
        }
      >
        <form
          id="first-run-save-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSave) onSave();
          }}
        >
          <PageColumns>
            <PageColumn>
              <PanelGroup
                title="Profile name"
                action={draftName.trim() ? undefined : <span className="t-meta">Needed</span>}
              >
                <input
                  id="first-run-profile-name"
                  aria-label="Profile name"
                  value={draftName}
                  onChange={(event) => onDraftName(event.target.value)}
                  placeholder="My setup"
                  disabled={busy || running}
                  autoComplete="off"
                  className="panel-field"
                />
              </PanelGroup>
              <PanelGroup title="Your setup">
                {reasons.length > 0 ? (
                  <PanelRows testId="first-run-reasons">
                    {reasons.map((reason) => (
                      <PanelRow key={reason} name={reason} on={false} blocked={null} />
                    ))}
                  </PanelRows>
                ) : null}
                <p className="panel-note">Copied, not moved.</p>
              </PanelGroup>
            </PageColumn>
          </PageColumns>
        </form>
      </Page>
    </SetupFrame>
  );
}
