import * as THREE from "three";
import type { Pack, PackMaterial } from "../scene/pack";
import type { AmbientCube, Fog } from "../scene/yard";
import type { PlaceCamera, Spot } from "./framing";
import { EXPOSURE, TONE } from "./tone";

type Vec3 = THREE.Vector3Tuple;
type Meta = {
  camera?: PlaceCamera;
  hero?: Spot;
  /** Where the two stand when seen over the shoulder. */
  duel?: { hero?: Spot; enemy?: Spot } | null;
  /** `dir` points at the light; `color` is linear. */
  sun?: { dir: Vec3; color: Vec3 } | null;
  ambient?: { hero?: AmbientCube; duel?: AmbientCube; enemy?: AmbientCube };
  fog?: DeepFog;
  /** A second fog, over the first. */
  haze?: DeepFog;
  skyfog?: DeepFog;
  exposure?: number;
};
/** `low` and `high` are heights: fog is thickest at the lower one. */
type DeepFog =
  | (NonNullable<Fog> & { exponent?: number; low?: number; high?: number; heightExponent?: number })
  | null;

/** Who may stand in a place and throw a shadow on its ground. */
export const ground = {
  /** Where the soft dark under each figure lies: x, z, half its size, and the ground's height. */
  uUnder: { value: [new THREE.Vector4(0, 0, 0, 0), new THREE.Vector4(0, 0, 0, 0)] },
  tUnder: { value: [null, null] as (THREE.Texture | null)[] },
};

const VERTEX = /* glsl */ `
#include <common>
#include <shadowmap_pars_vertex>
attribute vec2 uv1;
attribute vec2 texcoord_2;
attribute vec4 color;
attribute vec4 _light;
varying vec2 vUv;
varying vec2 vLm;
varying vec2 vUv2;
varying vec4 vColor;
varying vec4 vLight;
varying vec3 vWorld;
varying vec3 vNormalW;
void main() {
  vUv = uv;
  vLm = uv1;
  vUv2 = texcoord_2;
  vColor = color;
  vLight = _light;
  #ifdef SKY_DOME
    vNormalW = vec3(0.0, 1.0, 0.0);
    vWorld = position + cameraPosition;
    gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
    gl_Position.z = gl_Position.w * 0.99999;
  #else
    vec3 objectNormal = normal;
    vec3 transformedNormal = normalize(normalMatrix * objectNormal);
    vNormalW = normalize(mat3(modelMatrix) * objectNormal);
    vec3 transformed = position;
    #include <project_vertex>
    #include <worldpos_vertex>
    #include <shadowmap_vertex>
    vWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
  #endif
}`;

// Baked light, layers that show through each other and the rooms behind glass
// are ported from ValveResourceFormat (https://github.com/ValveResourceFormat/ValveResourceFormat),
// Copyright (c) 2015 ValveResourceFormat Contributors, MIT license.
const FRAGMENT = /* glsl */ `
#include <common>
#include <packing>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
#include <shadowmask_pars_fragment>
uniform sampler2D map;
uniform sampler2D map2;
uniform sampler2D maskMap;
uniform sampler2D revealMap;
uniform sampler2D glowMap;
uniform sampler2D normalMap;
uniform sampler2D glassMask;
uniform sampler2D behind;
uniform sampler2D lightMap;
uniform sampler2D lightDir;
uniform sampler2D sunMap;
uniform sampler2D tUnder[2];
uniform vec4 uUnder[2];
uniform mat4 matrix1;
uniform mat4 matrix2;
uniform mat4 roomMatrix;
uniform mat3 uvMap;
uniform mat3 uvMap2;
uniform mat3 uvReveal;
uniform vec2 revealShape;
uniform vec4 glassRoom;
uniform vec2 glassSecond;
uniform vec3 glassGlow;
uniform vec3 roomGlow;
uniform vec3 tint;
uniform vec3 glow;
uniform float alpha;
uniform float uExposure;
uniform float uShade;
uniform vec3 uKeyDir;
uniform vec3 sunColor;
uniform vec3 fogTint[2];
uniform vec4 fogRange[2];
uniform vec3 fogHeight[2];
varying vec2 vUv;
varying vec2 vLm;
varying vec2 vUv2;
varying vec4 vColor;
varying vec4 vLight;
varying vec3 vWorld;
varying vec3 vNormalW;
${TONE}
float under(sampler2D soft, vec4 at) {
  if (at.z <= 0.0 || abs(vWorld.y - at.w) > 0.35) return 0.0;
  vec2 p = (vWorld.xz - at.xy) / at.z;
  if (max(abs(p.x), abs(p.y)) >= 1.0) return 0.0;
  return texture2D(soft, p * 0.5 + 0.5).r;
}
vec3 linear(vec3 c) { return pow(max(c, 0.0), vec3(2.2)); }
vec3 corrected(mat4 by, vec3 c) { return max((by * vec4(c, 1.0)).rgb, 0.0); }
/** The picture's own directions on the surface, from how it runs over the screen. */
mat3 along(vec3 n, vec2 at) {
  vec3 a = dFdx(vWorld);
  vec3 b = dFdy(vWorld);
  vec2 s = dFdx(at);
  vec2 t = dFdy(at);
  vec3 p = cross(b, n);
  vec3 q = cross(n, a);
  vec3 x = p * s.x + q * t.x;
  vec3 y = p * s.y + q * t.y;
  float k = inversesqrt(max(dot(x, x), dot(y, y)) + 1e-20);
  return mat3(x * k, y * k, n);
}
#ifdef LIGHT_MAP
/** The light a surface gets that faces n: how much from all sides, and where most comes from. */
vec3 baked(vec3 n) {
  vec3 all = texture2D(lightMap, vLm).rgb;
  #ifdef LIGHT_DIR
    vec3 from = (texture2D(lightDir, vLm).rgb * 2.0 - 1.0) * 1.7320508;
    // Stored along the game's axes, where z is up.
    vec3 d = vec3(-from.x, from.y, -from.z);
    float size = length(d);
    float c = dot(d, n);
    vec3 light = (0.886227 * all + 1.023328 * all * c) / 3.14159265;
    float close = size > 1e-4 ? c / size : 0.0;
    light += all * size * (0.08 + 0.6 * size) * 0.0788479 * (3.0 * close * close - 1.0);
    return max(light, 0.0);
  #else
    return all * 0.2820948;
  #endif
}
#endif
void main() {
  vec3 n = normalize(vNormalW) * (gl_FrontFacing ? 1.0 : -1.0);
  vec3 flatN = n;
  vec2 at = (uvMap * vec3(vUv, 1.0)).xy;
  vec4 base = vec4(1.0);
  #ifdef HAS_MAP
    base = texture2D(map, at);
  #endif
  #ifdef SKY_DOME
    gl_FragColor = vec4(toScreen(base.rgb * tint * uExposure), 1.0);
    return;
  #endif
  #ifdef CUTOUT
    #ifdef SMOOTH_EDGE
      base.a = clamp((base.a - CUTOUT) / max(fwidth(base.a), 1e-4) + 0.5, 0.0, 1.0);
      if (base.a <= 0.0) discard;
    #else
      if (base.a < CUTOUT) discard;
    #endif
  #endif
  vec3 paint = linear(vColor.rgb) * tint;
  vec3 color = corrected(matrix1, base.rgb);
  #if defined(MASK_MAP)
    color = mix(color, color * paint, texture2D(maskMap, at).r);
  #elif defined(MASKED)
    color = mix(color, color * paint, base.a);
  #else
    color *= paint;
  #endif
  vec3 shine = vec3(0.0);
  float shown = 1.0;
  #if defined(WINDOW)
    // A room is painted on two layers that lie deeper than the glass.
    vec3 V = normalize(cameraPosition - vWorld);
    float facing = max(dot(V, n), 0.05);
    vec2 nearUv = mix(vUv, vUv2, glassSecond.x);
    vec2 deepUv = mix(vUv, vUv2, glassSecond.y);
    mat3 on = along(n, nearUv);
    mat3 below = along(n, deepUv);
    vec2 slant = clamp(vec2(dot(V, on[0]), dot(V, on[1])), -glassRoom.z, glassRoom.z);
    vec2 deeper = clamp(vec2(dot(V, below[0]), dot(V, below[1])), -glassRoom.w, glassRoom.w);
    nearUv -= slant * glassRoom.x / facing;
    deepUv -= deeper * glassRoom.y / facing;
    vec4 near = texture2D(map2, nearUv);
    vec4 deep = texture2D(behind, deepUv);
    near.rgb = corrected(matrix2, near.rgb);
    deep.rgb = corrected(roomMatrix, deep.rgb);
    float solid = texture2D(glassMask, vUv).r;
    float first = 0.0;
    #ifdef REVEAL
      first = texture2D(revealMap, nearUv).r;
    #endif
    color = mix(mix(deep.rgb, near.rgb, first), color, solid);
    shine = mix(deep.rgb * roomGlow * deep.a, near.rgb * glassGlow * near.a, first) * (1.0 - solid);
  #elif defined(BLEND)
    vec4 over = texture2D(map2, (uvMap2 * vec3(vUv, 1.0)).xy);
    vec3 second = corrected(matrix2, over.rgb);
    #ifndef PLAIN_SECOND
      #ifdef MASKED_SECOND
        second = mix(second, second * paint, over.a);
      #else
        second *= paint;
      #endif
    #endif
    float weight = vColor.a;
    #ifdef REVEAL
      // The second layer comes through where this picture is dark first.
      #ifdef REVEAL_SECOND
        vec2 where = vUv2;
      #else
        vec2 where = vUv;
      #endif
      float r = texture2D(revealMap, (uvReveal * vec3(where, 1.0)).xy).r;
      #ifdef REVEAL_INVERT
        r = 1.0 - r;
      #endif
      float shift = revealShape.x * 0.5;
      float middle = 0.5 + shift;
      r = r < 0.5 ? clamp(r * 2.0, 0.0, 1.0) * middle : clamp((r - 0.5) * 2.0, 0.0, 1.0) * (0.5 - shift) + middle;
      float limit = clamp(r, 1e-4, 0.9999) * (1.0 - 2.0 * revealShape.y) + revealShape.y;
      float soft = max(revealShape.y, 0.004);
      weight = weight >= 1.0 ? 1.0 : weight <= 1e-5 ? 0.0 : smoothstep(-soft, soft, weight - limit);
    #endif
    color = mix(color, second, weight);
  #elif defined(PAINTED_GLOW)
    shine = color * vColor.a;
  #else
    shown = vColor.a;
  #endif
  #ifdef GLOW_MAP
    shine += glow * texture2D(glowMap, at).r * color;
  #endif
  #ifdef BUMP
    vec2 h = texture2D(normalMap, at).rg * 2.0 - 1.0;
    vec3 bump = vec3((h.x + h.y) * 0.5, (h.x - h.y) * 0.5, 0.0);
    bump.z = 1.0 - abs(bump.x) - abs(bump.y);
    n = normalize(along(n, vUv) * bump);
  #endif

  float shadow = 1.0;
  #ifdef GROUNDED
    shadow = getShadowMask();
  #endif
  vec3 light = vec3(1.0);
  #if defined(LIGHT_MAP)
    light = baked(n);
    #ifdef SUN_MAP
      light += sunColor * max(dot(n, uKeyDir), 0.0) * texture2D(sunMap, vLm).r * shadow;
    #endif
  #elif defined(VERTEX_LIGHT)
    light = linear(vLight.rgb * 2.0);
  #endif
  #ifdef GROUNDED
    // Other lamps are baked in, so a figure's shadow takes a share of all light away.
    float shade = (1.0 - shadow) * uShade * smoothstep(-0.05, 0.25, dot(flatN, uKeyDir));
    float soft_ = 0.75 * max(under(tUnder[0], uUnder[0]), under(tUnder[1], uUnder[1])) * smoothstep(0.15, 0.6, flatN.y);
    light *= (1.0 - shade) * (1.0 - soft_);
  #endif
  color = color * light + shine;
  #ifndef NO_FOG
    for (int i = 0; i < 2; i++) {
      vec4 range = fogRange[i];
      vec3 high = fogHeight[i];
      if (range.z <= 0.0) continue;
      float f = pow(clamp((distance(vWorld, cameraPosition) - range.x) / (range.y - range.x), 1e-4, 1.0), range.w);
      f *= high.z <= 0.0 ? 1.0 : pow(clamp((high.y - vWorld.y) / (high.y - high.x), 1e-4, 1.0), high.z);
      color = mix(color, fogTint[i], f * range.z);
    }
  #endif
  #if defined(GLOW_MAP) && !defined(CUTOUT)
    // A lamp is hottest where it faces the viewer, and turns pale there.
    float hot = max(dot(normalize(cameraPosition - vWorld), flatN), 0.0);
    float bright = max(shine.r, max(shine.g, shine.b)) * uExposure;
    float blown = clamp(log2(max(bright, 1.0)) * 0.25, 0.0, 1.0);
    color -= shine * blown * 0.85 * (1.0 - hot * hot);
  #endif
  vec3 rgb = toScreen(color * uExposure);
  #if defined(GLOW_MAP) && !defined(CUTOUT)
    rgb = mix(rgb, vec3(1.0, 0.92, 0.8), blown * 0.7 * hot * hot * hot);
  #endif
  #if defined(SEE_THROUGH)
    shown *= base.a * alpha;
  #elif defined(SMOOTH_EDGE)
    shown = base.a;
  #else
    shown = 1.0;
  #endif
  #ifdef MODULATE
    rgb = base.rgb;
  #endif
  #ifdef ADDITIVE
    rgb *= shown;
    shown = max(rgb.r, max(rgb.g, rgb.b));
  #endif
  gl_FragColor = vec4(rgb, shown);
}`;

const num = (value: unknown, or: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : or;
function vec3(value: unknown, or: Vec3): THREE.Vector3 {
  const v = Array.isArray(value) ? value : or;
  return new THREE.Vector3(num(v[0], or[0]), num(v[1], or[1]), num(v[2], or[2]));
}
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const pair = (value: unknown): [number, number] => [num(list(value)[0], 0), num(list(value)[1], 0)];
const part = (value: unknown) =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : null;
function spot(value: Spot | undefined): Spot | null {
  return value ? { pos: vec3(value.pos, [0, 0, 0]).toArray(), yaw: num(value.yaw, 0) } : null;
}
function fogUniforms(...fogs: (DeepFog | undefined)[]) {
  const all = [0, 1].map((i) => {
    const { color = [0, 0, 0], start = 0, end = 1, max = 0, exponent = 1 } = fogs[i] ?? {};
    const { low = 0, high = 0, heightExponent = 0 } = fogs[i] ?? {};
    return {
      tint: new THREE.Vector3(...color),
      range: new THREE.Vector4(start, Math.max(end, start + 0.01), max, exponent),
      height: new THREE.Vector3(low, high, high > low ? heightExponent : 0),
    };
  });
  return {
    fogTint: { value: all.map(({ tint }) => tint) },
    fogRange: { value: all.map(({ range }) => range) },
    fogHeight: { value: all.map(({ height }) => height) },
  };
}

/** Rows as the pack lists them; what is missing changes nothing. */
function rows4(value: unknown): { value: THREE.Matrix4 } {
  const m = new THREE.Matrix4();
  if (Array.isArray(value) && value.length === 12) {
    const n = value.map((v) => num(v, 0));
    m.fromArray([...n, 0, 0, 0, 1]).transpose();
  }
  return { value: m };
}
function rows3(value: unknown): { value: THREE.Matrix3 } {
  const m = new THREE.Matrix3();
  if (Array.isArray(value) && value.length === 6) {
    const n = value.map((v) => num(v, 0));
    m.fromArray([...n, 0, 0, 1]).transpose();
  }
  return { value: m };
}

const EVEN: AmbientCube = Array.from({ length: 6 }, () => [0.3, 0.3, 0.32]);

/** Where two stand when there is no place around them. */
const OPEN = {
  hero: { pos: [0, 0, 9] as Vec3, yaw: Math.PI },
  enemy: { pos: [0, 0, 0] as Vec3, yaw: 0 },
};

/** The place, or an even background where it can't be read. */
export async function orPlain(place: Place | Promise<Place>): Promise<Place> {
  try {
    return await place;
  } catch {
    return new Place({
      gltf: { scene: new THREE.Group(), animations: [] },
      extras: {},
      materials: [],
      texture: () => new THREE.Texture(),
      cube: () => new THREE.CubeTexture(),
      view: () => new Uint8Array(),
    });
  }
}

/** One spot in a map. All its light is baked, so lights for people do not change it. */
export class Place {
  readonly root: THREE.Group;
  readonly camera: PlaceCamera;
  readonly hero: Spot;
  readonly duel: { hero: Spot; enemy: Spot } | null;
  /** Nothing of it can be drawn: the figures stand before an even background. */
  readonly plain: boolean;
  readonly sun: { dir: THREE.Vector3; color: THREE.Color };
  readonly ambient: { hero: AmbientCube; duel: AmbientCube; enemy: AmbientCube };
  readonly exposure: number;
  /** The ground around whoever stands here: three corners after one another. */
  private readonly floor: number[] = [];
  private readonly held = new Set<{ dispose(): void }>();

  constructor(pack: Pack) {
    const meta = (pack.extras.meta ?? {}) as Meta;
    this.root = pack.gltf.scene;
    this.plain = !meta.camera || !meta.hero;
    if (this.plain) this.root.clear();
    this.hero = spot(meta.hero) ?? { pos: [0, 0, 0], yaw: 0 };
    const [own, enemy] = [spot(meta.duel?.hero), spot(meta.duel?.enemy)];
    this.duel = own && enemy ? { hero: own, enemy } : this.plain ? OPEN : null;
    this.camera = {
      pos: vec3(meta.camera?.pos, [0, 1.4, 5]).toArray(),
      target: vec3(meta.camera?.target, [0, 1, 0]).toArray(),
      fov: THREE.MathUtils.clamp(num(meta.camera?.fov, 32), 10, 100),
    };
    this.exposure = EXPOSURE * num(meta.exposure, 1);
    this.sun = {
      dir: vec3(meta.sun?.dir, [0.4, 0.7, 0.6]).normalize(),
      color: new THREE.Color().setRGB(...vec3(meta.sun?.color, [0, 0, 0]).toArray()),
    };
    const hero = cube(meta.ambient?.hero) ?? EVEN;
    const duel = cube(meta.ambient?.duel) ?? hero;
    this.ambient = { hero, duel, enemy: cube(meta.ambient?.enemy) ?? duel };

    const world = fogUniforms(meta.fog, meta.haze);
    const sky = fogUniforms(meta.skyfog);
    const exposure = { value: this.exposure };
    const sun = {
      uKeyDir: { value: this.sun.dir },
      sunColor: { value: this.sun.color },
    };
    const materials = new Map<string, THREE.ShaderMaterial>();
    for (const group of this.root.children) {
      const far = group.name !== "world";
      const order = group.name === "sky2d" ? -30 : far ? -20 : 0;
      group.traverse((o) => {
        o.matrixAutoUpdate = false;
        o.updateMatrix();
        if (!(o instanceof THREE.Mesh)) return;
        const index = o.userData.material as number;
        const look = pack.materials[index] ?? { name: "", doubleSided: false, extras: {} };
        const id = `${index} ${far}`;
        let material = materials.get(id);
        if (!material) {
          material = this.surface(pack, look, far, { ...(far ? sky : world), ...sun, exposure });
          materials.set(id, material);
        }
        o.material = material;
        const solid = !far && material.depthWrite && look.extras.kind !== "over";
        if (solid)
          for (const { pos } of [this.hero, ...Object.values(this.duel ?? {})])
            this.walk(o.geometry, pos);
        o.receiveShadow = !far;
        o.renderOrder = order + (look.extras.kind === "over" ? 1 : 0);
        if (group.name === "sky2d") o.frustumCulled = false;
        this.held.add(o.geometry);
      });
    }
    this.root.updateMatrixWorld(true);
  }

  /** Remembers the ground near a spot; the shapes themselves leave for the graphics card. */
  private walk(shape: THREE.BufferGeometry, [x, y, z]: Vec3) {
    const { index } = shape;
    const { array, count } = shape.getAttribute("position") as THREE.BufferAttribute;
    const box = shape.boundingBox;
    if (box && (x < box.min.x - 2 || x > box.max.x + 2 || z < box.min.z - 2 || z > box.max.z + 2))
      return;
    const corners = index ? index.count : count;
    // Most of a map is out of reach. Keep its triangles in the original buffers.
    const side = (a: number, b: number, c: number, to: number, room: number) => {
      const low = Math.min(array[a] ?? 0, array[b] ?? 0, array[c] ?? 0);
      const high = Math.max(array[a] ?? 0, array[b] ?? 0, array[c] ?? 0);
      return low - to <= room && high - to >= -room;
    };
    const keep = (at: number) => {
      this.floor.push(array[at] ?? 0, array[at + 1] ?? 0, array[at + 2] ?? 0);
    };
    for (let i = 0; i + 2 < corners; i += 3) {
      const a = (index ? index.getX(i) : i) * 3;
      const b = (index ? index.getX(i + 1) : i + 1) * 3;
      const c = (index ? index.getX(i + 2) : i + 2) * 3;
      if (!side(a, b, c, x, 1.6) || !side(a + 2, b + 2, c + 2, z, 1.6)) continue;
      if (!side(a + 1, b + 1, c + 1, y, 0.9)) continue;
      keep(a);
      keep(b);
      keep(c);
    }
  }

  /** How high the ground is under a point, or null where none was found near `about`. */
  heightAt(x: number, z: number, about: number): number | null {
    const { floor } = this;
    let best: number | null = null;
    for (let i = 0; i < floor.length; i += 9) {
      const [ax = 0, ay = 0, az = 0, bx = 0, by = 0, bz = 0, cx = 0, cy = 0, cz = 0] = floor.slice(
        i,
        i + 9,
      );
      const area = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(area) < 1e-9) continue;
      const a = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / area;
      const b = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / area;
      if (a < 0 || b < 0 || a + b > 1) continue;
      const y = a * ay + b * by + (1 - a - b) * cy;
      // Of several floors above each other, the one that a foot there would stand on.
      if (y < about + 0.6 && y > about - 0.9 && (best === null || y > best)) best = y;
    }
    return best;
  }

  private keep<T extends { dispose(): void }>(item: T): T {
    this.held.add(item);
    return item;
  }

  private surface(
    pack: Pack,
    { name, doubleSided, extras: x }: PackMaterial,
    far: boolean,
    { exposure, ...light }: Record<string, THREE.IUniform>,
  ): THREE.ShaderMaterial {
    const texture = (index: unknown, srgb: boolean) => {
      if (typeof index !== "number") return { value: null };
      const value = this.keep(pack.texture(index, { srgb }));
      value.anisotropy = 8;
      return { value };
    };
    const seeThrough = x.translucent === true || x.additive === true || x.modulate === true;
    const defines: Record<string, string | number> = {};
    const { extras } = pack;
    const glass = part(x.window);
    const reveal = part(x.reveal);
    const lit = (x.kind === "lm" || x.kind === "over") && typeof extras.lightmap === "number";
    const flags: [string, boolean][] = [
      ["LIGHT_MAP", lit],
      ["LIGHT_DIR", lit && typeof extras.lightdir === "number"],
      ["SUN_MAP", lit && typeof extras.sunmap === "number"],
      ["VERTEX_LIGHT", x.kind === "vl"],
      ["SKY_DOME", x.kind === "sky2d"],
      ["HAS_MAP", x.map !== undefined],
      ["MASKED", x.mask === true],
      ["MASK_MAP", x.maskMap !== undefined],
      ["WINDOW", glass !== null],
      ["BLEND", x.blend === true && x.map2 !== undefined],
      ["MASKED_SECOND", x.mask2 === true],
      ["PLAIN_SECOND", x.plain2 === true],
      ["REVEAL", reveal !== null],
      ["REVEAL_SECOND", reveal?.second === true],
      ["REVEAL_INVERT", reveal?.invert === true],
      ["PAINTED_GLOW", x.paintedGlow === true],
      ["GLOW_MAP", x.glowMap !== undefined],
      ["BUMP", x.normalMap !== undefined && x.kind !== "unlit" && x.kind !== "sky2d"],
      ["ADDITIVE", x.additive === true],
      ["NO_FOG", x.nofog === true || x.kind === "sky2d"],
      ["MODULATE", x.modulate === true],
    ];
    for (const [flag, on] of flags) if (on) defines[flag] = 1;
    if (x.alphatest !== undefined) defines.CUTOUT = num(x.alphatest, 0.5).toFixed(3);
    if (seeThrough) defines.SEE_THROUGH = 1;
    if (!far && !seeThrough) defines.GROUNDED = 1;
    const smooth = defines.CUTOUT !== undefined && !seeThrough;
    if (smooth) defines.SMOOTH_EDGE = 1;
    const material = new THREE.ShaderMaterial({
      name,
      defines,
      lights: true,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: {
        ...THREE.UniformsUtils.clone(THREE.UniformsLib.lights),
        map: texture(x.map, x.kind !== "sky2d"),
        map2: texture(x.map2, true),
        maskMap: texture(x.maskMap, false),
        revealMap: texture(reveal?.map, false),
        glowMap: texture(x.glowMap, false),
        normalMap: texture(x.normalMap, false),
        glassMask: texture(glass?.mask, false),
        behind: texture(glass?.behind, true),
        lightMap: texture(lit ? extras.lightmap : undefined, false),
        lightDir: texture(lit ? extras.lightdir : undefined, false),
        sunMap: texture(lit ? extras.sunmap : undefined, false),
        matrix1: rows4(x.matrix),
        matrix2: rows4(x.matrix2),
        roomMatrix: rows4(glass?.matrix),
        uvMap: rows3(x.uv),
        uvMap2: rows3(x.uv2),
        uvReveal: rows3(reveal?.uv),
        revealShape: { value: new THREE.Vector2(num(reveal?.offset, 0), num(reveal?.soft, 0)) },
        glassRoom: { value: new THREE.Vector4(...pair(glass?.depth), ...pair(glass?.limit)) },
        glassSecond: {
          value: new THREE.Vector2(
            ...list(glass?.second)
              .slice(0, 2)
              .map((v) => (v === true ? 1 : 0)),
          ),
        },
        glassGlow: { value: vec3(list(glass?.glow)[0], [0, 0, 0]) },
        roomGlow: { value: vec3(list(glass?.glow)[1], [0, 0, 0]) },
        tint: { value: vec3(x.color, [1, 1, 1]) },
        glow: { value: vec3(x.glow, [0, 0, 0]) },
        alpha: { value: num(x.alpha, 1) },
        uExposure: exposure,
        uShade: { value: 0.3 },
        ...ground,
        ...light,
      } as Record<string, THREE.IUniform>,
      side: doubleSided || x.kind === "sky2d" ? THREE.DoubleSide : THREE.FrontSide,
      transparent: seeThrough,
      depthWrite: !seeThrough,
      alphaToCoverage: smooth,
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
    // Maps lay snow, dirt and posters exactly on the surface below them.
    if (seeThrough || x.kind === "over") {
      material.polygonOffset = true;
      material.polygonOffsetFactor = -1;
      material.polygonOffsetUnits = -2;
    }
    if (x.kind === "sky2d") material.depthTest = material.depthWrite = false;
    return this.keep(material);
  }

  *pictures(): Iterable<THREE.Texture> {
    for (const item of this.held) if (item instanceof THREE.Texture) yield item;
  }

  dispose() {
    this.root.removeFromParent();
    for (const item of this.held) item.dispose();
    this.held.clear();
  }
}

function cube(value: AmbientCube | undefined): AmbientCube | null {
  if (!Array.isArray(value) || value.length !== 6) return null;
  return value.map((side) => vec3(side, [0.3, 0.3, 0.3]).toArray());
}
