import { useId, useState } from "react";
import { hexToRgb, rgbToHex } from "../lib/color";
import { hsvToRgb, rgbToHsv } from "../lib/crosshair-color";
import type { CrosshairColor } from "../lib/crosshair-ui";
import { PanelLine } from "../scene/panel/Panel";
import "./crosshair.css";

/** Colours players commonly pick for a crosshair; TF2's default first. */
const CROSSHAIR_SWATCHES: readonly { name: string; rgb: CrosshairColor }[] = [
  { name: "TF2's own", rgb: [200, 200, 200] },
  { name: "White", rgb: [255, 255, 255] },
  { name: "Green", rgb: [0, 255, 0] },
  { name: "Cyan", rgb: [0, 255, 255] },
  { name: "Yellow", rgb: [255, 255, 0] },
  { name: "Magenta", rgb: [255, 0, 255] },
  { name: "Red", rgb: [255, 0, 0] },
  { name: "Orange", rgb: [255, 128, 0] },
];

/**
 * Common colours in one line, and any other behind the last one. RGB stays
 * authoritative: merely opening the field never quantizes a saved colour.
 */
export function ColorPicker({
  color,
  swatches = CROSSHAIR_SWATCHES,
  label = "Color",
  disabled = false,
  onChange,
}: {
  color: CrosshairColor;
  swatches?: readonly { name: string; rgb: CrosshairColor }[];
  label?: string;
  disabled?: boolean;
  onChange: (color: CrosshairColor) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [lastHue, setLastHue] = useState(0);
  const [entry, setEntry] = useState<string | null>(null);
  const hsv = rgbToHsv(color);
  const hue = hsv.s === 0 ? lastHue : hsv.h;
  const hex = rgbToHex(...color);
  const same = (rgb: CrosshairColor) => rgb.join() === color.join();
  const common = swatches.some(({ rgb }) => same(rgb));
  function change(h: number, s: number, v: number) {
    setLastHue(h);
    setEntry(null);
    onChange(hsvToRgb(h, s, v));
  }
  function fromPointer(event: React.PointerEvent<HTMLElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    change(
      hue,
      Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      Math.min(1, Math.max(0, 1 - (event.clientY - rect.top) / rect.height)),
    );
  }
  return (
    <>
      <fieldset className="crosshair-colors" aria-label={label} data-setting={label}>
        {swatches.map(({ name, rgb }) => (
          <button
            key={name}
            type="button"
            title={name}
            aria-label={name}
            aria-pressed={same(rgb)}
            disabled={disabled}
            style={{ background: rgbToHex(...rgb) }}
            onClick={() => {
              setEntry(null);
              onChange(rgb);
            }}
          />
        ))}
        <button
          type="button"
          className="crosshair-any"
          title="Any color"
          aria-label="Any color"
          aria-expanded={open}
          aria-controls={`${id}-any`}
          data-on={common ? undefined : "true"}
          disabled={disabled}
          onClick={() => setOpen((current) => !current)}
        >
          {common ? null : <span style={{ background: hex }} />}
        </button>
      </fieldset>
      <div id={`${id}-any`} hidden={!open}>
        <div
          className="crosshair-field"
          style={{
            background: `linear-gradient(to top, black, transparent), linear-gradient(to right, white, transparent), hsl(${hue} 100% 50%)`,
          }}
          onPointerDown={(event) => {
            if (disabled) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            fromPointer(event);
          }}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) fromPointer(event);
          }}
        >
          <span
            aria-hidden="true"
            style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: hex }}
          />
        </div>
        <input
          type="range"
          className="range crosshair-hue"
          aria-label="Hue"
          min={0}
          max={359}
          value={Math.round(hue)}
          disabled={disabled}
          onChange={(event) => change(Number(event.target.value), hsv.s || 1, hsv.v || 1)}
        />
        <PanelLine label="Hex">
          <input
            aria-invalid={(entry !== null && hexToRgb(entry) === null) || undefined}
            className="panel-number crosshair-hex tnum"
            value={entry ?? hex}
            spellCheck={false}
            maxLength={7}
            disabled={disabled}
            onChange={(event) => {
              const value = event.target.value;
              setEntry(value);
              const rgb = hexToRgb(value);
              if (rgb) onChange([rgb.r, rgb.g, rgb.b]);
            }}
            // What was kept shows again once the field is left.
            onBlur={() => setEntry(null)}
          />
        </PanelLine>
      </div>
    </>
  );
}
