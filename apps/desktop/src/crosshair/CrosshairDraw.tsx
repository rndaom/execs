import { useMemo, useState } from "react";
import { type CopyFeedback, copyButtonLabel, copyToClipboard } from "../lib/copy-ui";
import {
  type CrosshairDesign,
  clampDesign,
  DESIGN_LIMITS,
  DESIGN_STYLE_LABELS,
  DESIGN_STYLES,
  type DesignStyle,
  defaultCrosshairDesign,
  designCode,
  designFromPreset,
  gapApplies,
  maxDesignSize,
  parseDesignCode,
  renderCrosshairDesign,
} from "../lib/crosshair-designer";
import {
  CROSSHAIR_CANVAS_SIZE,
  CUSTOM_CROSSHAIR_SHAPE,
  isBuiltinCrosshairShape,
} from "../lib/crosshair-ui";
import { PanelChoice, PanelOnOff, PanelStep } from "../scene/panel/Choices";
import { PanelGroup, PanelTile, PanelTiles } from "../scene/panel/Panel";
import { CrosshairThumb } from "./CrosshairThumb";
import type { PreviewPixels } from "./crosshairPixels";
import { type CrosshairUse, useCrosshairLook } from "./useCrosshair";

const RADIUS_STYLES: readonly DesignStyle[] = [
  "circle",
  "ring-cross",
  "diamond",
  "square",
  "triangle",
];
const ARMS = ["up", "down", "left", "right"] as const;

function square(design: CrosshairDesign): PreviewPixels {
  const rgba = renderCrosshairDesign(design, null);
  return { width: CROSSHAIR_CANVAS_SIZE, height: CROSSHAIR_CANVAS_SIZE, rgba };
}

/** What a new design starts from: the crosshair in use, where it can be drawn. */
function startFrom(use: CrosshairUse): CrosshairDesign {
  const { shape } = use.draft;
  return (
    use.designFor(shape) ??
    (isBuiltinCrosshairShape(shape) && shape !== CUSTOM_CROSSHAIR_SHAPE
      ? designFromPreset(shape)
      : defaultCrosshairDesign())
  );
}

/**
 * Draws a crosshair from a few measures. The player's own design changes in
 * place; anything else becomes a new one of theirs with the first change.
 */
export function CrosshairDraw({
  use,
  editing,
  onEditing,
}: {
  use: CrosshairUse;
  /** The design to change; null until there is one. */
  editing: string | null;
  onEditing: (name: string) => void;
}) {
  const own = editing !== null && use.own.includes(editing) ? editing : null;
  const saved = own ? use.designFor(own) : null;
  const [start] = useState(() => startFrom(use));
  const design = saved ?? start;
  const label = own && saved ? use.labelFor(own) : "";
  const key = JSON.stringify(design);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a design is its values.
  const pixels = useMemo(() => square(design), [key]);
  useCrosshairLook(use, { name: "design", pixels });
  const [typed, setTyped] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [copied, setCopied] = useState<CopyFeedback>("idle");
  const disabled = use.blocked !== null;

  const save = (next: CrosshairDesign, name = label || "My crosshair") => {
    const kept = use.saveDesign(clampDesign(next), name, saved ? (own ?? undefined) : undefined);
    if (kept !== editing) onEditing(kept);
  };
  const patch = (update: Partial<CrosshairDesign>) => save({ ...design, ...update });
  // One picture for each style, drawn with the lines in use.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a design is its values.
  const styles = useMemo(
    () =>
      DESIGN_STYLES.map((style) => ({
        style,
        pixels: square(
          clampDesign({
            ...design,
            style,
            rotation: 0,
            thickness: Math.max(design.thickness, 2),
            size: style === "dot" ? design.size : Math.min(design.size, 14),
          }),
        ),
      })),
    [key],
  );
  const { style } = design;
  const dot = style === "dot";
  const number = (
    name: string,
    value: number,
    { min, max }: { min: number; max: number },
    change: (value: number) => Partial<CrosshairDesign>,
    more?: { step?: number; unit?: string },
  ) => (
    <PanelStep
      label={name}
      value={value}
      min={min}
      max={max}
      disabled={disabled}
      onChange={(next) => patch(change(next))}
      {...more}
    />
  );

  return (
    <>
      <div className="crosshair-drawn">
        <CrosshairThumb pixels={pixels} color={use.color} size={128} />
        <span>
          <input
            className="panel-field"
            aria-label="Name"
            placeholder="My crosshair"
            maxLength={40}
            disabled={disabled}
            value={typed ?? label}
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
            onBlur={() => {
              const name = typed?.trim();
              setTyped(null);
              if (name && name !== label) save(design, name);
            }}
          />
          <div>
            <button
              type="button"
              className="panel-link"
              onClick={async () => {
                setCopied(await copyToClipboard(designCode(design, label)));
                window.setTimeout(() => setCopied("idle"), 1800);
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
            {own ? (
              <button
                type="button"
                className="panel-link"
                disabled={disabled}
                onClick={() => onEditing(use.saveDesign(design, `${label} copy`.slice(0, 40)))}
              >
                Make a copy
              </button>
            ) : null}
          </div>
        </span>
      </div>
      {code !== null ? (
        <div className="crosshair-code">
          <input
            // biome-ignore lint/a11y/noAutofocus: the field opens to be filled in.
            autoFocus
            className="panel-field"
            aria-label="Design code"
            aria-invalid={code.trim() !== "" || undefined}
            placeholder="execs-crosshair:…"
            value={code}
            onChange={(event) => {
              const shared = parseDesignCode(event.target.value);
              setCode(shared ? null : event.target.value);
              if (shared)
                onEditing(use.saveDesign(shared.design, shared.label ?? "Shared crosshair"));
            }}
          />
          {code.trim() ? <p className="panel-note">That is not a crosshair code.</p> : null}
        </div>
      ) : null}

      <PanelGroup title="Shape">
        <PanelTiles small>
          {styles.map((entry) => (
            <PanelTile
              key={entry.style}
              name={DESIGN_STYLE_LABELS[entry.style]}
              picture={<CrosshairThumb pixels={entry.pixels} color={use.color} size={48} />}
              on={entry.style === style}
              blocked={use.blocked}
              onPick={() => patch({ style: entry.style })}
            />
          ))}
        </PanelTiles>
      </PanelGroup>
      <PanelGroup title="Lines">
        {dot
          ? number(
              "Radius",
              Math.max(design.dotSize, design.size / 4),
              DESIGN_LIMITS.dotSize,
              (dotSize) => ({ dotSize, size: dotSize * 4 }),
            )
          : number(
              RADIUS_STYLES.includes(style) ? "Radius" : "Length",
              design.size,
              { min: DESIGN_LIMITS.size.min, max: maxDesignSize(design) },
              (size) => ({ size }),
            )}
        {dot
          ? null
          : number("Thickness", design.thickness, DESIGN_LIMITS.thickness, (thickness) => ({
              thickness,
            }))}
        {gapApplies(style)
          ? number("Gap", design.gap, DESIGN_LIMITS.gap, (gap) => ({ gap }))
          : null}
        {number(
          "Rotation",
          design.rotation ?? 0,
          { min: 0, max: 355 },
          (rotation) => ({ rotation }),
          { step: 5, unit: "°" },
        )}
        {number("Outline", design.outline, DESIGN_LIMITS.outline, (outline) => ({ outline }))}
        {number(
          "Opacity",
          Math.round((design.opacity / 255) * 100),
          { min: Math.ceil((DESIGN_LIMITS.opacity.min / 255) * 100), max: 100 },
          (percent) => ({ opacity: Math.round((percent / 100) * 255) }),
          { step: 5, unit: "%" },
        )}
        {style === "arms"
          ? ARMS.map((arm) => (
              <PanelOnOff
                key={arm}
                label={`${arm[0].toUpperCase()}${arm.slice(1)}`}
                on={design.arms?.[arm] !== false}
                disabled={disabled}
                onChange={(on) =>
                  patch({
                    arms: {
                      up: true,
                      down: true,
                      left: true,
                      right: true,
                      ...design.arms,
                      [arm]: on,
                    },
                  })
                }
              />
            ))
          : null}
        <PanelOnOff
          label="Shadow"
          on={design.shadow}
          disabled={disabled}
          onChange={(shadow) => patch({ shadow })}
        />
        <PanelOnOff
          label="Smooth edges"
          on={design.smooth === true}
          disabled={disabled}
          onChange={(smooth) => patch({ smooth })}
        />
      </PanelGroup>
      <PanelGroup title="Dot">
        {dot ? null : (
          <PanelOnOff
            label="In the middle"
            on={design.dot}
            disabled={disabled}
            onChange={(next) => patch({ dot: next })}
          />
        )}
        {dot || design.dot ? (
          <PanelChoice
            label="Shape"
            setting="Dot shape"
            options={[
              { id: "round", label: "Round" },
              { id: "square", label: "Square" },
            ]}
            value={design.dotShape ?? "round"}
            disabled={disabled}
            onPick={(shape) => patch({ dotShape: shape === "square" ? "square" : undefined })}
          />
        ) : null}
        {design.dot && !dot
          ? number("Size", design.dotSize, DESIGN_LIMITS.dotSize, (dotSize) => ({ dotSize }))
          : null}
      </PanelGroup>
    </>
  );
}
