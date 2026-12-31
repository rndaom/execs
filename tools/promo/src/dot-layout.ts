import { EMBLEM_OUTER, insideTf2Emblem } from "../../../apps/desktop/src/lib/tf2-emblem";

/**
 * A halftone TF2 emblem anchored toward the bottom-right of a surface,
 * dissolving into a faint grid toward the top-left.
 */
export type FieldDot = {
  x: number;
  y: number;
  /** Emblem coverage, 0–1, from nine sub-samples so the rim is a soft halftone. */
  ink: number;
  /** Resting radius in px. */
  radius: number;
  /** Resting opacity; 0 means the dot is not drawn. */
  alpha: number;
};

export function fieldLayout(width: number, height: number, spacing: number): { dots: FieldDot[] } {
  const radius = Math.min(width, height) * 0.54;
  const cx = width - radius * 0.42;
  const cy = height - radius * 0.38;
  const reach = radius * 2.1;
  const toEmblem = EMBLEM_OUTER / radius;
  const third = spacing / 3;
  const dots: FieldDot[] = [];
  // The grid is aligned to the bottom-right corner, so it looks anchored there.
  for (let y = height % spacing; y <= height; y += spacing) {
    for (let x = width % spacing; x <= width; x += spacing) {
      const distance = Math.hypot(x - cx, y - cy);
      if (distance > reach) continue;
      let hits = 0;
      for (let sy = -1; sy <= 1; sy += 1) {
        for (let sx = -1; sx <= 1; sx += 1) {
          if (insideTf2Emblem((x + sx * third - cx) * toEmblem, (y + sy * third - cy) * toEmblem)) {
            hits += 1;
          }
        }
      }
      const ink = hits / 9;
      const field = (1 - distance / reach) ** 2;
      const corner = 1 - Math.hypot(width - x, height - y) / (radius * 2);
      const t = Math.min(1, Math.max(0, corner));
      // Brightest at the corner, fading as it reaches into the page.
      const weight = 0.3 + 0.7 * t * t * (3 - 2 * t);
      if (ink > 0) {
        dots.push({
          x,
          y,
          ink,
          radius: 2.4 * (0.45 + 0.55 * ink),
          alpha: 0.26 * weight * (0.6 + 0.4 * ink),
        });
      } else if (field > 0.02) {
        dots.push({ x, y, ink, radius: 1, alpha: 0.065 * field * weight });
      }
    }
  }
  return { dots };
}
