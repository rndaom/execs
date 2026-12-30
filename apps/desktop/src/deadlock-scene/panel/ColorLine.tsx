import { useId, useState } from "react";
import { ColorPicker } from "../../crosshair/ColorPicker";
import { hexToRgb, rgbToHex } from "../../lib/color";
import type { CrosshairColor } from "../../lib/crosshair-ui";
import "../../scene/panel/choices.css";
import "./bars.css";

const NAMES = ["Deadlock's own"];

const rgb = (hex: string): CrosshairColor => {
  const color = hexToRgb(hex);
  return color ? [color.r, color.g, color.b] : [255, 255, 255];
};

/** One color, in the `#RRGGBB` Deadlock's settings use. Its line opens the others. */
export function ColorLine({
  label,
  setting = label,
  color,
  swatches,
  disabled,
  onChange,
}: {
  label: string;
  /** Its full name, where the panel's title says part of it. */
  setting?: string;
  color: string;
  /** The first is the game's own. */
  swatches: readonly string[];
  disabled: boolean;
  onChange: (color: string) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="panel-choice" data-setting={setting}>
        <button
          type="button"
          className="panel-choice-line"
          aria-label={label === setting ? undefined : `${label}, ${setting}`}
          aria-expanded={open}
          aria-controls={id}
          disabled={disabled}
          onClick={() => setOpen((on) => !on)}
        >
          {label}
        </button>
        <span aria-hidden="true" className="panel-choice-dot" style={{ background: color }} />
      </div>
      {open ? (
        <div id={id} className="color-line">
          <ColorPicker
            label={`${setting} choices`}
            color={rgb(color)}
            swatches={swatches.map((hex, place) => ({ name: NAMES[place] ?? hex, rgb: rgb(hex) }))}
            disabled={disabled}
            onChange={(next) => onChange(rgbToHex(...next).toUpperCase())}
          />
        </div>
      ) : null}
    </>
  );
}
