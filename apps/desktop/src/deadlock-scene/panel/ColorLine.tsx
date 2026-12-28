import { ColorPicker } from "../../crosshair/ColorPicker";
import { hexToRgb, rgbToHex } from "../../lib/color";
import type { CrosshairColor } from "../../lib/crosshair-ui";
import "./bars.css";

const NAMES = ["Deadlock's own"];

const rgb = (hex: string): CrosshairColor => {
  const color = hexToRgb(hex);
  return color ? [color.r, color.g, color.b] : [255, 255, 255];
};

/** One colour by its name, in the `#RRGGBB` Deadlock's settings use. */
export function ColorLine({
  label,
  color,
  swatches,
  disabled,
  onChange,
}: {
  label: string;
  color: string;
  /** The first is the game's own. */
  swatches: readonly string[];
  disabled: boolean;
  onChange: (color: string) => void;
}) {
  return (
    <div className="color-line">
      <span aria-hidden="true">{label}</span>
      <ColorPicker
        label={label}
        color={rgb(color)}
        swatches={swatches.map((hex, place) => ({ name: NAMES[place] ?? hex, rgb: rgb(hex) }))}
        disabled={disabled}
        onChange={(next) => onChange(rgbToHex(...next).toUpperCase())}
      />
    </div>
  );
}
