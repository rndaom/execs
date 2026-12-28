import type { DeadlockCrosshairConfig } from "../../lib/bridge";

/** What most heroes add to the gap; the setting comes on top. */
const HERO_GAP = 3;
/** The shade behind a crosshair that its opacity is matched against. */
const BEHIND = 64;

const toLight = (value: number) => (value / 255) ** 2.2;
const toShade = (light: number) => 255 * light ** (1 / 2.2);

/**
 * The game mixes a see-through crosshair with the scene in linear light, a browser does not.
 * Gives the opacity that looks the same here.
 */
export function seenOpacity(color: string, pct: number): number {
  const share = pct / 100;
  if (share <= 0 || share >= 1) return Math.max(0, Math.min(1, share));
  let across = 0;
  let whole = 0;
  for (const at of [1, 3, 5]) {
    const shade = Number.parseInt(color.slice(at, at + 2), 16);
    if (Number.isNaN(shade)) return share;
    const mixed = toShade(toLight(shade) * share + toLight(BEHIND) * (1 - share));
    across += (mixed - BEHIND) * (shade - BEHIND);
    whole += (shade - BEHIND) ** 2;
  }
  return whole === 0 ? share : across / whole;
}

/** Deadlock's crosshair, one unit for one of the game's pixels at 1080p. */
export function DeadlockCrosshairVisual({
  config,
  spread = 0,
  hit = false,
  width = 144,
  height = 108,
  scale = 1,
}: {
  config: DeadlockCrosshairConfig;
  /** How far the lines have moved out while shooting. */
  spread?: number;
  /** Shows the hitmarker. */
  hit?: boolean;
  /** How much of the screen's middle is drawn. */
  width?: number;
  height?: number;
  scale?: number;
}) {
  const { pipHeight: long, dotSize } = config;
  // A line thinner than a pixel of the screen would fall between two of them.
  const seen = (size: number) => (size > 0 ? Math.max(size, 1 / scale) : 0);
  const thick = seen(config.pipWidth);
  const gap =
    config.pipGap + (config.pipGapCollapse ? 0 : HERO_GAP) + (config.pipGapStatic ? 0 : spread);
  const lines =
    thick > 0 && long > 0
      ? [
          { id: "top", x: -thick / 2, y: -gap - long, w: thick, h: long },
          { id: "bottom", x: -thick / 2, y: gap, w: thick, h: long },
          { id: "left", x: -gap - long, y: -thick / 2, w: long, h: thick },
          { id: "right", x: gap, y: -thick / 2, w: long, h: thick },
        ]
      : [];
  const edge = seen(config.pipOutlineBorder);
  const out = config.pipOutlineGap + edge / 2;
  const dotEdge = config.dotOutlineBorder;
  return (
    <svg
      width={width * scale}
      height={height * scale}
      viewBox={`${-width / 2} ${-height / 2} ${width} ${height}`}
      aria-hidden="true"
    >
      {edge > 0 ? (
        <g
          fill="none"
          stroke={config.outlineColor}
          strokeWidth={edge}
          opacity={seenOpacity(config.outlineColor, config.pipOutlineOpacityPct)}
          shapeRendering="crispEdges"
        >
          {lines.map(({ id, x, y, w, h }) => (
            <rect key={id} x={x - out} y={y - out} width={w + 2 * out} height={h + 2 * out} />
          ))}
        </g>
      ) : null}
      <g
        fill={config.color}
        opacity={seenOpacity(config.color, config.pipOpacityPct)}
        shapeRendering="crispEdges"
      >
        {lines.map(({ id, x, y, w, h }) => (
          <rect key={id} data-line={id} x={x} y={y} width={w} height={h} />
        ))}
      </g>
      {dotSize > 0 ? (
        <>
          {dotEdge > 0 ? (
            <circle
              r={dotSize / 2 + config.dotOutlineGap + dotEdge / 2}
              fill="none"
              stroke={config.outlineColor}
              strokeWidth={dotEdge}
              opacity={seenOpacity(config.outlineColor, config.dotOutlineOpacityPct)}
            />
          ) : null}
          <circle
            data-dot=""
            r={dotSize / 2}
            fill={config.color}
            opacity={seenOpacity(config.color, config.dotOpacityPct)}
          />
        </>
      ) : null}
      {hit ? (
        <path
          data-testid="deadlock-hitmarker"
          d="M-34-34l-13-13M34-34l13-13M-34 34l-13 13M34 34l13 13"
          stroke="#fcfcfc"
          strokeWidth={2.1}
        />
      ) : null}
    </svg>
  );
}
