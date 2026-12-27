import type { ReactNode } from "react";
import { SetupFrame } from "./components/SetupFrame";
import { useToast } from "./components/ui/Toast";
import { useAppStatus } from "./hooks/useAppStatus";
import { useLeaveOnEscape } from "./hooks/useLeaveOnEscape";
import { useOpenLink } from "./hooks/useOpenLink";
import type { StartFrom, WizardSpec } from "./lib/bridge";
import { COMFIG_PRESETS } from "./lib/comfig-catalog";
import { OFFICIAL_ADDON_DETAILS } from "./lib/comfig-ui";
import {
  type ComfigPresetId,
  canApplyWizard,
  OFFICIAL_ADDONS,
  type OfficialAddonId,
  START_FROM_OPTIONS,
  wizardApplyCopy,
} from "./lib/first-run-ui";
import { Page, PageColumn, PageColumns } from "./scene/panel/Page";
import { PanelGroup, PanelRow, PanelRows, PanelSwitch } from "./scene/panel/Panel";

export function SetupWizard({
  draftName,
  preset,
  addons,
  creating = false,
  startFrom = null,
  gameSwitcher,
  onDraftName,
  onPreset,
  onToggleAddon,
  onStartFrom,
  onApply,
  onCreateOnly,
  onCancel,
  onChangeFolder,
}: {
  draftName: string;
  preset: ComfigPresetId;
  addons: OfficialAddonId[];
  creating?: boolean;
  /** `null` on first run: there is no active profile to start from. */
  startFrom?: StartFrom | null;
  gameSwitcher?: ReactNode;
  onDraftName: (name: string) => void;
  onPreset: (preset: ComfigPresetId) => void;
  onToggleAddon: (id: OfficialAddonId) => void;
  onStartFrom?: (next: StartFrom) => void;
  onApply: () => void;
  /** Create without switching; offered only when creating another profile. */
  onCreateOnly?: () => Promise<boolean>;
  onCancel?: () => void;
  /** Offered on first run, where this page is all there is. */
  onChangeFolder?: () => void;
}) {
  const openLink = useOpenLink();
  const { running, busy, error } = useAppStatus();
  const toast = useToast();
  const canApply = canApplyWizard(draftName, running, busy);
  const blocked = busy ? "Wait for the current operation to finish." : null;
  useLeaveOnEscape(onCancel !== undefined && !busy && !error, () => onCancel?.());

  const name = (
    <PanelGroup
      title="Profile name"
      action={draftName.trim() ? undefined : <span className="t-meta">Needed</span>}
    >
      <input
        id="wizard-name"
        data-testid="wizard-name"
        aria-label="Profile name"
        value={draftName}
        onChange={(event) => onDraftName(event.target.value)}
        placeholder="My TF2 setup"
        disabled={busy}
        autoComplete="off"
        className="panel-field"
      />
    </PanelGroup>
  );
  const presets = (
    <PanelGroup title="Graphics">
      <PanelRows testId="wizard-presets">
        {COMFIG_PRESETS.map((item) => (
          <PanelRow
            key={item.id}
            name={item.label}
            note={item.description}
            on={preset === item.id}
            blocked={blocked}
            onPick={() => onPreset(item.id)}
          />
        ))}
      </PanelRows>
      <p className="panel-note">
        Packages by{" "}
        <button
          type="button"
          className="panel-link"
          onClick={() => void openLink("https://comfig.app")}
        >
          mastercomfig
        </button>
        , not affiliated with execs
      </p>
    </PanelGroup>
  );
  const extras = (
    <PanelGroup
      title="Add-ons"
      action={
        addons.length > 0 ? <span className="t-meta tnum">{addons.length} on</span> : undefined
      }
    >
      <div data-testid="wizard-addons">
        {OFFICIAL_ADDONS.map((item) => (
          <PanelSwitch
            key={item.id}
            label={item.label}
            note={OFFICIAL_ADDON_DETAILS[item.id]}
            on={addons.includes(item.id)}
            disabled={busy}
            onChange={() => onToggleAddon(item.id)}
          />
        ))}
      </div>
    </PanelGroup>
  );

  return (
    <SetupFrame
      gameSwitcher={gameSwitcher}
      onBack={onCancel && !busy ? onCancel : undefined}
      back="Back to your profile"
      actions={
        <>
          {onCancel ? (
            <button
              type="button"
              data-testid="wizard-cancel"
              disabled={busy}
              onClick={onCancel}
              className="btn btn-ghost"
            >
              Cancel
            </button>
          ) : null}
          {creating && onCreateOnly ? (
            <button
              type="button"
              data-testid="wizard-create-only"
              disabled={!canApply}
              onClick={() => {
                const created = draftName.trim();
                toast.startSave("wizard:create", "Creating profile…");
                void onCreateOnly().then((done) =>
                  done
                    ? toast.finishSave(`${created} created`, "wizard:create")
                    : toast.cancelSave("wizard:create"),
                );
              }}
              className="btn btn-ghost"
            >
              Create
            </button>
          ) : null}
          <button
            type="submit"
            form="setup-wizard"
            data-testid="wizard-apply"
            disabled={!canApply}
            className="btn btn-primary"
          >
            {wizardApplyCopy(running, creating)}
          </button>
        </>
      }
    >
      <Page
        title={creating ? "New profile" : "Your first profile"}
        actions={
          onChangeFolder ? (
            <button type="button" className="panel-link" disabled={busy} onClick={onChangeFolder}>
              Change TF2 folder
            </button>
          ) : undefined
        }
      >
        <form
          id="setup-wizard"
          data-testid="setup-wizard"
          onSubmit={(event) => {
            event.preventDefault();
            if (canApply) onApply();
          }}
        >
          {startFrom && onStartFrom ? (
            <PageColumns>
              <PageColumn>
                {name}
                <PanelGroup title="Start from">
                  <PanelRows testId="wizard-start-from">
                    {START_FROM_OPTIONS.map((option) => (
                      <PanelRow
                        key={option.id}
                        name={option.label}
                        note={option.description}
                        on={startFrom === option.id}
                        blocked={blocked}
                        onPick={() => onStartFrom(option.id)}
                      />
                    ))}
                  </PanelRows>
                </PanelGroup>
              </PageColumn>
              <PageColumn>{presets}</PageColumn>
              <PageColumn>{extras}</PageColumn>
            </PageColumns>
          ) : (
            <PageColumns>
              <PageColumn>
                {name}
                {presets}
              </PageColumn>
              <PageColumn>{extras}</PageColumn>
            </PageColumns>
          )}
        </form>
      </Page>
    </SetupFrame>
  );
}

export function wizardSpec(
  name: string,
  preset: ComfigPresetId,
  addons: OfficialAddonId[],
): WizardSpec {
  return { name: name.trim(), preset, addons };
}
