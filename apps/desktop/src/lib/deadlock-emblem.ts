/*
 * The Deadlock emblem as geometry: an outer four-arc ring broken along the
 * 45-degree diagonals, enclosing an eight-wedge spoked wheel carved around a
 * horizontal almond eye with a central iris ring.
 *
 * Units match tf2-emblem.ts (centre at origin, outer radius 11, y downward).
 */
export const DEADLOCK_EMBLEM_OUTER = 11;
export const DEADLOCK_RING_INNER = 9.5;
export const DEADLOCK_RING_DIAG_GAP = 0.72;
export const DEADLOCK_WHEEL_OUTER = 8.35;

export const DEADLOCK_EYE_HALF_X = 6.1;
export const DEADLOCK_EYE_HALF_Y = 3.5;
export const DEADLOCK_EYE_ARC_RADIUS =
  (DEADLOCK_EYE_HALF_X ** 2 + DEADLOCK_EYE_HALF_Y ** 2) / (2 * DEADLOCK_EYE_HALF_Y);
export const DEADLOCK_EYE_ARC_CY = DEADLOCK_EYE_ARC_RADIUS - DEADLOCK_EYE_HALF_Y;

export const DEADLOCK_SPOKE_HALF_V = 0.68;
export const DEADLOCK_SPOKE_HALF_H = 0.55;
export const DEADLOCK_SPOKE_HALF_D = 0.62;

export const DEADLOCK_IRIS_OUTER = 2.35;
export const DEADLOCK_IRIS_INNER = 1.2;

/** Whether an emblem-space point (y grows downward, as on screen) is on the mark. */
export function insideDeadlockEmblem(x: number, y: number): boolean {
  const radius = Math.hypot(x, y);
  const d1 = Math.abs(x - y) / Math.SQRT2;
  const d2 = Math.abs(x + y) / Math.SQRT2;

  if (
    radius <= DEADLOCK_EMBLEM_OUTER &&
    radius >= DEADLOCK_RING_INNER &&
    d1 > DEADLOCK_RING_DIAG_GAP &&
    d2 > DEADLOCK_RING_DIAG_GAP
  ) {
    return true;
  }

  if (radius <= DEADLOCK_IRIS_OUTER && radius >= DEADLOCK_IRIS_INNER) {
    return true;
  }

  if (radius > DEADLOCK_WHEEL_OUTER) return false;

  const outsideEye = Math.hypot(x, Math.abs(y) + DEADLOCK_EYE_ARC_CY) > DEADLOCK_EYE_ARC_RADIUS;
  if (!outsideEye) return false;

  return (
    Math.abs(x) > DEADLOCK_SPOKE_HALF_V &&
    Math.abs(y) > DEADLOCK_SPOKE_HALF_H &&
    d1 > DEADLOCK_SPOKE_HALF_D &&
    d2 > DEADLOCK_SPOKE_HALF_D
  );
}

const fmt = (value: number) => value.toFixed(3);

/** One outer broken-ring arc centred on +x; rotated four times around the origin. */
export const DEADLOCK_OUTER_ARC_PATH = (() => {
  const rOut = DEADLOCK_EMBLEM_OUTER;
  const rIn = DEADLOCK_RING_INNER;
  const aOut0 = -Math.PI / 4 + Math.asin(DEADLOCK_RING_DIAG_GAP / rOut);
  const aOut1 = Math.PI / 4 - Math.asin(DEADLOCK_RING_DIAG_GAP / rOut);
  const aIn0 = -Math.PI / 4 + Math.asin(DEADLOCK_RING_DIAG_GAP / rIn);
  const aIn1 = Math.PI / 4 - Math.asin(DEADLOCK_RING_DIAG_GAP / rIn);

  return [
    `M${fmt(rOut * Math.cos(aOut0))} ${fmt(rOut * Math.sin(aOut0))}`,
    `A${rOut} ${rOut} 0 0 1 ${fmt(rOut * Math.cos(aOut1))} ${fmt(rOut * Math.sin(aOut1))}`,
    `L${fmt(rIn * Math.cos(aIn1))} ${fmt(rIn * Math.sin(aIn1))}`,
    `A${rIn} ${rIn} 0 0 0 ${fmt(rIn * Math.cos(aIn0))} ${fmt(rIn * Math.sin(aIn0))}`,
    "Z",
  ].join("");
})();

/** Upper inner wheel wedge in quadrant I (mirrored across axes by callers). */
export const DEADLOCK_WEDGE_A_PATH = (() => {
  const rW = DEADLOCK_WHEEL_OUTER;
  const rE = DEADLOCK_EYE_ARC_RADIUS;
  const cy = DEADLOCK_EYE_ARC_CY;
  const gV = DEADLOCK_SPOKE_HALF_V;
  const s = DEADLOCK_SPOKE_HALF_D * Math.SQRT2;

  const yEyeV = Math.sqrt(rE ** 2 - gV ** 2) - cy;
  const yOutV = Math.sqrt(rW ** 2 - gV ** 2);

  const kEye = cy + s;
  const xEyeD = (-kEye + Math.sqrt(2 * rE ** 2 - kEye ** 2)) / 2;
  const yEyeD = xEyeD + s;

  const xOutD = (-s + Math.sqrt(2 * rW ** 2 - s ** 2)) / 2;
  const yOutD = xOutD + s;

  return [
    `M${fmt(gV)} ${fmt(yEyeV)}`,
    `A${fmt(rE)} ${fmt(rE)} 0 0 0 ${fmt(xEyeD)} ${fmt(yEyeD)}`,
    `L${fmt(xOutD)} ${fmt(yOutD)}`,
    `A${rW} ${rW} 0 0 1 ${fmt(gV)} ${fmt(yOutV)}`,
    "Z",
  ].join("");
})();

/** Lower outer wheel wedge in quadrant I (mirrored across axes by callers). */
export const DEADLOCK_WEDGE_B_PATH = (() => {
  const rW = DEADLOCK_WHEEL_OUTER;
  const rE = DEADLOCK_EYE_ARC_RADIUS;
  const cy = DEADLOCK_EYE_ARC_CY;
  const gH = DEADLOCK_SPOKE_HALF_H;
  const s = DEADLOCK_SPOKE_HALF_D * Math.SQRT2;

  const kEye = cy - s;
  const xEyeD = (-kEye + Math.sqrt(2 * rE ** 2 - kEye ** 2)) / 2;
  const yEyeD = xEyeD - s;

  const xOutD = (s + Math.sqrt(2 * rW ** 2 - s ** 2)) / 2;
  const yOutD = xOutD - s;

  const xEyeH = Math.sqrt(rE ** 2 - (gH + cy) ** 2);
  const xOutH = Math.sqrt(rW ** 2 - gH ** 2);

  return [
    `M${fmt(xEyeD)} ${fmt(yEyeD)}`,
    `A${fmt(rE)} ${fmt(rE)} 0 0 0 ${fmt(xEyeH)} ${fmt(gH)}`,
    `L${fmt(xOutH)} ${fmt(gH)}`,
    `A${rW} ${rW} 0 0 1 ${fmt(xOutD)} ${fmt(yOutD)}`,
    "Z",
  ].join("");
})();

/** Central iris donut inside the eye (use evenodd fill rule). */
export const DEADLOCK_IRIS_PATH = [
  `M${DEADLOCK_IRIS_OUTER} 0`,
  `A${DEADLOCK_IRIS_OUTER} ${DEADLOCK_IRIS_OUTER} 0 1 0 -${DEADLOCK_IRIS_OUTER} 0`,
  `A${DEADLOCK_IRIS_OUTER} ${DEADLOCK_IRIS_OUTER} 0 1 0 ${DEADLOCK_IRIS_OUTER} 0 Z`,
  `M${DEADLOCK_IRIS_INNER} 0`,
  `A${DEADLOCK_IRIS_INNER} ${DEADLOCK_IRIS_INNER} 0 1 0 -${DEADLOCK_IRIS_INNER} 0`,
  `A${DEADLOCK_IRIS_INNER} ${DEADLOCK_IRIS_INNER} 0 1 0 ${DEADLOCK_IRIS_INNER} 0 Z`,
].join(" ");
