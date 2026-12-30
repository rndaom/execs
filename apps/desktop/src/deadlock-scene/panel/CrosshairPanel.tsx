import { useEffect, useRef, useState } from "react";
import { DeadlockCrosshairVisual } from "../../components/deadlock/DeadlockCrosshairVisual";
import { ContextMenuItem } from "../../components/ui/ContextMenu";
import type { DeadlockCrosshairConfig } from "../../lib/bridge";
import { type CopyFeedback, copyButtonLabel, copyToClipboard } from "../../lib/copy-ui";
import {
  CROSSHAIR_FILL_SWATCHES,
  DEADLOCK_CROSSHAIR_PRESETS,
  encodeDeadlockCrosshairCode,
  DEADLOCK_CROSSHAIR_LIMITS as LIMITS,
  matchingCrosshairPresetId,
  parseDeadlockCrosshairInput,
  stockDeadlockCrosshairConfig,
} from "../../lib/deadlock-crosshair-ui";
import { PanelLook, PanelLooks, PanelStep } from "../../scene/panel/Choices";
import { PageMenu } from "../../scene/panel/PageMenu";
import { Panel, PanelGroup } from "../../scene/panel/Panel";
import { ColorLine } from "./ColorLine";
import type { DeadlockPanelHost } from "./host";
import "./bars.css";

type Size = {
  key: {
    [Key in keyof DeadlockCrosshairConfig]: DeadlockCrosshairConfig[Key] extends number
      ? Key
      : never;
  }[keyof DeadlockCrosshairConfig];
  label: string;
  limits: { min: number; max: number };
};

const SIZES: readonly Size[] = [
  { key: "pipHeight", label: "Line length", limits: LIMITS.pipHeight },
  { key: "pipWidth", label: "Line thickness", limits: LIMITS.pipWidth },
  { key: "pipGap", label: "Line gap", limits: LIMITS.pipGap },
  { key: "dotSize", label: "Dot size", limits: LIMITS.dotSize },
];

export function CrosshairPanel({ host }: { host: DeadlockPanelHost }) {
  const { crosshair, detail } = host;
  const { blocked } = host;
  const disabled = blocked !== null;
  const shown = crosshair.draft.enabled ? crosshair.draft : stockDeadlockCrosshairConfig();
  const preset = matchingCrosshairPresetId(shown);
  const [pasting, setPasting] = useState(false);
  const change = (update: Partial<DeadlockCrosshairConfig>, name: string) => {
    crosshair.replace({ ...shown, ...update, enabled: true }, name);
  };

  return (
    <Panel
      title="Crosshair"
      back="Close"
      onBack={host.onBack}
      action={
        <PageMenu>
          {(close) => (
            <>
              <CopyCode config={shown} />
              <ContextMenuItem
                disabled={disabled}
                title={blocked ?? undefined}
                onSelect={() => {
                  close();
                  setPasting(true);
                }}
              >
                Paste code…
              </ContextMenuItem>
            </>
          )}
        </PageMenu>
      }
    >
      {pasting && !disabled ? (
        <PasteCode
          onClose={() => setPasting(false)}
          onUse={(config) => {
            setPasting(false);
            crosshair.replace(config, "Pasted crosshair");
          }}
        />
      ) : null}
      {shown.enabled && !detail.crosshairStatus.heroSettingsFound ? (
        <p className="panel-note" data-testid="crosshair-note-settings">
          Deadlock has no settings on this Steam account yet. Start it once, then switch to this
          profile again.
        </p>
      ) : null}
      <PanelGroup>
        <PanelLooks label="Crosshairs" small testId="crosshair-presets">
          {DEADLOCK_CROSSHAIR_PRESETS.map(({ id, label, config }) => (
            <PanelLook
              key={id}
              name={label}
              picture={
                <span className="bar-picture">
                  <DeadlockCrosshairVisual config={config} width={96} height={60} scale={1.1} />
                </span>
              }
              on={preset === id}
              blocked={blocked}
              onPick={() => crosshair.replace(config, label)}
            />
          ))}
        </PanelLooks>
        <div className="panel-choices">
          {SIZES.map(({ key, label, limits }) => (
            <PanelStep
              key={key}
              label={label}
              value={shown[key]}
              {...limits}
              disabled={disabled}
              onChange={(next) => change({ [key]: next }, label)}
            />
          ))}
          <ColorLine
            label="Color"
            color={shown.color}
            swatches={CROSSHAIR_FILL_SWATCHES}
            disabled={disabled}
            onChange={(color) => change({ color }, "Crosshair color")}
          />
        </div>
      </PanelGroup>
    </Panel>
  );
}

/** The crosshair as text, to share it. The menu stays, so that it can say it worked. */
function CopyCode({ config }: { config: DeadlockCrosshairConfig }) {
  const [copied, setCopied] = useState<CopyFeedback>("idle");
  const reset = useRef(0);
  useEffect(() => () => window.clearTimeout(reset.current), []);
  return (
    <ContextMenuItem
      onSelect={async () => {
        setCopied(await copyToClipboard(encodeDeadlockCrosshairCode(config)));
        window.clearTimeout(reset.current);
        reset.current = window.setTimeout(() => setCopied("idle"), 1800);
      }}
    >
      {copyButtonLabel(copied, "Copy code")}
    </ContextMenuItem>
  );
}

/** Someone else's crosshair, from its text. */
function PasteCode({
  onUse,
  onClose,
}: {
  onUse: (config: DeadlockCrosshairConfig) => void;
  onClose: () => void;
}) {
  const [code, setCode] = useState("");
  return (
    <div className="crosshair-code">
      <textarea
        // biome-ignore lint/a11y/noAutofocus: the field opens to be filled in.
        autoFocus
        rows={2}
        className="panel-field"
        aria-label="Crosshair code"
        aria-invalid={code.trim() !== "" || undefined}
        placeholder="DLX1:…, or lines from citadel_hero_settings.lst"
        spellCheck={false}
        value={code}
        onChange={(event) => {
          const pasted = parseDeadlockCrosshairInput(event.target.value);
          setCode(event.target.value);
          if (pasted) onUse(pasted);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          onClose();
        }}
        onBlur={(event) => {
          // It stays the active element while another window has the keyboard.
          if (!code.trim() && document.activeElement !== event.target) onClose();
        }}
      />
      {code.trim() ? <p className="panel-note">That is not a Deadlock crosshair.</p> : null}
    </div>
  );
}
