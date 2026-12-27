import * as THREE from "three";

type Vec3 = THREE.Vector3Tuple;
export type Spot = { pos: Vec3 /** Turns about Y; 0 faces +Z. */; yaw: number };
/** `fov` is vertical, in degrees. */
export type PlaceCamera = { pos: Vec3; target: Vec3; fov: number };
/** The room a figure takes, in metres from where it stands. */
export type Size = {
  height: number;
  width: number;
  /** How far it reaches over its own height: hats, riders, raised guns. */
  top?: number;
  /** How far it reaches towards the viewer. */
  front?: number;
  /** How far its right arm reaches out while it aims. */
  arm?: number;
  /** Where its soles are in the world. */
  steps?: THREE.Vector3[];
};
export type Shot = { pos: THREE.Vector3; look: THREE.Vector3; fov: number };
/** The camera as the player set it in the game. */
export type Camera = {
  /** Counted across a 4:3 screen, as the game does. */
  fov: number;
  /** The shape the game believes the screen has (`r_aspectratio`); 0 is the screen's own. */
  aspect?: number;
};

const { degToRad, radToDeg, clamp } = THREE.MathUtils;
const slope = (fov: number) => Math.tan(degToRad(fov) / 2);

/** The vertical view that belongs to the game's setting, in degrees. */
export const verticalFov = (fov: number) => 2 * radToDeg(Math.atan(slope(fov) * 0.75));

/**
 * How much narrower everything is drawn when the game is told the screen has
 * another shape: more shows at the sides, and what is high stays as high.
 */
export function squeeze(aspect: number | undefined): number {
  return aspect && aspect > 0 ? clamp(16 / 9 / aspect, 0.4, 1) : 1;
}

/** How much of the picture's height a figure fills, however tall it is. */
const FILL = 0.77;
/** Empty floor under the feet, as part of the picture's height. */
const FLOOR = 0.11;
/** Neither the lowest sole nor the highest tip comes nearer to the edge, from the middle at 0 to 1. */
const EDGE = { low: -0.86, high: 0.93 };

/**
 * One hero in full. The place says from where and through what lens; the
 * distance follows from the hero, so a giant and a small one both stand whole.
 */
export function heroShot(camera: PlaceCamera, spot: Spot, size: Size, wide: number): Shot {
  const feet = new THREE.Vector3(...spot.pos);
  const back = new THREE.Vector3(...camera.pos).sub(feet).setY(0);
  const farthest = Math.max(back.length(), 1);
  if (back.lengthSq() < 1e-6) back.set(Math.sin(spot.yaw), 0, Math.cos(spot.yaw));
  back.normalize();
  const { height, width, top = height, front = 0, steps = [] } = size;
  const steep = clamp((camera.pos[1] - camera.target[1]) / farthest, -0.25, 0.25);
  const from = (tall: number, middle: number): Shot => {
    // Behind the place's own camera there may be a wall: a wider lens makes up for the distance.
    const distance = Math.min(tall / (2 * slope(camera.fov)), farthest);
    const look = feet.clone().setY(feet.y + middle);
    const pos = look.clone().addScaledVector(back, distance);
    pos.y += steep * distance;
    return { pos, look, fov: radToDeg(2 * Math.atan(tall / 2 / distance)) };
  };
  // A small hero stays a little smaller than a large one.
  const fill = FILL * clamp(1 + (height - 1.85) * 0.1, 0.93, 1.08);
  let tall = Math.max(height / fill, width / (0.86 * Math.max(wide, 0.3)));
  const tip = feet.clone().addScaledVector(back, front * 0.35);
  tip.y += Math.max(top, height);
  // What stands or leans nearer to the camera is drawn larger and further out.
  for (let i = 0; ; i++) {
    let middle = tall * (0.5 - FLOOR);
    let shot = from(tall, middle);
    const low = Math.min(...steps.map((step) => upIn(shot, step)));
    if (low < EDGE.low) {
      middle -= ((EDGE.low - low) / 2) * tall;
      shot = from(tall, middle);
    }
    if (upIn(shot, tip) <= EDGE.high || i >= 50) return shot;
    tall *= 1.02;
  }
}

/** How high a point is drawn, from -1 at the bottom to 1 at the top. */
function upIn({ pos, look, fov }: Shot, point: THREE.Vector3): number {
  const ahead = look.clone().sub(pos).normalize();
  const up = new THREE.Vector3(0, 1, 0).addScaledVector(ahead, -ahead.y).normalize();
  const to = point.clone().sub(pos);
  return to.dot(up) / Math.max(to.dot(ahead), 0.1) / slope(fov);
}

/** Behind, to the right and up, for a hero 1.85 m tall. */
const SHOULDER = { back: 2.4, right: 0.82, up: 1.78 };

/** Over the shoulder, as the game's own camera stands. It looks at `aim`. */
export function shoulderShot(
  spot: Spot,
  { height, arm = 0 }: Size,
  aim: THREE.Vector3,
  fov: number,
): Shot {
  const size = clamp(height / 1.85, 0.7, 1.5);
  // The camera of a giant does not move away as much as he is larger.
  const away = 1 + (size - 1) * 0.6;
  // Broad shoulders would stand in front of the enemy.
  const right = SHOULDER.right * away + clamp(arm - 0.45, 0, 0.9) * 1.8;
  const [sin, cos] = [Math.sin(spot.yaw), Math.cos(spot.yaw)];
  const pos = new THREE.Vector3(...spot.pos);
  pos.x += -sin * SHOULDER.back * away - cos * right;
  pos.z += -cos * SHOULDER.back * away + sin * right;
  pos.y += SHOULDER.up * size;
  return { pos, look: aim.clone(), fov: verticalFov(fov) };
}

/** How many times longer the lens is that looks closely at the enemy. */
export const CLOSE = 1.6;

/** A longer lens and not a step ahead: from elsewhere there may be holes in the place. */
export function closeShot({ pos, look, fov }: Shot): Shot {
  return { pos, look, fov: radToDeg(2 * Math.atan(slope(fov) / CLOSE)) };
}

/** How many times longer the lens `fov` is than `plain`, on the way to `CLOSE`. */
export function zoomOf(plain: number, fov: number): number {
  return clamp(slope(plain) / slope(fov), 1, CLOSE);
}

/** Between two shots; `t` runs from 0 to 1. */
export function between(from: Shot, to: Shot, t: number, into: Shot): Shot {
  into.pos.lerpVectors(from.pos, to.pos, t);
  into.look.lerpVectors(from.look, to.look, t);
  into.fov = THREE.MathUtils.lerp(from.fov, to.fov, t);
  return into;
}

/** Whether a ray passes the upright cylinder a figure stands in. */
export function nearFigure(ray: THREE.Ray, spot: Vec3, radius: number, height: number): boolean {
  const { origin, direction } = ray;
  const flat = direction.x ** 2 + direction.z ** 2;
  if (flat < 1e-9) return false;
  const [x, y, z] = spot;
  const t = ((x - origin.x) * direction.x + (z - origin.z) * direction.z) / flat;
  if (t <= 0) return false;
  const aside = Math.hypot(origin.x + direction.x * t - x, origin.z + direction.z * t - z);
  const reached = Math.sqrt(Math.max(0, radius ** 2 - aside ** 2) / flat);
  // Seen from above or below, the ray crosses the cylinder at a slant.
  const at = [t - reached, t + reached].map((s) => origin.y + direction.y * Math.max(0, s));
  return aside < radius && Math.max(...at) > y - 0.2 && Math.min(...at) < y + height + 0.2;
}
