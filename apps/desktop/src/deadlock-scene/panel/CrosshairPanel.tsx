import { useEffect, useRef, useState } from "react";
import { DeadlockCrosshairVisual } from "../../components/deadlock/DeadlockCrosshairVisual";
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
import { Panel, PanelCard, PanelCards, PanelGroup, PanelSlide } from "../../scene/panel/Panel";
import { ColorLine } from "./ColorLine";
import type { DeadlockPanelHost } from "./host";
import "./bars.css";

type Slide = {
  key: {
    [Key in keyof DeadlockCrosshairConfig]: DeadlockCrosshairConfig[Key] extends number
      ? Key
      : never;
  }[keyof DeadlockCrosshairConfig];
  label: string;
  limits: { min: number; max: number };
};

const SLIDES: readonly Slide[] = [
  { key: "pipHeight", label: "Line length", limits: LIMITS.pipHeight },
  { key: "pipWidth", label: "Line thickness", limits: LIMITS.pipWidth },
  { key: "pipGap", label: "Line gap", limits: LIMITS.pipGap },
  { key: "dotSize", label: "Dot size", limits: LIMITS.dotSize },
];

export function CrosshairPanel({ host }: { host: DeadlockPanelHost }) {
  const { crosshair, detail } = host;
  const disabled = host.blocked !== null;
  const shown = crosshair.draft.enabled ? crosshair.draft : stockDeadlockCrosshairConfig();
  const preset = matchingCrosshairPresetId(shown);
  const change = (update: Partial<DeadlockCrosshairConfig>, name: string) => {
    crosshair.replace({ ...shown, ...update, enabled: true }, name);
  };

  return (
    <Panel
      title="Crosshair"
      back="Close"
      onBack={host.onBack}
      foot={
        <div className="crosshair-look">
          <ColorLine
            label="Color"
            color={shown.color}
            swatches={CROSSHAIR_FILL_SWATCHES}
            disabled={disabled}
            onChange={(color) => change({ color }, "Crosshair color")}
          />
        </div>
      }
    >
      {shown.enabled && !detail.crosshairStatus.heroSettingsFound ? (
        <p className="panel-note" data-testid="crosshair-note-settings">
          Deadlock has no settings on this Steam account yet. Start it once, then switch to this
          profile again.
        </p>
      ) : null}
      <PanelGroup>
        <PanelCards small testId="crosshair-presets">
          {DEADLOCK_CROSSHAIR_PRESETS.map(({ id, label, config }) => (
            <PanelCard
              key={id}
              name={label}
              image={null}
              cover={
                <span className="bar-picture">
                  <DeadlockCrosshairVisual config={config} width={96} height={60} scale={1.1} />
                </span>
              }
              on={preset === id}
              open={false}
              onOpen={() => {
                if (!disabled && preset !== id) crosshair.replace(config, label);
              }}
            />
          ))}
        </PanelCards>
        <Code
          config={shown}
          disabled={disabled}
          onUse={(config) => crosshair.replace(config, "Pasted crosshair")}
        />
      </PanelGroup>

      <PanelGroup>
        {SLIDES.map(({ key, label, limits }) => (
          <PanelSlide
            wide
            key={key}
            label={label}
            value={shown[key]}
            {...limits}
            shown={String(shown[key])}
            disabled={disabled}
            onChange={(next) => change({ [key]: next }, label)}
          />
        ))}
      </PanelGroup>
    </Panel>
  );
}

/** The crosshair as text, to share it or to bring someone else's. */
function Code({
  config,
  disabled,
  onUse,
}: {
  config: DeadlockCrosshairConfig;
  disabled: boolean;
  onUse: (config: DeadlockCrosshairConfig) => void;
}) {
  const [copied, setCopied] = useState<CopyFeedback>("idle");
  const [code, setCode] = useState<string | null>(null);
  const reset = useRef(0);
  useEffect(() => () => window.clearTimeout(reset.current), []);
  return (
    <>
      <div className="panel-links">
        <button
          type="button"
          className="panel-link"
          onClick={async () => {
            setCopied(await copyToClipboard(encodeDeadlockCrosshairCode(config)));
            window.clearTimeout(reset.current);
            reset.current = window.setTimeout(() => setCopied("idle"), 1800);
          }}
        >
          {copyButtonLabel(copied, "Copy code")}
        </button>
        <button
          type="button"
          className="panel-link"
          disabled={disabled}
          aria-expanded={code !== null}
          onClick={() => setCode(code === null ? "" : null)}
        >
          Paste code
        </button>
      </div>
      {code !== null ? (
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
              setCode(pasted ? null : event.target.value);
              if (pasted) onUse(pasted);
            }}
          />
          {code.trim() ? <p className="panel-note">That is not a Deadlock crosshair.</p> : null}
        </div>
      ) : null}
    </>
  );
}
