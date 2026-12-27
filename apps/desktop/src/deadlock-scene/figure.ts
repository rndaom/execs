import * as THREE from "three";
import { Held } from "../scene/cast";
import type { Pack } from "../scene/pack";
import type { AmbientCube } from "../scene/yard";
import type { Spot } from "./framing";
import { EXPOSURE, TONE } from "./tone";

/** The strongest light at a place, shared by everyone who stands there. */
export const keyLight = {
  uKeyDir: { value: new THREE.Vector3(0.4, 0.8, 0.5).normalize() },
  uKeyColor: { value: new THREE.Color(1, 1, 1) },
  uExposure: { value: EXPOSURE },
  /** A lamp for the figures alone, from the viewer's side: places are often lit from behind. */
  uFrontDir: { value: new THREE.Vector3(0.4, 0.5, 0.8).normalize() },
  uFrontColor: { value: new THREE.Color(0, 0, 0) },
  /** Its counterpart from behind, which parts a dark figure from a dark room. */
  uBackDir: { value: new THREE.Vector3(0.4, 0.5, -0.8).normalize() },
  uBackColor: { value: new THREE.Color(0, 0, 0) },
};

const VERTEX = /* glsl */ `
#include <common>
#include <skinning_pars_vertex>
#include <shadowmap_pars_vertex>
attribute vec4 tangent;
#ifdef VERTEX_COLOR
attribute vec4 color;
varying vec4 vColor;
#endif
varying vec2 vUv;
varying vec3 vNormalW;
varying vec3 vTangentW;
varying vec3 vBitangentW;
varying vec3 vWorld;
varying float vDepth;
void main() {
  vUv = uv;
  #ifdef VERTEX_COLOR
    vColor = color;
  #endif
  vec3 objectNormal = normal;
  vec3 objectTangent = tangent.xyz;
  #include <skinbase_vertex>
  #ifdef USE_SKINNING
    mat4 pose = skinWeight.x * boneMatX + skinWeight.y * boneMatY + skinWeight.z * boneMatZ + skinWeight.w * boneMatW;
    pose = bindMatrixInverse * pose * bindMatrix;
    objectNormal = (pose * vec4(objectNormal, 0.0)).xyz;
    objectTangent = (pose * vec4(objectTangent, 0.0)).xyz;
  #endif
  vec3 transformed = position;
  #include <skinning_vertex>
  vNormalW = normalize(mat3(modelMatrix) * objectNormal);
  vTangentW = mat3(modelMatrix) * objectTangent;
  vBitangentW = cross(vNormalW, vTangentW) * tangent.w;
  vec3 transformedNormal = normalize(normalMatrix * objectNormal);
  #include <project_vertex>
  #include <worldpos_vertex>
  #include <shadowmap_vertex>
  vWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
  vDepth = -mvPosition.z;
}`;

/** Shared by the picture and the lines: what is cut away, and which way a surface faces. */
const SURFACE = /* glsl */ `
uniform sampler2D tMap;
uniform sampler2D tNormal;
uniform vec2 uCut;
uniform float uTime;
uniform vec4 uScroll;
varying vec2 vUv;
varying vec3 vNormalW;
varying vec3 vTangentW;
varying vec3 vBitangentW;
varying vec3 vWorld;
varying float vDepth;
vec4 baseColor() {
  // While one figure replaces another, each is drawn on its own side of a rising line.
  if ((vWorld.y - uCut.x) * uCut.y > 0.0) discard;
  vec4 base = texture2D(tMap, vUv + fract(uScroll.xy * uTime));
  #ifdef CUTOUT
    if (base.a < CUTOUT) discard;
  #endif
  return base;
}
vec3 facing(out float roughness) {
  vec3 N = normalize(vNormalW) * (gl_FrontFacing ? 1.0 : -1.0);
  roughness = 1.0;
  #ifdef BUMP
    vec4 bump = texture2D(tNormal, vUv);
    roughness = bump.b;
    // Two numbers hold the direction: a half sphere folded onto a square.
    vec2 fold = vec2(bump.r + bump.g - 1.003922, bump.r - bump.g);
    vec3 t = normalize(vec3(fold, 1.0 - abs(fold.x) - abs(fold.y)));
    float along = dot(vTangentW, vTangentW);
    if (along > 1e-6) {
      N = normalize(t.x * vTangentW * inversesqrt(along) + t.y * normalize(vBitangentW) + t.z * N);
    }
  #endif
  return N;
}`;

const AMBIENT = /* glsl */ `
uniform vec3 uAmbient[6];
vec3 ambientFrom(vec3 n) {
  vec3 s = n * n;
  ivec3 negative = ivec3(n.x < 0.0, n.y < 0.0, n.z < 0.0);
  return s.x * uAmbient[negative.x] + s.y * uAmbient[negative.y + 2] + s.z * uAmbient[negative.z + 4];
}`;

// How the game lights its heroes: the light around them is evened out to the same
// brightness everywhere, taken from the sky, the viewer's side or the ground in
// short steps, and the strongest light falls on top of it. Ported from
// ValveResourceFormat (https://github.com/ValveResourceFormat/ValveResourceFormat),
// Copyright (c) 2015 ValveResourceFormat Contributors, MIT license.
const NPR = /* glsl */ `
float stepped(float x) {
  float whole = floor(x);
  float part = x - whole;
  float toWhole = part > 0.5 ? 1.0 - part : part;
  float bent = pow(0.5, 1.0 - 10.0) * pow(toWhole, 10.0);
  return whole + (part > 0.5 ? 1.0 - bent : bent);
}
float direct(float facing) {
  float wrapped = clamp(0.5 + (0.3 + facing - 0.5) * 2.0, 0.0, 1.0);
  return mix(0.625 * stepped(wrapped), facing, 0.25);
}
vec3 toXyY(vec3 c) {
  float x = dot(vec3(0.4124, 0.3576, 0.1805), c);
  float y = dot(vec3(0.2126, 0.7152, 0.0722), c);
  float all = x + y + dot(vec3(0.0193, 0.1192, 0.9505), c);
  return all <= 0.0 ? vec3(0.0) : vec3(x / all, y / all, y);
}
vec3 fromXyY(vec3 c) {
  if (c.y <= 0.0) return vec3(0.0);
  float scale = c.z / c.y;
  vec3 at = vec3(scale * c.x, c.z, scale * (1.0 - c.x - c.y));
  return max(vec3(
    dot(vec3(3.2406, -1.5372, -0.4986), at),
    dot(vec3(-0.9689, 1.8758, 0.0415), at),
    dot(vec3(0.0557, -0.2040, 1.0570), at)
  ), 0.0);
}
/** As bright as asked, in the light's own colour, or that of the surroundings where it is dim. */
vec3 evened(vec3 light, vec3 mean, float bright) {
  if (mean.z <= 0.0) return vec3(bright);
  vec3 own = toXyY(light);
  return fromXyY(vec3(mix(mean.xy, own.xy, clamp(own.z / mean.z, 0.0, 1.0)), bright));
}
vec3 averageLight() {
  return (uAmbient[0] + uAmbient[1] + uAmbient[2] + uAmbient[3] + uAmbient[4] + uAmbient[5]) / 6.0;
}`;

const FRAGMENT = /* glsl */ `
#include <common>
#include <packing>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
#include <shadowmask_pars_fragment>
${SURFACE}
${AMBIENT}
${NPR}
#ifdef VERTEX_COLOR
varying vec4 vColor;
uniform float uVertexColor;
#endif
uniform sampler2D tOcclusion;
uniform sampler2D tMetal;
uniform sampler2D tThrough;
uniform sampler2D tGlow;
uniform sampler2D tMasks;
uniform sampler2D tClear;
uniform vec3 uTint;
uniform vec3 uAdjust;
uniform vec3 uKeyDir;
uniform vec3 uKeyColor;
uniform vec3 uFrontDir;
uniform vec3 uFrontColor;
uniform vec3 uBackDir;
uniform vec3 uBackColor;
uniform float uThrough;
uniform vec3 uGlow;
uniform vec3 uCutColor;
uniform float uGlowScale;
uniform float uGlowAlbedo;
uniform float uRough;
uniform float uFade;
uniform float uExposure;
uniform float uOpacity;
uniform float uKey;
${TONE}
#ifdef SHINY
float glint(vec3 N, vec3 V, vec3 L, float nv, float a) {
  float nl = clamp(dot(N, L), 0.0, 1.0);
  float nh = max(dot(N, normalize(V + L)), 0.0);
  float d = nh * nh * (a * a - 1.0) + 1.0;
  return nl * min(a * a / (d * d) * 0.25 / mix(nv * max(nl, 0.02), 1.0, a), 6.0);
}
#endif
void main() {
  vec4 base = baseColor();
  float rough;
  vec3 N = facing(rough);
  rough *= uRough;
  vec3 albedo = base.rgb;
  float grey = dot(albedo, vec3(0.2126, 0.7152, 0.0722));
  albedo = max(mix(vec3(grey), albedo, uAdjust.y), 0.0);
  albedo = max((albedo - 0.18) * uAdjust.x + 0.18, 0.0) * uAdjust.z;
  albedo *= mix(vec3(1.0), uTint, texture2D(tMasks, vUv).r);
  #ifdef VERTEX_COLOR
    albedo *= mix(vec3(1.0), vColor.rgb, uVertexColor);
  #endif
  float glows = texture2D(tGlow, vUv + fract(uScroll.zw * uTime)).r;
  vec3 glow = uGlow * mix(vec3(1.0), albedo, uGlowAlbedo);
  albedo = mix(albedo, glow, glows * min(uGlowScale, 1.0));
  float occlusion = texture2D(tOcclusion, vUv).r;
  #ifdef METAL_MAP
    float metal = texture2D(tMetal, vUv).r;
  #elif defined(METAL_IN_ALPHA)
    float metal = base.a;
  #else
    float metal = 0.0;
  #endif

  vec3 V = normalize(cameraPosition - vWorld);
  #if defined(TINTS) || defined(CLEAR)
    float clear = texture2D(tClear, vUv).r * (1.0 - metal);
  #endif
  #ifdef TINTS
    // It is laid over a picture in screen colours, so it is one too.
    vec3 through = pow(albedo, vec3(1.0 / max(0.01, dot(N, V)))) * clear;
    gl_FragColor = vec4(pow(through, vec3(1.0 / 2.2)), 1.0);
    return;
  #endif
  float toKey = clamp(dot(N, uKeyDir), 0.0, 1.0);
  vec3 key = uKeyColor * (uKey * getShadowMask());
  vec3 light = key * direct(toKey) * uExposure;

  // Which way the light around comes from here: ground, viewer's side or sky.
  vec3 mean = toXyY(averageLight());
  vec3 from = normalize(vec3(viewMatrix[0][2], 0.0, viewMatrix[2][2]) * 0.35 + vec3(0.0, 0.65, 0.0));
  float lit = clamp((0.5 + 0.5 * dot(from, N)) * occlusion * 2.0 - 0.5, 0.0, 1.0);
  float level = stepped(lit);
  vec3 side = normalize(vec3(V.x, 1e-4, V.z));
  vec3 around = level < 0.5
    ? mix(vec3(0.0, -1.0, 0.0), side, level + 0.5)
    : mix(side, vec3(0.0, 1.0, 0.0), level - 0.5);
  around = normalize(around);
  vec3 share = around * around;
  float target = (share.x + share.z) * 0.5 + share.y * (around.y > 0.0 ? 1.0 : 0.1);
  vec3 bounce = evened(ambientFrom(around), mean, target);
  vec3 sky = evened(uAmbient[2], mean, 1.0);
  bounce += sky * texture2D(tThrough, vUv).rgb * uThrough * (1.0 - (level + 0.5) * 0.5);
  light += bounce;
  light += uFrontColor * direct(clamp(dot(N, uFrontDir), 0.0, 1.0)) * mix(0.6, 1.0, occlusion);
  light += uBackColor * direct(clamp(dot(N, uBackDir), 0.0, 1.0)) * occlusion;

  // Fully rough surfaces do not shine at all.
  float shine = clamp((0.996 - rough) * 255.0 + 1.0, 0.0, 1.0);
  // Rough metal scatters light in its own colour, much as cloth does.
  vec3 color = albedo * (1.0 - metal * shine * (1.0 - 0.7 * rough * rough)) * light;
  #ifdef CLEAR
    color *= 1.0 - clear;
  #endif
  #ifdef SHINY
    vec3 tone = mix(vec3(0.04), albedo, metal) * min(max(albedo.r, max(albedo.g, albedo.b)) * 25.0, 1.0);
    float a = max(rough * rough, 0.02);
    float nv = clamp(dot(N, V), 0.02, 1.0);
    color += key * uExposure * tone * glint(N, V, uKeyDir, nv, a) * shine;
    color += uFrontColor * tone * glint(N, V, uFrontDir, nv, max(a, 0.12)) * occlusion * shine;
    color += uBackColor * tone * glint(N, V, uBackDir, nv, max(a, 0.12)) * occlusion * shine;
    // Smooth surfaces mirror the light around them, less so where they are rough.
    vec3 R = reflect(-V, N);
    vec3 mirrored = evened(ambientFrom(R), mean, 0.45 + 0.4 * R.y);
    float grazing = pow(1.0 - nv, 5.0) * (1.0 - rough);
    color += mirrored * (tone + grazing * (1.0 - tone) * 0.5) * mix(1.0, occlusion, 0.8) * (1.0 - rough * 0.6) * shine;
  #endif
  #ifdef UNLIT
    color = albedo;
  #endif
  color += albedo * glows * uGlowScale;
  float alpha = 1.0;
  #ifdef GLASS
    alpha = base.a * uOpacity;
    #ifdef FADE
      float turned = abs(dot(N, V));
      alpha *= pow(max(uFade < 0.0 ? 1.0 - turned : turned, 0.001), abs(uFade));
    #endif
    #ifdef VERTEX_COLOR
      alpha *= mix(1.0, vColor.a, uVertexColor);
    #endif
  #endif
  vec3 shown = toScreen(color);
  if (uCut.y != 0.0) shown = mix(shown, uCutColor, smoothstep(0.03, 0.0, abs(vWorld.y - uCut.x)));
  #ifdef ADDITIVE
    shown *= alpha;
    alpha = max(shown.r, max(shown.g, shown.b));
  #endif
  gl_FragColor = vec4(shown, alpha);
}`;

/** Which way a surface faces, how far it is, and the colour of its line, for `Ink`. */
const LINES = /* glsl */ `
layout(location = 1) out vec4 lineOut;
#include <common>
${SURFACE}
uniform sampler2D tLine;
uniform sampler2D tMasks;
uniform sampler2D tOcclusion;
uniform vec4 uLine;
uniform float uWho;
uniform bool uPicking;
void main() {
  baseColor();
  float rough;
  vec3 bumped = facing(rough);
  vec3 N = normalize(vNormalW) * (gl_FrontFacing ? 1.0 : -1.0);
  // Folds draw lines, the grain of cloth does not.
  vec3 seen = normalize(mat3(viewMatrix) * normalize(mix(N, bumped, 0.35)));
  // The game's rim, ported from ValveResourceFormat as above: strongest where the surface turns away, and only on what faces up a little.
  float away = clamp((0.7 - dot(bumped, normalize(cameraPosition - vWorld))) / 2.89, 0.0, 1.0);
  float rim = pow(away, 0.7) * 2.0 * smoothstep(0.1, 0.3, bumped.y);
  rim *= texture2D(tMasks, vUv).g * texture2D(tOcclusion, vUv).r;
  gl_FragColor = vec4(seen.xy, vDepth, uWho);
  // Two strengths of four bits each share the last number.
  float line = floor(clamp(uLine.a * texture2D(tLine, vUv).r, 0.0, 1.0) * 15.0 + 0.5);
  lineOut = vec4(uLine.rgb, (line * 16.0 + floor(clamp(rim, 0.0, 1.0) * 15.0 + 0.5)) / 255.0);
  if (uPicking) lineOut = vec4(uWho / 255.0);
}`;

/** While true, the second picture of the lines says only which figure is where. */
export const picking = { value: false };

const WHITE = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
WHITE.needsUpdate = true;

type Shared = {
  uAmbient: { value: THREE.Vector3[] };
  uCut: { value: THREE.Vector2 };
  /** How much of the key light reaches this figure. */
  uKey: { value: number };
  uWho: { value: number };
  /** Flames and lights move with it. */
  uTime: { value: number };
};

const number = (value: unknown, or: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : or;
/** A list of numbers, or one number for all of them, with `or` where something is missing. */
function numbers(value: unknown, or: number[]): number[] {
  return or.map((v, i) => number(Array.isArray(value) ? value[i] : value, v));
}
function vector(value: unknown, or: THREE.Vector3Tuple): THREE.Vector3 {
  return new THREE.Vector3().fromArray(numbers(value, or));
}

/** The game writes these colours the way they look on a screen. */
function tone(value: unknown): THREE.Vector3 {
  const [r = 1, g = 1, b = 1] = numbers(value, [1, 1, 1]);
  return new THREE.Vector3().setFromColor(new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace));
}

type Look = {
  drawn: THREE.ShaderMaterial;
  lines: THREE.ShaderMaterial | null;
  /** Drawn before it, from the same shape. */
  layers: THREE.ShaderMaterial[];
};

/** Turns a pack's materials into these shaders, each made once. */
function paint(pack: Pack, held: Held, shared: Shared) {
  const made = new Map<string, Look>();
  /** A picture that is one flat value arrives as that value, under the same name with `Value`. */
  const picture = (x: Record<string, unknown>, name: string, srgb = false) => {
    const index = x[name];
    if (typeof index === "number") {
      const found = held.add(pack.texture(index, { srgb }));
      found.anisotropy = 4;
      return found;
    }
    const flat = x[`${name}Value`];
    if (flat === undefined) return null;
    const or = Array.isArray(flat) ? [1, 1, 1, 1] : Array(4).fill(number(flat, 1));
    const bytes = Uint8Array.from(numbers(flat, or), (v) =>
      Math.round(THREE.MathUtils.clamp(v, 0, 1) * 255),
    );
    const made = held.add(new THREE.DataTexture(bytes, 1, 1));
    if (srgb) made.colorSpace = THREE.SRGBColorSpace;
    made.needsUpdate = true;
    return made;
  };
  return (index: number, colored: boolean): Look => {
    const key = `${index} ${colored}`;
    const known = made.get(key);
    if (known) return known;
    const material = pack.materials[index];
    const x = material?.extras ?? {};
    const name = material?.name ?? "";
    const normal = picture(x, "normal");
    const metal = picture(x, "metal");
    const through = picture(x, "through", true);
    const glow = picture(x, "glow");
    const seeThrough = x.translucent === true || x.additive === true;
    const rough = normal ? 1 : number(x.roughness, 1);
    const cutout = x.alphatest !== undefined && !seeThrough;
    const defines: Record<string, string | number> = {};
    if (normal) defines.BUMP = 1;
    if (seeThrough) defines.GLASS = 1;
    if (x.additive === true) defines.ADDITIVE = 1;
    if (cutout) defines.CUTOUT = number(x.alphatest, 0.5).toFixed(3);
    if (x.unlit === true) defines.UNLIT = 1;
    if (seeThrough && x.fade !== undefined) defines.FADE = 1;
    if (colored && number(x.vertexColor, 1) > 0) defines.VERTEX_COLOR = 1;
    if (normal || rough < 1) defines.SHINY = 1;
    const map = picture(x, "map", true);
    // Where the picture's alpha is not needed for see-through parts, it says what is metal.
    if (metal) defines.METAL_MAP = 1;
    else if (map && !cutout && !seeThrough) defines.METAL_IN_ALPHA = 1;
    const masks = picture(x, "rim");
    const occlusion = { value: picture(x, "ao") ?? WHITE };
    const surface = {
      tMap: { value: map ?? WHITE },
      tNormal: { value: normal ?? WHITE },
      tMasks: { value: masks ?? WHITE },
      tOcclusion: occlusion,
      uCut: shared.uCut,
      uTime: shared.uTime,
      uScroll: {
        value: new THREE.Vector4(...numbers(x.scroll, [0, 0]), ...numbers(x.glowScroll, [0, 0])),
      },
    };
    const side = material?.doubleSided ? THREE.DoubleSide : THREE.FrontSide;
    const clear = seeThrough ? null : picture(x, "glass");
    const uniforms = {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.lights),
      ...surface,
      ...keyLight,
      uAmbient: shared.uAmbient,
      tMetal: { value: metal ?? WHITE },
      tThrough: { value: through ?? WHITE },
      tGlow: { value: glow ?? WHITE },
      uTint: { value: tone(x.tint) },
      uAdjust: { value: vector(x.adjust, [1, 1, 1]) },
      uVertexColor: { value: number(x.vertexColor, 1) },
      uThrough: { value: through ? 1 : 0 },
      uGlow: { value: tone(x.glowTint) },
      uGlowScale: { value: glow ? Math.min(number(x.glowScale, 1), 12) : 0 },
      uGlowAlbedo: { value: number(x.glowAlbedo, 0) },
      uRough: { value: rough },
      uOpacity: { value: number(x.opacity, 1) },
      uFade: { value: number(x.fade, 0) },
      uCutColor: { value: CUT_COLOR },
      uKey: shared.uKey,
      tClear: { value: clear ?? WHITE },
    };
    const make = (options: THREE.ShaderMaterialParameters) =>
      held.add(
        new THREE.ShaderMaterial({
          name,
          lights: true,
          vertexShader: VERTEX,
          fragmentShader: FRAGMENT,
          uniforms,
          side,
          defines,
          ...options,
        }),
      );
    const layers: THREE.ShaderMaterial[] = [];
    if (clear) {
      // Glass keeps its own shine and tints what is behind it, and only the nearest
      // of it is seen: first its depth, then the tint, and its own light last.
      const flat = { transparent: true, blending: THREE.CustomBlending } as const;
      layers.push(
        make({ transparent: true, colorWrite: false }),
        make({
          ...flat,
          defines: { ...defines, TINTS: 1 },
          depthWrite: false,
          blendSrc: THREE.ZeroFactor,
          blendDst: THREE.SrcColorFactor,
        }),
      );
      defines.CLEAR = 1;
    }
    const drawn = make({
      transparent: seeThrough || clear !== null,
      depthWrite: !seeThrough && !clear,
    });
    if (clear) {
      drawn.blending = THREE.CustomBlending;
      drawn.blendSrc = drawn.blendDst = THREE.OneFactor;
    }
    if (x.additive === true) {
      // Screen colours cannot simply be summed as light can: this comes close and never burns out.
      drawn.blending = THREE.CustomBlending;
      drawn.blendSrc = THREE.OneFactor;
      drawn.blendDst = THREE.OneMinusSrcColorFactor;
    }
    let lines: THREE.ShaderMaterial | null = null;
    if (!seeThrough) {
      // Mods often say nothing about lines, and get the usual ones.
      const inked = x.lineTint !== null && x.noLine !== true;
      const line = picture(x, "line");
      const [red = 0, green = 0, blue = 0] = numbers(x.lineTint, [0.045, 0.012, 0.012]);
      const strength = inked ? 1 : 0;
      // Bright lines would take over where there are many of them.
      const calm = Math.min(1, 0.45 / Math.max(red, green, blue, 0.01));
      lines = new THREE.ShaderMaterial({
        name: `${name} lines`,
        defines,
        vertexShader: VERTEX,
        fragmentShader: LINES,
        uniforms: {
          ...surface,
          tLine: { value: line ?? WHITE },
          uLine: { value: new THREE.Vector4(red * calm, green * calm, blue * calm, strength) },
          uWho: shared.uWho,
          uPicking: picking,
        },
        side,
      });
      held.add(lines);
    }
    const look = { drawn, lines, layers };
    made.set(key, look);
    return look;
  };
}

/** The line that rises when one figure replaces another. */
const CUT_COLOR = new THREE.Vector3(0.39, 0.86, 0.72);

const SOLE = new THREE.Vector3();

/** One hero, ready to stand on stage. */
export class Figure {
  readonly root = new THREE.Group();
  readonly head: THREE.Object3D | null;
  readonly height: number;
  /** How far it reaches up and forward, with all it wears and holds. */
  readonly top: number;
  readonly front: number;
  readonly arm: number;
  readonly width: number;
  private readonly held = new Held();
  private readonly shared: Shared = {
    uAmbient: { value: Array.from({ length: 6 }, () => new THREE.Vector3(0.3, 0.3, 0.3)) },
    uCut: { value: new THREE.Vector2() },
    uKey: { value: 1 },
    uWho: { value: 1 },
    uTime: { value: 0 },
  };
  private readonly looks = new Map<THREE.Mesh, Look>();
  private readonly mixer: THREE.AnimationMixer;
  private readonly clips = new Map<string, THREE.AnimationAction>();
  private playing: THREE.AnimationAction | null = null;
  private yaw = 0;
  private turned = 0;
  private spot = new THREE.Vector3();
  private ground: ((x: number, z: number, about: number) => number | null) | null = null;
  private readonly feet: { node: THREE.Object3D; sole: number }[] = [];
  /** Where the soles are in the first moment of what is playing, seen from the figure. */
  private soles: THREE.Vector3[] = [];
  /** How high the ground is that the figure stands on. */
  floor = 0;

  constructor(pack: Pack) {
    const { scene, animations } = pack.gltf;
    this.root.add(scene);
    this.mixer = new THREE.AnimationMixer(scene);
    const look = paint(pack, this.held, this.shared);
    const meshes: THREE.Mesh[] = [];
    scene.traverse((o) => {
      if (o instanceof THREE.Mesh) meshes.push(o);
    });
    for (const o of meshes) {
      const { geometry } = o;
      // Some mods come without them, and would be black.
      if (!geometry.hasAttribute("normal")) geometry.computeVertexNormals();
      const made = look(o.userData.material as number, geometry.hasAttribute("color"));
      this.looks.set(o, made);
      o.material = made.drawn;
      // Posed shapes leave the bounds they were stored with.
      o.frustumCulled = false;
      if (o instanceof THREE.SkinnedMesh) {
        o.boundingSphere = new THREE.Sphere();
        this.held.add(o.skeleton);
      }
      o.castShadow = made.lines !== null;
      o.receiveShadow = true;
      this.held.add(geometry);
      for (const [i, material] of made.layers.entries()) {
        const layer = o.clone();
        layer.material = material;
        layer.castShadow = false;
        layer.renderOrder = 1 + i;
        o.parent?.add(layer);
        this.looks.set(layer, { drawn: material, lines: null, layers: [] });
      }
      if (made.drawn.transparent) o.renderOrder = made.layers.length ? 3 : 4;
    }
    const { extras } = pack;
    const head = typeof extras.head === "string" ? scene.getObjectByName(extras.head) : null;
    this.head = head ?? null;
    for (const foot of Array.isArray(extras.feet) ? extras.feet.slice(0, 8) : []) {
      const node = typeof foot?.node === "string" ? scene.getObjectByName(foot.node) : null;
      if (node) this.feet.push({ node, sole: number(foot.sole, 0) });
    }
    const box = (extras.box ?? {}) as { min?: unknown; max?: unknown };
    const [left = 0] = numbers(box.min, [-0.5, 0, -0.5]);
    const [right = 0, top = 0] = numbers(box.max, [0.5, 1.85, 0.5]);
    this.height = THREE.MathUtils.clamp(number(extras.height, top), 0.5, 6);
    const boxes = extras.boxes as { idle?: { max?: unknown }; aim?: { min?: unknown } } | undefined;
    const [arm = 0] = numbers(boxes?.aim?.min, [-0.5, 0, 0]);
    this.arm = THREE.MathUtils.clamp(-arm, 0, 3);
    const [, over = 0, ahead = 0] = numbers(boxes?.idle?.max, [0, top, 0]);
    this.top = THREE.MathUtils.clamp(over, this.height, this.height * 2);
    this.front = THREE.MathUtils.clamp(ahead, 0, 3);
    const width = number(extras.width, 2 * Math.max(-left, right));
    this.width = THREE.MathUtils.clamp(width, 0.5, 6);
    for (const clip of animations) this.clips.set(clip.name, this.mixer.clipAction(clip));
    this.play("idle", 0);
    this.mixer.update(0);
    this.measure();
  }

  /** Changes to another clip; a figure that lacks it keeps standing. */
  play(name: string, fade: number) {
    const next = this.clips.get(name) ?? this.clips.get("idle") ?? [...this.clips.values()][0];
    if (!next || next === this.playing) return;
    next.reset().setEffectiveWeight(1).play();
    if (this.playing && fade > 0) next.crossFadeFrom(this.playing, fade, false);
    else this.playing?.stop();
    this.playing = next;
    this.measure();
    this.settle();
  }
  private measure() {
    const { time } = this;
    this.seek(0);
    const { root } = this;
    const { x, y, z } = root.position;
    const turn = root.rotation.y;
    root.position.set(0, 0, 0);
    root.rotation.y = 0;
    root.updateMatrixWorld(true);
    this.soles = this.feet.map(({ node, sole }) => {
      const at = new THREE.Vector3().setFromMatrixPosition(node.matrixWorld);
      return at.setY(at.y - sole);
    });
    root.position.set(x, y, z);
    root.rotation.y = turn;
    this.seek(time);
  }
  /** Sets the figure down until its lowest foot touches the ground under it. */
  private settle() {
    const { root, spot, soles } = this;
    let gap = Number.POSITIVE_INFINITY;
    let floor = spot.y;
    for (const sole of soles.length ? soles : [new THREE.Vector3()]) {
      const at = SOLE.copy(sole).applyAxisAngle(root.up, root.rotation.y).add(spot);
      const under = this.ground?.(at.x, at.z, spot.y) ?? spot.y;
      if (at.y - under >= gap) continue;
      gap = at.y - under;
      floor = under;
    }
    this.floor = floor;
    root.position.copy(spot).y -= gap;
  }
  /** Where the soles are in the world, before the viewer turns the figure. */
  get steps(): THREE.Vector3[] {
    const { root, yaw } = this;
    return this.soles.map((at) => at.clone().applyAxisAngle(root.up, yaw).add(root.position));
  }
  get time() {
    return this.playing?.time ?? 0;
  }
  seek(time: number) {
    if (!this.playing) return;
    this.playing.time = time % Math.max(0.01, this.playing.getClip().duration);
    this.mixer.update(0);
  }
  update(dt: number) {
    this.mixer.update(dt);
    this.shared.uTime.value = (this.shared.uTime.value + dt) % 1000;
  }

  /** `ground` tells how high it is under a point, or null where it doesn't know. */
  place({ pos, yaw }: Spot, ground: typeof this.ground = null) {
    this.spot.set(...pos);
    this.ground = ground;
    this.yaw = yaw;
    this.turn = this.turned;
  }
  /** How far the figure has turned away from where its spot faces. */
  get turn() {
    return this.turned;
  }
  set turn(value: number) {
    this.turned = value;
    this.root.rotation.y = this.yaw + value;
    this.settle();
  }

  /** `who` tells figures apart in the picture their lines are made from. */
  light(ambient: AmbientCube, key: number, who: number) {
    for (const [i, side] of this.shared.uAmbient.value.entries()) {
      const from = ambient[i];
      if (from) side.fromArray(from);
    }
    this.shared.uKey.value = key;
    this.shared.uWho.value = who;
  }
  /** Draws the figure only below (side 1) or above (side -1) a height; 0 draws all of it. */
  cut(y: number, side: number) {
    this.shared.uCut.value.set(y, side);
  }

  /** Dresses the figure for the pass its lines are made from, or back for the picture. */
  inked(on: boolean) {
    for (const [mesh, { drawn, lines }] of this.looks) {
      mesh.material = on && lines ? lines : drawn;
      mesh.visible = !on || lines !== null;
    }
  }

  /** Just over the head, in the world. */
  crown(into: THREE.Vector3): THREE.Vector3 {
    if (!this.head) {
      into.copy(this.root.position).y = this.floor + this.height;
      return into;
    }
    into.setFromMatrixPosition(this.head.matrixWorld);
    into.y += Math.max(0.16, this.height * 0.1);
    return into;
  }

  /** The layers its cameras look at; see-through parts are only on the first. */
  setLayer(all: number, solid: number) {
    for (const [mesh, { lines }] of this.looks) {
      mesh.layers.set(all);
      if (lines) mesh.layers.enable(solid);
    }
  }

  *pictures(): Iterable<THREE.Texture> {
    yield* this.held.pictures();
  }

  dispose() {
    this.mixer.stopAllAction();
    this.root.removeFromParent();
    this.held.dispose();
  }
}
