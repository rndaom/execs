import * as THREE from "three";
import type { Pack, PackMaterial } from "./pack";

type Vec3 = THREE.Vector3Tuple;
/** Linear light arriving from +x, -x, +y, -y, +z, -z. */
export type AmbientCube = Vec3[];
export type PlaceCamera = { pos: Vec3; target: Vec3 /** Vertical, in degrees. */; fov: number };
/** `yaw` turns about Y; 0 faces +Z. */
export type Spot = { class: string; pos: Vec3; yaw: number };
export type Fog = { color: Vec3; start: number; end: number; max: number } | null;
type Meta = {
  exposure?: number;
  fog?: Fog;
  skyfog?: Fog;
  lineup?: PlaceCamera;
  spots?: Spot[];
  eye?: PlaceCamera;
  eyeSpots?: Spot[];
  /** `dir` points at the sun; `color` is linear. */
  sun?: { dir: Vec3; color: Vec3 };
  ambient?: { spots?: AmbientCube[]; eyeSpots?: AmbientCube[] };
  sunlit?: { spots?: boolean[]; eyeSpots?: boolean[] };
};
/** One way to look at a place: where the camera is and who stands where. */
export type Setting = {
  camera: PlaceCamera;
  spots: Spot[];
  ambient: AmbientCube[];
  sunlit: boolean[];
};

/** What the game's graphics levels change, in the order they are noticed. */
export type Quality = {
  /** Texture levels left out; 1 halves the sharpness. */
  coarse: number;
  /** Shadow picture size; 0 is no shadows. */
  shadows: number;
  /** Still colour, a reflection of the place, or one with people in it. */
  water: "plain" | "world" | "all";
  /** How far grass is drawn, against the map's own distance. */
  grass: number;
  /** How far small props are drawn, against the map's own distance. */
  props: number;
  /** The full or the simple shapes of props. */
  detailed: boolean;
  /** Highlights and rim light on people. */
  shine: number;
  /** Bumps lit from three sides, and reflections on metal and glass. */
  bumps: boolean;
  reflections: boolean;
  glows: boolean;
  /** Anti-aliasing samples; with them the edges of fences are smoothed too. */
  samples: number;
};

export const QUALITY: Record<"low" | "medium" | "high" | "ultra", Quality> = {
  low: {
    coarse: 2,
    shadows: 0,
    water: "plain",
    grass: 0,
    props: 0.45,
    detailed: false,
    shine: 0,
    bumps: false,
    reflections: false,
    glows: false,
    samples: 0,
  },
  medium: {
    coarse: 1,
    shadows: 512,
    water: "world",
    grass: 0.5,
    props: 0.75,
    detailed: false,
    shine: 0.45,
    bumps: false,
    reflections: true,
    glows: true,
    samples: 2,
  },
  high: {
    coarse: 0,
    shadows: 2048,
    water: "all",
    grass: 1,
    props: 1,
    detailed: true,
    shine: 1,
    bumps: true,
    reflections: true,
    glows: true,
    samples: 4,
  },
  ultra: {
    coarse: 0,
    shadows: 4096,
    water: "all",
    grass: 2,
    props: 3,
    detailed: true,
    shine: 1,
    bumps: true,
    reflections: true,
    glows: true,
    samples: 8,
  },
};

/** Every surface writes screen colours itself, so drawing off screen looks the same. */
export const TO_SCREEN = /* glsl */ `
vec3 toScreen(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308))));
}`;

/** Reads a texture with its sharpest levels left out. */
export const SHARPNESS = /* glsl */ `
uniform float uCoarse;
vec4 readMap(sampler2D map, vec2 uv) {
  if (uCoarse <= 0.0) return texture2D(map, uv);
  vec2 size = vec2(textureSize(map, 0));
  vec2 a = dFdx(uv) * size;
  vec2 b = dFdy(uv) * size;
  return textureLod(map, uv, max(uCoarse, 0.5 * log2(max(dot(a, a), dot(b, b)))));
}`;

/** Thins a surface out in a fine even pattern, so it can fade without sorting. */
export const THIN = /* glsl */ `
void thin(float keep) {
  if (keep >= 1.0) return;
  float grain = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))));
  if (grain >= keep) discard;
}`;

const VERTEX = /* glsl */ `
attribute vec2 uv1;
#if defined(VERTEX_LIGHT) || defined(BLEND)
attribute vec4 color;
#endif
varying vec3 vLight;
varying float vBlend;
varying vec2 vUv;
varying vec2 vLm;
varying float vDist;
varying vec3 vWorld;
varying vec3 vNormalW;
varying float vKeep;
#ifdef CARD
uniform float uTime;
uniform vec2 uFade;
uniform float uGrass;
#endif
void main() {
  vUv = uv;
  vLm = uv1;
  vLight = vec3(1.0);
  vBlend = 0.0;
  vKeep = 1.0;
#ifdef VERTEX_LIGHT
  vLight = pow(color.rgb * 2.0, vec3(2.2));
#endif
#ifdef BLEND
  vBlend = color.a;
#endif
#ifdef SKY_DOME
  gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
  vDist = 0.0;
  vWorld = position;
  vNormalW = vec3(0.0, 1.0, 0.0);
#else
  vec4 world = modelMatrix * vec4(position, 1.0);
  #ifdef CARD
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    #ifdef CARD_UPRIGHT
      right = normalize(vec3(right.x, 0.0, right.z));
      up = vec3(0.0, 1.0, 0.0);
    #endif
    world.xyz += right * uv1.x + up * uv1.y;
    #ifndef CARD_UPRIGHT
      // A glow sits in front of its lamp, not halfway inside it.
      world.xyz += normalize(cameraPosition - world.xyz) * length(uv1);
    #endif
    float wave = sin(uTime * 1.7 + world.x * 0.9 + world.z * 1.3);
    world.x += wave * 0.035 * color.a;
    if (uFade.y > 0.0) {
      float away = distance(cameraPosition, world.xyz);
      vKeep = 1.0 - smoothstep(uFade.x * uGrass, uFade.y * uGrass, away);
    }
  #endif
  vWorld = world.xyz;
  vNormalW = mat3(modelMatrix) * normal;
  vec4 seen = viewMatrix * world;
  vDist = -seen.z;
  gl_Position = projectionMatrix * seen;
#endif
}`;

const FRAGMENT = /* glsl */ `
uniform sampler2D map;
uniform sampler2D map2;
uniform sampler2D blendMap;
uniform sampler2D detailMap;
uniform sampler2D normalMap;
uniform sampler2D envMap;
uniform sampler2D lightMap;
uniform samplerCube cube;
uniform vec3 tint;
uniform float alpha;
uniform vec2 detail;
uniform float exposure;
uniform vec3 fogTint;
uniform vec3 fogRange;
uniform float uBumps;
uniform float uReflections;
uniform vec3 envTint;
uniform vec3 envLook;
varying vec3 vLight;
varying float vBlend;
varying vec2 vUv;
varying vec2 vLm;
varying float vDist;
varying vec3 vWorld;
varying vec3 vNormalW;
varying float vKeep;
${TO_SCREEN}
${SHARPNESS}
${THIN}
vec3 lightAt(vec2 at) {
  return texture2D(lightMap, at).rgb;
}
#ifdef BUMP_LIGHT
vec3 bumpedLight(vec3 texel) {
  vec3 a = lightAt(vLm + vec2(0.5, 0.0));
  vec3 b = lightAt(vLm + vec2(0.0, 0.5));
  vec3 c = lightAt(vLm + vec2(0.5, 0.5));
  #ifdef SELF_SHADOWED
    return a * texel.r + b * texel.g + c * texel.b;
  #else
    vec3 n = normalize(texel * 2.0 - 1.0);
    vec3 w = max(vec3(0.0), vec3(
      dot(n, vec3(0.8165, 0.0, 0.5774)),
      dot(n, vec3(-0.4082, 0.7071, 0.5774)),
      dot(n, vec3(-0.4082, -0.7071, 0.5774))));
    w *= w;
    return (a * w.x + b * w.y + c * w.z) / max(1e-4, w.x + w.y + w.z);
  #endif
}
#endif
void main() {
  thin(vKeep);
#ifdef HAS_MAP
  vec4 c = readMap(map, vUv);
#else
  vec4 c = vec4(1.0);
#endif
#ifdef BLEND
  float k = vBlend;
  #ifdef BLEND_MOD
  vec2 m = readMap(blendMap, vUv).rg;
  k = smoothstep(max(0.0, m.g - m.r), min(1.0, m.g + m.r), k);
  #endif
  c.rgb = mix(c.rgb, readMap(map2, vUv).rgb, k);
#endif
#ifdef DETAIL
  c.rgb *= mix(vec3(1.0), 2.0 * readMap(detailMap, vUv * detail.x).rgb, detail.y);
#endif
#ifdef CUTOUT
  #ifdef SMOOTH_EDGE
    c.a = clamp((c.a - CUTOUT) / max(fwidth(c.a), 1e-4) + 0.5, 0.0, 1.0);
    if (c.a <= 0.0) discard;
  #else
    if (c.a < CUTOUT) discard;
  #endif
#endif
  vec3 light = vec3(1.0);
#ifdef VERTEX_LIGHT
  light = vLight * exposure;
#endif
#ifdef LIGHT_MAP
  light = lightAt(vLm);
  #ifdef BUMP_LIGHT
    if (uBumps > 0.0) light = bumpedLight(readMap(normalMap, vUv).rgb);
  #endif
  light *= exposure;
  light /= max(1.0, max(light.r, max(light.g, light.b)) / 4.0);
#endif
#ifdef SELF_ILLUM
  light = mix(light, vec3(1.0), c.a);
#endif
  vec3 rgb = c.rgb * tint * light;
#ifdef ENV
  if (uReflections > 0.0) {
    vec3 N = normalize(vNormalW);
    vec3 V = normalize(vWorld - cameraPosition);
    vec3 r = reflect(V, N);
    vec3 seen = textureCube(cube, vec3(r.x, -r.z, r.y)).rgb;
    seen = mix(seen, seen * seen, envLook.x);
    seen = mix(vec3(dot(seen, vec3(0.299, 0.587, 0.114))), seen, envLook.y);
    float grazing = pow(1.0 - clamp(abs(dot(V, N)), 0.0, 1.0), 5.0);
    float mask = mix(1.0, grazing, envLook.z);
    #if ENV == 1
      mask *= readMap(envMap, vUv).r;
    #elif ENV == 2
      mask *= readMap(normalMap, vUv).a;
    #elif ENV == 3
      mask *= 1.0 - readMap(map, vUv).a;
    #endif
    rgb += seen * envTint * mask;
  }
#endif
#ifdef MODULATE
  gl_FragColor = vec4(mix(vec3(0.5), toScreen(rgb), c.a), 1.0);
  return;
#endif
#if !defined(SKY_DOME) && !defined(NO_FOG)
  float f = clamp((vDist - fogRange.x) / (fogRange.y - fogRange.x), 0.0, fogRange.z);
  #ifdef ADDITIVE
  rgb *= 1.0 - f;
  #else
  rgb = mix(rgb, fogTint, f);
  #endif
#endif
  float shown = 1.0;
#ifdef SEE_THROUGH
  shown = c.a * alpha;
#endif
#ifdef SMOOTH_EDGE
  shown = c.a;
#endif
  rgb = toScreen(rgb);
  #ifdef ADDITIVE
    rgb *= shown;
  #endif
  gl_FragColor = vec4(rgb, shown);
}`;

const WATER_VERTEX = /* glsl */ `
varying vec3 vWorld;
varying vec2 vUv;
varying vec4 vMirror;
uniform mat4 uMirror;
void main() {
  vUv = uv;
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vMirror = uMirror * world;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const WATER_FRAGMENT = /* glsl */ `
uniform sampler2D normalMap;
uniform sampler2D tMirror;
uniform vec3 deep;
uniform vec3 tint;
uniform float cloudy;
uniform vec2 ripple;
uniform float uTime;
uniform float uWater;
uniform vec3 fogTint;
uniform vec3 fogRange;
varying vec3 vWorld;
varying vec2 vUv;
varying vec4 vMirror;
${TO_SCREEN}
void main() {
  vec3 to = cameraPosition - vWorld;
  float away = length(to);
  vec3 V = to / away;
  vec2 at = vUv * ripple;
  vec3 n = texture2D(normalMap, at + uTime * vec2(0.021, 0.013)).xyz
    + texture2D(normalMap, at * 0.61 - uTime * vec2(0.017, 0.024)).xyz - 1.0;
  float glance = pow(1.0 - clamp(V.y, 0.0, 1.0), 3.0);
  vec3 rgb = deep;
  float shown = cloudy;
  if (uWater > 0.0) {
    vec2 screen = vMirror.xy / vMirror.w * 0.5 + 0.5 + n.xy * 0.035 * min(1.0, 6.0 / away);
    vec3 mirrored = pow(texture2D(tMirror, screen).rgb, vec3(2.2)) * tint;
    float strength = mix(0.12, 0.95, glance);
    rgb = mix(deep, mirrored, strength);
    shown = mix(cloudy, 1.0, strength);
  } else {
    rgb = deep * (1.0 + 0.25 * (n.x + n.y));
    shown = max(cloudy, 0.9);
  }
  float f = clamp((away - fogRange.x) / (fogRange.y - fogRange.x), 0.0, fogRange.z);
  gl_FragColor = vec4(toScreen(mix(rgb, fogTint, f)), shown);
}`;

function fogUniforms(fog: Fog | undefined) {
  const { color = [0, 0, 0], start = 0, end = 1, max = 0 } = fog ?? {};
  return {
    fogTint: { value: new THREE.Vector3(...color) },
    fogRange: { value: new THREE.Vector3(start, Math.max(end, start + 0.01), max) },
  };
}

const num = (value: unknown, or: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : or;
function vec3(value: unknown, or: Vec3): THREE.Vector3 {
  const v = Array.isArray(value) && value.length === 3 ? value : or;
  return new THREE.Vector3(num(v[0], or[0]), num(v[1], or[1]), num(v[2], or[2]));
}
function pair(value: unknown): [number, number] | null {
  return Array.isArray(value) && value.length === 2 ? [num(value[0], 0), num(value[1], 0)] : null;
}

const REACH = 1.2;
const STEP = 0.06;
const SIDE = Math.round((REACH * 2) / STEP) + 1;

/** The height of the ground around one spot, so feet can stand on it. */
export class Ground {
  private readonly heights = new Float32Array(SIDE * SIDE);
  private readonly left: number;
  private readonly near: number;

  /** `triangles` holds nine numbers each; the highest one a foot could step on wins. */
  constructor([x, y, z]: Vec3, triangles: ArrayLike<number>) {
    this.left = x - REACH;
    this.near = z - REACH;
    this.heights.fill(Number.NEGATIVE_INFINITY);
    const v = (i: number) => triangles[i] ?? 0;
    for (let i = 0; i + 8 < triangles.length; i += 9) {
      const [ax, ay, az] = [v(i), v(i + 1), v(i + 2)];
      const [bx, by, bz] = [v(i + 3), v(i + 4), v(i + 5)];
      const [cx, cy, cz] = [v(i + 6), v(i + 7), v(i + 8)];
      const area = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(area) < 1e-9) continue;
      const cell = (at: number, from: number) => (at - from) / STEP;
      const x0 = Math.max(0, Math.ceil(cell(Math.min(ax, bx, cx), this.left)));
      const x1 = Math.min(SIDE - 1, Math.floor(cell(Math.max(ax, bx, cx), this.left)));
      const z0 = Math.max(0, Math.ceil(cell(Math.min(az, bz, cz), this.near)));
      const z1 = Math.min(SIDE - 1, Math.floor(cell(Math.max(az, bz, cz), this.near)));
      for (let row = z0; row <= z1; row++) {
        for (let col = x0; col <= x1; col++) {
          const dx = this.left + col * STEP - cx;
          const dz = this.near + row * STEP - cz;
          const a = ((bz - cz) * dx + (cx - bx) * dz) / area;
          const b = ((cz - az) * dx + (ax - cx) * dz) / area;
          if (a < -1e-4 || b < -1e-4 || a + b > 1.0001) continue;
          const height = a * ay + b * by + (1 - a - b) * cy;
          const at = row * SIDE + col;
          if (height < y + 0.5 && height > (this.heights[at] ?? 0)) this.heights[at] = height;
        }
      }
    }
    for (let i = 0; i < this.heights.length; i++) {
      if ((this.heights[i] ?? 0) < y - 1) this.heights[i] = y;
    }
  }

  height(x: number, z: number): number {
    const col = THREE.MathUtils.clamp((x - this.left) / STEP, 0, SIDE - 1.001);
    const row = THREE.MathUtils.clamp((z - this.near) / STEP, 0, SIDE - 1.001);
    const c = Math.floor(col);
    const r = Math.floor(row);
    const at = r * SIDE + c;
    const h = this.heights;
    const top = THREE.MathUtils.lerp(h[at] ?? 0, h[at + 1] ?? 0, col - c);
    const bottom = THREE.MathUtils.lerp(h[at + SIDE] ?? 0, h[at + SIDE + 1] ?? 0, col - c);
    return THREE.MathUtils.lerp(top, bottom, row - r);
  }

  /** The slope under a whole foot, so a pebble does not tip it. */
  normal(x: number, z: number, into: THREE.Vector3): THREE.Vector3 {
    const d = 0.12;
    into.set(
      this.height(x - d, z) - this.height(x + d, z),
      2 * d,
      this.height(x, z - d) - this.height(x, z + d),
    );
    into.normalize();
    // Feet bend only so far.
    if (into.y < 0.86) {
      const flat = Math.sqrt((1 - 0.86 ** 2) / (into.x ** 2 + into.z ** 2));
      into.set(into.x * flat, 0.86, into.z * flat);
    }
    return into;
  }
}

export type Water = { mesh: THREE.Mesh; level: number };

/** One spot in a map. All its light is baked, so lights for people do not change it. */
export class Place {
  readonly root: THREE.Group;
  readonly team: Setting | null;
  readonly eye: Setting | null;
  readonly sun: { dir: THREE.Vector3; color: THREE.Color };
  readonly exposure: number;
  /** Surfaces that mirror the scene; the stage draws the mirrored picture. */
  readonly water: Water[] = [];
  readonly mirror = {
    uMirror: { value: new THREE.Matrix4() },
    tMirror: { value: null as THREE.Texture | null },
  };
  private readonly shared = {
    exposure: { value: 1 },
    uTime: { value: 0 },
    uCoarse: { value: 0 },
    uGrass: { value: 1 },
    uBumps: { value: 1 },
    uReflections: { value: 1 },
    uWater: { value: 1 },
  };
  private readonly held = new Set<{ dispose(): void }>();
  private readonly cutouts: THREE.ShaderMaterial[] = [];
  private readonly grass: THREE.Object3D[] = [];
  private readonly glows: THREE.Object3D[] = [];
  private readonly simple: THREE.Object3D[] = [];
  private readonly full: THREE.Object3D[] = [];
  private readonly fading: { object: THREE.Object3D; at: THREE.Vector3; far: number }[] = [];
  /** Parts the camera never sees, but the water does. */
  private readonly unseen: THREE.Object3D[] = [];
  private readonly solid: THREE.Mesh[] = [];
  private readonly grounds = new Map<Spot, Ground>();
  private readonly shadow: THREE.Mesh;
  private props = 1;
  private detailed = true;

  constructor(pack: Pack) {
    const meta = (pack.extras.meta ?? {}) as Meta;
    this.root = pack.gltf.scene;
    this.exposure = num(meta.exposure, 1);
    this.shared.exposure.value = this.exposure;
    this.sun = {
      dir: vec3(meta.sun?.dir, [0.4, 0.7, 0.6]).normalize(),
      color: new THREE.Color().setRGB(...vec3(meta.sun?.color, [1, 1, 1]).toArray()),
    };
    this.team = setting(meta.lineup, meta.spots, meta.ambient?.spots, meta.sunlit?.spots);
    this.eye = setting(meta.eye, meta.eyeSpots, meta.ambient?.eyeSpots, meta.sunlit?.eyeSpots);

    const world = fogUniforms(meta.fog);
    const sky = fogUniforms(meta.skyfog);
    const materials = new Map<string, THREE.ShaderMaterial>();
    const cubes = Array.isArray(pack.extras.cubes)
      ? (pack.extras.cubes as { size: number; faces: number[][] }[]).map((c) =>
          this.keep(pack.cube(c.size, c.faces)),
        )
      : [];
    for (const group of this.root.children) {
      const far = group.name !== "world";
      const order = group.name === "sky2d" ? -30 : far ? -20 : 0;
      group.traverse((o) => {
        o.matrixAutoUpdate = false;
        o.updateMatrix();
        this.sort(o);
        if (!(o instanceof THREE.Mesh)) return;
        const index = o.userData.material as number;
        const look = pack.materials[index] ?? { name: "", doubleSided: false, extras: {} };
        const { kind, tag } = look.extras;
        const key = `${index} ${far}`;
        let material = materials.get(key);
        if (!material) {
          material = this.keep(this.surface(pack, look, far ? sky : world, cubes));
          materials.set(key, material);
        }
        o.material = material;
        this.held.add(o.geometry);
        o.renderOrder = order + (kind === "over" ? 1 : 0);
        if (group.name === "sky2d") o.frustumCulled = false;
        if (tag === "water") {
          o.renderOrder = order + 2;
          this.water.push({ mesh: o, level: num(look.extras.level, 0) });
        } else if (tag === "grass") this.grass.push(o);
        else if (tag === "glow") this.glows.push(o);
        if (kind === "lm" && !far && tag !== "water") this.solid.push(o);
      });
    }
    this.root.add(depthWipe());
    this.root.updateMatrixWorld(true);
    this.shadow = this.shadowGround();
    this.root.add(this.shadow);
  }

  private keep<T extends { dispose(): void }>(item: T): T {
    this.held.add(item);
    return item;
  }

  /** Files a prop under what the graphics levels change about it. */
  private sort(o: THREE.Object3D) {
    if (o.userData.lod === "high") this.full.push(o);
    if (o.userData.lod === "low") this.simple.push(o);
    if (o.userData.unseen === true) {
      this.unseen.push(o);
      o.visible = false;
      return;
    }
    const fade = pair(o.userData.fade);
    if (!fade || !(fade[1] > 0)) return;
    const box = new THREE.Box3();
    for (const child of o.children) {
      if (child instanceof THREE.Mesh && child.geometry.boundingSphere) {
        box.expandByPoint(child.geometry.boundingSphere.center);
      }
    }
    if (!box.isEmpty()) {
      this.fading.push({ object: o, at: box.getCenter(new THREE.Vector3()), far: fade[1] });
    }
  }

  private surface(
    pack: Pack,
    { name, doubleSided, extras: x }: PackMaterial,
    fog: ReturnType<typeof fogUniforms>,
    cubes: THREE.CubeTexture[],
  ): THREE.ShaderMaterial {
    const texture = (index: unknown, srgb: boolean) => {
      if (typeof index !== "number") return { value: null };
      const value = this.keep(pack.texture(index, { srgb }));
      value.anisotropy = 8;
      return { value };
    };
    if (x.tag === "water") {
      const water = (x.water ?? {}) as Record<string, unknown>;
      const depth = num(water.depth, 1);
      const cloudy = depth / Math.max(0.1, num(water.end, 2) - num(water.start, 0));
      return new THREE.ShaderMaterial({
        name,
        vertexShader: WATER_VERTEX,
        fragmentShader: WATER_FRAGMENT,
        uniforms: {
          normalMap: texture(x.normalMap, false),
          deep: { value: vec3(water.color ?? x.color, [0.02, 0.05, 0.06]) },
          tint: { value: vec3(water.tint, [1, 1, 1]) },
          cloudy: { value: THREE.MathUtils.clamp(cloudy, 0.35, 0.96) },
          ripple: { value: new THREE.Vector2(...(pair(water.scale) ?? [1, 1])) },
          ...this.mirror,
          uTime: this.shared.uTime,
          uWater: this.shared.uWater,
          ...fog,
        },
        side: THREE.DoubleSide,
        transparent: true,
        depthWrite: false,
      });
    }
    const env = (x.env ?? null) as Record<string, unknown> | null;
    const cube = env ? cubes[num(env.cube, -1)] : undefined;
    const lit = x.kind === "lm" || x.kind === "over";
    const bumped = lit && x.bumplight === true && pack.extras.bumpLightmap !== undefined;
    const seeThrough = x.translucent === true || x.additive === true || x.modulate === true;
    const defines: Record<string, string | number> = {};
    if (x.kind === "vl" || x.kind === "card") defines.VERTEX_LIGHT = 1;
    if (x.kind === "card") {
      if (x.turn) defines.CARD = 1;
      if (x.turn === "up") defines.CARD_UPRIGHT = 1;
    }
    if (lit) defines.LIGHT_MAP = 1;
    if (bumped) defines.BUMP_LIGHT = 1;
    if (x.ssbump === true) defines.SELF_SHADOWED = 1;
    if (x.kind === "sky2d") defines.SKY_DOME = 1;
    if (x.map !== undefined) defines.HAS_MAP = 1;
    if (x.map2 !== undefined) defines.BLEND = 1;
    if (x.map2 !== undefined && x.blendMap !== undefined) defines.BLEND_MOD = 1;
    if (x.detailMap !== undefined && pair(x.detail)) defines.DETAIL = 1;
    if (x.alphatest !== undefined) defines.CUTOUT = num(x.alphatest, 0.5).toFixed(3);
    if (x.selfillum === true) defines.SELF_ILLUM = 1;
    if (x.additive === true) defines.ADDITIVE = 1;
    if (x.nofog === true) defines.NO_FOG = 1;
    if (x.modulate === true) defines.MODULATE = 1;
    if (seeThrough) defines.SEE_THROUGH = 1;
    if (env && cube) {
      const masks: Record<string, number> = { map: 1, normal: 2, base: 3 };
      defines.ENV = masks[String(env.mask)] ?? 0;
    }
    const material = new THREE.ShaderMaterial({
      name,
      defines,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: {
        map: texture(x.map, true),
        map2: texture(x.map2, true),
        blendMap: texture(x.blendMap, false),
        detailMap: texture(x.detailMap, false),
        normalMap: texture(x.normalMap, false),
        envMap: texture(env?.envMap, false),
        lightMap: texture(bumped ? pack.extras.bumpLightmap : pack.extras.lightmap, false),
        cube: { value: cube ?? null },
        envTint: { value: vec3(env?.tint, [1, 1, 1]) },
        envLook: {
          value: vec3(
            [num(env?.contrast, 0), num(env?.saturation, 1), num(env?.fresnel, 0)],
            [0, 1, 0],
          ),
        },
        tint: { value: vec3(x.color, [1, 1, 1]) },
        alpha: { value: num(x.alpha, 1) },
        detail: { value: new THREE.Vector2(...(pair(x.detail) ?? [1, 0])) },
        uFade: { value: new THREE.Vector2(...(pair(x.fade) ?? [0, 0])) },
        ...this.shared,
        ...fog,
      },
      side:
        doubleSided || x.kind === "sky2d" || x.kind === "card" ? THREE.DoubleSide : THREE.FrontSide,
      transparent: seeThrough,
      depthWrite: !seeThrough,
    });
    if (x.additive === true) {
      // Screen colours cannot simply be summed as light can: this comes close and never burns out.
      material.blending = THREE.CustomBlending;
      material.blendSrc = THREE.OneFactor;
      material.blendDst = THREE.OneMinusSrcColorFactor;
      material.blendSrcAlpha = THREE.ZeroFactor;
      material.blendDstAlpha = THREE.OneFactor;
    }
    if (x.modulate === true) {
      material.blending = THREE.CustomBlending;
      material.blendSrc = THREE.DstColorFactor;
      material.blendDst = THREE.SrcColorFactor;
    }
    if (x.kind === "over") {
      material.polygonOffset = true;
      material.polygonOffsetFactor = -1;
      material.polygonOffsetUnits = -2;
    }
    if (x.kind === "sky2d") material.depthTest = material.depthWrite = false;
    if (defines.CUTOUT !== undefined && !seeThrough) this.cutouts.push(material);
    return material;
  }

  /**
   * Triangles of the ground near anyone. They are drawn once more to carry
   * people's shadows, and measured for their feet.
   */
  private shadowGround(): THREE.Mesh {
    const spots = [...(this.team?.spots ?? []), ...(this.eye?.spots ?? [])];
    const found: number[] = [];
    const corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;
    const [a, b, c] = corners;
    const normal = new THREE.Vector3();
    const edge = new THREE.Vector3();
    const box = new THREE.Box3();
    const around = new THREE.Sphere();
    const at = spots.map((spot) => new THREE.Vector3(...spot.pos));
    for (const mesh of this.solid) {
      const { geometry, matrixWorld } = mesh;
      if (geometry.boundingSphere) around.copy(geometry.boundingSphere).applyMatrix4(matrixWorld);
      if (!at.some((p) => around.distanceToPoint(p) < SHADOW_REACH)) continue;
      const position = geometry.getAttribute("position");
      const order = geometry.index;
      const count = order ? order.count : position.count;
      for (let i = 0; i + 2 < count; i += 3) {
        for (const [k, corner] of corners.entries()) {
          corner.fromBufferAttribute(position, order ? order.getX(i + k) : i + k);
          corner.applyMatrix4(matrixWorld);
        }
        normal.subVectors(b, a).cross(edge.subVectors(c, a)).normalize();
        if (Math.abs(normal.y) < 0.35) continue;
        box.setFromPoints([a, b, c]).expandByScalar(SHADOW_REACH);
        const low = Math.min(a.y, b.y, c.y);
        if (at.some((p) => box.containsPoint(p) && low < p.y + 0.6)) {
          found.push(...a.toArray(), ...b.toArray(), ...c.toArray());
        }
      }
    }
    for (const spot of spots) this.grounds.set(spot, new Ground(spot.pos, found));
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(found, 3));
    geometry.computeVertexNormals();
    const material = new THREE.ShadowMaterial({
      opacity: 0.55,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    material.color.setRGB(0.07, 0.05, 0.04);
    const mesh = new THREE.Mesh(this.keep(geometry), this.keep(material));
    mesh.receiveShadow = true;
    mesh.renderOrder = 1;
    return mesh;
  }

  groundAt(spot: Spot): Ground | null {
    return this.grounds.get(spot) ?? null;
  }

  get moving(): boolean {
    return this.water.length > 0 || this.grass.length > 0;
  }

  step(dt: number) {
    this.shared.uTime.value += dt;
  }

  setQuality(q: Quality) {
    const { uCoarse, uGrass, uBumps, uReflections, uWater } = this.shared;
    uCoarse.value = q.coarse;
    uGrass.value = q.grass;
    uBumps.value = q.bumps ? 1 : 0;
    uReflections.value = q.reflections ? 1 : 0;
    uWater.value = q.water === "plain" ? 0 : 1;
    this.shadow.visible = q.shadows > 0;
    this.props = q.props;
    for (const o of this.grass) o.visible = q.grass > 0;
    for (const o of this.glows) o.visible = q.glows;
    for (const o of this.full) o.visible = q.detailed;
    for (const o of this.simple) o.visible = !q.detailed;
    this.detailed = q.detailed;
    this.mirrored(false);
    const smooth = q.samples > 0;
    for (const material of this.cutouts) {
      if (material.alphaToCoverage === smooth) continue;
      material.alphaToCoverage = smooth;
      if (smooth) material.defines.SMOOTH_EDGE = 1;
      else delete material.defines.SMOOTH_EDGE;
      material.needsUpdate = true;
    }
  }

  *pictures(): Iterable<THREE.Texture> {
    for (const item of this.held) if (item instanceof THREE.Texture) yield item;
  }

  /** Shows what only the water mirrors, for as long as the mirrored picture is drawn. */
  mirrored(on: boolean) {
    for (const o of this.unseen) o.visible = on && this.wanted(o);
  }
  private wanted({ userData: { lod } }: THREE.Object3D): boolean {
    return lod === undefined || (lod === "high") === this.detailed;
  }

  /** Drops small props that are too far from the viewer, as the game does. */
  look(from: THREE.Vector3) {
    for (const { object, at, far } of this.fading) {
      object.visible = this.wanted(object) && at.distanceTo(from) < far * this.props;
    }
  }

  dispose() {
    this.root.removeFromParent();
    for (const item of this.held) item.dispose();
    this.held.clear();
  }
}

const SHADOW_REACH = 5;

function setting(
  camera?: PlaceCamera,
  spots?: Spot[],
  ambient?: AmbientCube[],
  sunlit?: boolean[],
): Setting | null {
  return camera && spots ? { camera, spots, ambient: ambient ?? [], sunlit: sunlit ?? [] } : null;
}

/** The far scenery is a separate room in the map, drawn behind everything. */
function depthWipe(): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(9), 3));
  const material = new THREE.MeshBasicMaterial({
    colorWrite: false,
    depthWrite: false,
    depthTest: false,
  });
  const wipe = new THREE.Mesh(geometry, material);
  wipe.renderOrder = -10;
  wipe.frustumCulled = false;
  wipe.onAfterRender = (renderer) => renderer.clearDepth();
  return wipe;
}
