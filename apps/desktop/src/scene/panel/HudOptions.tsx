import { useState } from "react";
import type { HudSchemaControl, HudSchemaView } from "../../lib/bridge";
import { hexToRgb, rgbToHex } from "../../lib/color";
import {
  formatHudRgba,
  hudUnavailableNote,
  hudUnavailableSummary,
  isHudCheckboxOn,
  parseHudRgba,
} from "../../lib/hud-ui";
import { PanelChoice, PanelColor, PanelOnOff, PanelStep } from "./Choices";
import { HudCharacters } from "./HudCharacters";
import { PanelGroup, PanelRow, PanelRows } from "./Panel";

/** The profile's HUD by its author's own options, grouped the way they grouped them. */
export function HudOptions({
  schema,
  draft,
  readFont,
  onChange,
}: {
  schema: HudSchemaView;
  draft: Record<string, string>;
  /** Reads the font of a label in the HUD's files. */
  readFont?: (file: string, label: string) => Promise<ArrayBuffer>;
  onChange: (name: string, value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const all = schema.sections.flatMap((section) => section.controls);
  const unavailable = all.filter((control) => control.unavailableReason);
  const sections = schema.sections
    .map((section) => ({
      ...section,
      controls: section.controls.filter((control) => !control.unavailableReason),
    }))
    .filter((section) => section.controls.length > 0);
  const ownCrosshair = sections.some((section) =>
    section.controls.some((control) => control.controlType === "crosshair"),
  );
  return (
    <div data-testid="hud-options">
      {ownCrosshair ? (
        <p className="panel-note">This HUD draws its own crosshair, on top of TF2's.</p>
      ) : null}
      {sections.map((section) => (
        <PanelGroup key={section.name} title={section.name}>
          {section.controls.map((control) => (
            <HudOption
              key={control.name}
              control={control}
              value={draft[control.name] ?? control.value}
              readFont={readFont}
              onChange={(value) => onChange(control.name, value)}
            />
          ))}
        </PanelGroup>
      ))}
      {unavailable.length > 0 ? (
        <PanelGroup>
          <button
            type="button"
            className="panel-link"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {hudUnavailableSummary(unavailable.length)}
          </button>
          {open ? (
            <PanelRows testId="hud-options-unavailable">
              {unavailable.map((control, index) => (
                <PanelRow
                  // A schema can use one name twice; both are then unavailable.
                  // biome-ignore lint/suspicious/noArrayIndexKey: the list is fixed per schema
                  key={`${control.name}-${index}`}
                  name={control.label}
                  note={hudUnavailableNote(control.unavailableReason ?? "")}
                  on={false}
                  blocked={null}
                />
              ))}
            </PanelRows>
          ) : null}
        </PanelGroup>
      ) : null}
    </div>
  );
}

function HudOption({
  control,
  value,
  readFont,
  onChange,
}: {
  control: HudSchemaControl;
  value: string;
  readFont?: (file: string, label: string) => Promise<ArrayBuffer>;
  onChange: (value: string) => void;
}) {
  const { label } = control;
  switch (control.controlType) {
    case "checkbox":
      return (
        <PanelOnOff
          label={label}
          on={isHudCheckboxOn(value)}
          onChange={(next) => onChange(next ? "true" : "false")}
        />
      );
    case "combo":
      return (
        <PanelChoice
          label={label}
          options={(control.choices ?? []).map((choice) => ({
            id: choice.value,
            label: choice.label,
          }))}
          value={value}
          onPick={onChange}
        />
      );
    case "crosshair":
      return (
        <HudCharacters control={control} value={value} readFont={readFont} onPick={onChange} />
      );
    case "number":
      return (
        <PanelStep
          label={label}
          value={Number(value) || 0}
          min={control.minimum ? Number(control.minimum) : Number.NEGATIVE_INFINITY}
          max={control.maximum ? Number(control.maximum) : Number.POSITIVE_INFINITY}
          onChange={(next) => onChange(String(next))}
        />
      );
    default: {
      const { r, g, b, a } = parseHudRgba(value);
      return (
        <PanelColor
          label={label}
          color={rgbToHex(r, g, b)}
          opacity={a / 255}
          onColor={(hex) => {
            const rgb = hexToRgb(hex);
            if (rgb) onChange(formatHudRgba(rgb.r, rgb.g, rgb.b, a));
          }}
          onOpacity={(next) => onChange(formatHudRgba(r, g, b, Math.round(next * 255)))}
        />
      );
    }
  }
}
