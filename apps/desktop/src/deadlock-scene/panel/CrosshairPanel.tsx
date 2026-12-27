import { useEffect, useRef, useState } from "react";
import { DeadlockCrosshairVisual } from "../../components/deadlock/DeadlockCrosshairVisual";
import type { DeadlockCrosshairConfig } from "../../lib/bridge";
import { type CopyFeedback, copyButtonLabel, copyToClipboard } from "../../lib/copy-ui";
import {
  CROSSHAIR_FILL_SWATCHES,
  CROSSHAIR_OUTLINE_SWATCHES,
  DEADLOCK_CROSSHAIR_PRESETS,
  encodeDeadlockCrosshairCode,
  DEADLOCK_CROSSHAIR_LIMITS as LIMITS,
  matchingCrosshairPresetId,
  parseDeadlockCrosshairInput,
  stockDeadlockCrosshairConfig,
} from "../../lib/deadlock-crosshair-ui";
import {
  Panel,
  PanelCard,
  PanelCards,
  PanelGroup,
  PanelSlide,
  PanelSwitch,
} from "../../scene/panel/Panel";
import type { SceneMoment } from "../moments";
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
  unit?: string;
};

const opacity = { limits: LIMITS.opacityPct, unit: "%" };
const LINES: readonly Slide[] = [
  { key: "pipHeight", label: "Line length", limits: LIMITS.pipHeight },
  { key: "pipWidth", label: "Line thickness", limits: LIMITS.pipWidth },
  { key: "pipGap", label: "Line gap", limits: LIMITS.pipGap },
  { key: "pipOpacityPct", label: "Line opacity", ...opacity },
];
const LINE_OUTLINE: readonly Slide[] = [
  { key: "pipOutlineBorder", label: "Line outline", limits: LIMITS.outlineBorder },
  { key: "pipOutlineGap", label: "Line outline gap", limits: LIMITS.outlineGap },
  { key: "pipOutlineOpacityPct", label: "Line outline opacity", ...opacity },
];
const DOT: readonly Slide[] = [
  { key: "dotSize", label: "Dot size", limits: LIMITS.dotSize },
  { key: "dotOpacityPct", label: "Dot opacity", ...opacity },
];
const DOT_OUTLINE: readonly Slide[] = [
  { key: "dotOutlineBorder", label: "Dot outline", limits: LIMITS.outlineBorder },
  { key: "dotOutlineGap", label: "Dot outline gap", limits: LIMITS.outlineGap },
  { key: "dotOutlineOpacityPct", label: "Dot outline opacity", ...opacity },
];

export function CrosshairPanel({ host }: { host: DeadlockPanelHost }) {
  const { crosshair, detail, onPlay } = host;
  const disabled = host.blocked !== null;
  const shown = crosshair.draft.enabled ? crosshair.draft : stockDeadlockCrosshairConfig();
  const preset = matchingCrosshairPresetId(shown);
  const change = (update: Partial<DeadlockCrosshairConfig>, name: string, play?: SceneMoment) => {
    crosshair.replace({ ...shown, ...update, enabled: true }, name);
    if (play) onPlay(play);
  };
  const slides = (list: readonly Slide[]) =>
    list.map(({ key, label, limits, unit = "" }) => (
      <PanelSlide
        wide
        key={key}
        label={label}
        value={shown[key]}
        {...limits}
        shown={`${shown[key]}${unit}`}
        disabled={disabled}
        onChange={(next) => change({ [key]: next }, label)}
      />
    ));
  const lines = shown.pipWidth > 0 && shown.pipHeight > 0;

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
        <PanelCards testId="crosshair-presets">
          {DEADLOCK_CROSSHAIR_PRESETS.map(({ id, label, config }) => (
            <PanelCard
              key={id}
              name={label}
              image={null}
              cover={
                <span className="bar-picture">
                  <DeadlockCrosshairVisual config={config} width={104} height={65} scale={1.5} />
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

      <PanelGroup title="Lines">
        {slides(LINES)}
        {lines ? (
          <>
            {slides(LINE_OUTLINE)}
            <PanelSwitch
              label="Spread while shooting"
              on={!shown.pipGapStatic}
              disabled={disabled}
              onChange={(on) => change({ pipGapStatic: !on }, "Spread while shooting", "fire")}
            />
            <PanelSwitch
              label="Same gap for every hero"
              on={shown.pipGapCollapse}
              disabled={disabled}
              onChange={(pipGapCollapse) => change({ pipGapCollapse }, "Same gap for every hero")}
            />
          </>
        ) : null}
      </PanelGroup>

      <PanelGroup title="Dot">
        {slides(DOT)}
        {shown.dotSize > 0 ? slides(DOT_OUTLINE) : null}
      </PanelGroup>

      <PanelGroup title="Outlines">
        <ColorLine
          label="Outline color"
          color={shown.outlineColor}
          swatches={CROSSHAIR_OUTLINE_SWATCHES}
          disabled={disabled}
          onChange={(outlineColor) => change({ outlineColor }, "Outline color")}
        />
      </PanelGroup>

      <PanelGroup
        title="When shooting"
        action={
          <button type="button" className="panel-link" onClick={() => onPlay("fire")}>
            Shoot
          </button>
        }
      >
        <PanelSlide
          wide
          label="Hitmarker"
          value={shown.hitMarkerDurationMs}
          {...LIMITS.hitMarkerDurationMs}
          step={10}
          shown={shown.hitMarkerDurationMs === 0 ? "Off" : `${shown.hitMarkerDurationMs} ms`}
          disabled={disabled}
          onChange={(hitMarkerDurationMs) => change({ hitMarkerDurationMs }, "Hitmarker", "fire")}
        />
        <PanelSwitch
          label="Heroes' own crosshairs"
          on={shown.themed}
          disabled={disabled}
          onChange={(themed) => change({ themed }, "Heroes' own crosshairs")}
        />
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
