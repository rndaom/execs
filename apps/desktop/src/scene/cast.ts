import * as THREE from "three";
import type { Pack } from "./pack";
import { type AmbientCube, type Ground, SHARPNESS, THIN, TO_SCREEN } from "./yard";

/** The sun and the graphics level, shared by everyone on stage. */
export const castUniforms = {
  uSunDir: { value: new THREE.Vector3(0.5, 0.7, 0.5) },
  uSunColor: { value: new THREE.Color(1, 1, 1) },
  uExposure: { value: 1 },
  /** Highlights and rim light, 0 to 1. */
  uShine: { value: 1 },
  /** Texture levels left out, as the game's texture quality does. */
  uCoarse: { value: 0 },
};

const VERTEX = /* glsl */ `
#include <common>
#include <skinning_pars_vertex>
#include <shadowmap_pars_vertex>
attribute vec4 tangent;
attribute vec2 uv1;
#ifdef FACE
attribute vec3 _face;
attribute vec3 _blink;
uniform float uBlink;
#endif
#ifdef EYE
attribute vec3 _off;
attribute vec3 _fwd;
attribute vec3 _up;
#endif
varying vec2 vUv;
varying vec2 vUv1;
varying vec3 vNormalW;
varying vec3 vTangentW;
varying vec3 vBitangentW;
varying vec3 vWorld;
void main() {
  vUv = uv;
  vUv1 = uv1;
  vec3 objectNormal = normal;
  vec3 objectTangent = tangent.xyz;
  mat4 pose = mat4(1.0);
  #include <skinbase_vertex>
  #ifdef USE_SKINNING
    pose = skinWeight.x * boneMatX + skinWeight.y * boneMatY + skinWeight.z * boneMatZ + skinWeight.w * boneMatW;
    pose = bindMatrixInverse * pose * bindMatrix;
    objectNormal = (pose * vec4(objectNormal, 0.0)).xyz;
    objectTangent = (pose * vec4(objectTangent, 0.0)).xyz;
  #endif
  vec3 transformed = position;
  #ifdef FACE
    transformed += _face + _blink * uBlink;
  #endif
  #include <skinning_vertex>
  vNormalW = normalize(mat3(modelMatrix) * objectNormal);
  vTangentW = normalize(mat3(modelMatrix) * objectTangent);
  // A mirrored weapon keeps its bumps the right way up.
  vBitangentW = cross(vNormalW, vTangentW) * tangent.w * sign(determinant(mat3(modelMatrix)));
  vec3 transformedNormal = normalize(normalMatrix * objectNormal);
  #include <project_vertex>
  #include <worldpos_vertex>
  #include <shadowmap_vertex>
  vWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
  #ifdef EYE
    // Pupils turn toward the viewer, but only as far as an eye can.
    const float LIMIT = 0.84;
    mat3 eye = mat3(modelMatrix) * mat3(pose);
    vec3 offset = normalize(eye * _off) * length(_off);
    vec3 forward = normalize(eye * _fwd);
    vec3 up = normalize(eye * _up);
    vec3 to = normalize(cameraPosition - vWorld);
    float ahead = dot(to, forward);
    vec3 side = to - forward * ahead;
    vec3 look = ahead > LIMIT
      ? to
      : normalize(forward * LIMIT + side / max(length(side), 1e-4) * sqrt(1.0 - LIMIT * LIMIT));
    vec3 right = normalize(cross(look, up));
    up = cross(right, look);
    vNormalW = normalize(offset);
    vUv = vec2(0.5 - dot(offset, right) * 0.5, 0.5 - dot(offset, up) * 0.5);
  #endif
}`;

// The game's own character shading: ambient cube, half-Lambert through a light
// ramp, Phong highlights and a rim light.
const FRAGMENT = /* glsl */ `
#include <common>
#include <packing>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
#include <shadowmask_pars_fragment>
uniform sampler2D tMap;
uniform sampler2D tBump;
uniform sampler2D tExponent;
uniform sampler2D tRamp;
uniform sampler2D tOcclusion;
uniform sampler2D tLitMask;
uniform sampler2D tEnvMask;
uniform vec3 uAmbient[6];
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uColor;
uniform vec3 uFresnel;
uniform float uSun;
uniform float uFill;
uniform float uExposure;
uniform float uShine;
uniform float uKeep;
uniform float uLit;
uniform float uOutline;
uniform vec2 uCut;
uniform float uExponent;
uniform float uExponentScale;
uniform vec3 uShineTint;
uniform vec3 uLitTint;
uniform vec3 uEnvTint;
uniform vec3 uEnvColor;
uniform float uAlpha;
uniform float uBoost;
uniform float uRim;
uniform float uRimExponent;
uniform float uRimBoost;
varying vec2 vUv;
varying vec2 vUv1;
varying vec3 vNormalW;
varying vec3 vTangentW;
varying vec3 vBitangentW;
varying vec3 vWorld;
${TO_SCREEN}
${SHARPNESS}
${THIN}
vec3 ambientFrom(vec3 n) {
  vec3 s = n * n;
  ivec3 negative = ivec3(n.x < 0.0, n.y < 0.0, n.z < 0.0);
  return s.x * uAmbient[negative.x] + s.y * uAmbient[negative.y + 2] + s.z * uAmbient[negative.z + 4];
}
void main() {
  // While one model replaces another, each is drawn on its own side of a rising line.
  if ((vWorld.y - uCut.x) * uCut.y > 0.0) discard;
  thin(uKeep);
  vec4 base = readMap(tMap, vUv);
  #ifdef NO_ALPHA
    base.a = 1.0;
  #endif
  #ifdef EYE
    base = vec4(base.rgb * mix(vec3(0.45), vec3(1.0), texture2D(tOcclusion, vUv1).rgb), 1.0);
  #endif
  #ifdef CUTOUT
    if (base.a < 0.5) discard;
  #endif
  vec3 N = normalize(vNormalW);
  float mask = 1.0;
  #ifdef BUMP
    vec4 bump = readMap(tBump, vUv);
    vec3 t = bump.xyz * 2.0 - 1.0;
    N = normalize(t.x * normalize(vTangentW) + t.y * normalize(vBitangentW) + t.z * N);
    #ifndef PLAIN_BUMP
      mask = bump.a;
    #endif
  #endif
  #ifdef BASE_MASK
    mask = base.a;
  #endif
  vec3 V = normalize(cameraPosition - vWorld);
  vec3 L = uSunDir;
  float facing = dot(N, L);
  float wrapped = clamp(facing * 0.5 + 0.5, 0.0, 1.0);
  #ifdef RAMP
    vec3 ramp = 2.0 * texture2D(tRamp, vec2(wrapped)).rgb;
  #else
    vec3 ramp = vec3(wrapped * wrapped);
  #endif
  vec3 sun = uSunColor * getShadowMask() * uSun;
  vec3 light = ambientFrom(N) + ramp * sun;
  // Light bounced back from the viewer's side, so the shaded half keeps its shape.
  vec3 F = normalize(vec3(V.x, 0.25, V.z));
  vec3 fill = ambientFrom(F) * 0.5 + uSunColor * vec3(0.13, 0.115, 0.11);
  light += fill * uFill * pow(clamp(dot(N, F) * 0.5 + 0.5, 0.0, 1.0), 2.0);
  vec3 color = base.rgb * uColor * light;
  vec3 shine = vec3(0.0);
  #ifdef PHONG
    float edge = 1.0 - clamp(dot(N, V), 0.0, 1.0);
    float f = edge * edge;
    float fresnel = f > 0.5
      ? mix(uFresnel.y, uFresnel.z, 2.0 * f - 1.0)
      : mix(uFresnel.x, uFresnel.y, 2.0 * f);
    float exponent = uExponent;
    #ifdef EXPONENT
      vec4 power = texture2D(tExponent, vUv);
      exponent = 1.0 + uExponentScale * power.r;
    #endif
    vec3 R = reflect(-V, N);
    float toSun = max(dot(R, L), 0.0);
    float toFill = max(dot(R, F), 0.0);
    // The game has no such fill light, so it must not make metal gleam as the sun does.
    shine = (pow(toSun, exponent) * max(facing, 0.0) * sun * uBoost
      + pow(toFill, exponent) * max(dot(N, F), 0.0) * fill * min(uBoost, 1.0)) * fresnel * mask * uShineTint;
    #ifdef TINTED_SHINE
      shine *= base.rgb;
    #endif
    // The brightest highlights ease off, or smooth metal turns into white patches.
    float peak = max(shine.r, max(shine.g, shine.b));
    if (peak > 0.25) shine *= (0.25 + (peak - 0.25) / (1.0 + 4.0 * (peak - 0.25))) / peak;
    if (uRim > 0.5) {
      float rim = f * f;
      #if defined(EXPONENT) && defined(RIM_MASK)
        rim *= power.a;
      #endif
      shine = max(shine, pow(toSun, uRimExponent) * max(facing, 0.0) * sun * rim)
        + (ambientFrom(V) + uSunColor * 0.1) * uRimBoost * rim * clamp(N.y, 0.0, 1.0);
    }
  #endif
  #ifdef EYE
    vec3 glint = normalize(L + vec3(0.0, 0.5, 0.0) + V * 1.5);
    shine += smoothstep(0.985, 0.995, dot(reflect(-V, N), glint)) * 0.7;
  #endif
  #ifdef ENV
    vec3 around = ambientFrom(reflect(-V, N)) * uEnvTint;
    #ifdef PICTURE_ENV
      // A fixed picture is reflected: its own colour, as bright as the surroundings on that side.
      vec3 whole = (uAmbient[0] + uAmbient[1] + uAmbient[2] + uAmbient[3] + uAmbient[4] + uAmbient[5]) / 6.0;
      float bright = dot(ambientFrom(reflect(-V, N)), vec3(1.0)) / max(dot(whole, vec3(1.0)), 1e-3);
      around = uEnvColor * uEnvTint * bright;
    #endif
    #if ENV == 1
      around *= texture2D(tEnvMask, vUv).r;
    #elif ENV == 2
      around *= 1.0 - base.a;
    #elif ENV == 3
      around *= bump.a;
    #endif
    shine += around;
  #endif
  #ifdef SELF_LIT
    #ifdef LIT_MASK
      float lit = texture2D(tLitMask, vUv).r;
    #else
      float lit = base.a;
    #endif
    color = mix(color, base.rgb * uLitTint, lit);
  #endif
  color += shine * uShine;
  // Light from behind that lifts the chosen figure off a dark background.
  float outline = 1.0 - clamp(dot(N, V), 0.0, 1.0);
  color += uOutline * vec3(0.20, 0.21, 0.23) * outline * outline * outline * (N.y * 0.35 + 0.65);
  #ifdef UNLIT
    color = base.rgb * uColor;
  #endif
  if (uCut.y != 0.0) color += vec3(1.6, 0.58, 0.13) * smoothstep(0.035, 0.0, abs(vWorld.y - uCut.x));
  float alpha = 1.0;
  #ifdef GLASS
    alpha = base.a * uAlpha;
  #endif
  vec3 shown = toScreen(color * uExposure * uLit);
  #ifdef ADDITIVE
    shown *= alpha;
    alpha = max(shown.r, max(shown.g, shown.b));
  #endif
  gl_FragColor = vec4(shown, alpha);
}`;

const WHITE = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
WHITE.needsUpdate = true;

type Shared = {
  uAmbient: { value: THREE.Vector3[] };
  uSun: { value: number };
  uFill: { value: number };
  uKeep: { value: number };
  uLit: { value: number };
  uOutline: { value: number };
  uBlink: { value: number };
};

const number = (value: unknown, or: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : or;
function triple(value: unknown, or: THREE.Vector3Tuple): THREE.Vector3 {
  const v = Array.isArray(value) && value.length === 3 ? value : or;
  return new THREE.Vector3(number(v[0], or[0]), number(v[1], or[1]), number(v[2], or[2]));
}

/** What a figure put on the graphics card, to be let go together. What `body` holds stays its own. */
export class Held {
  private items = new Set<{ dispose(): void }>();
  constructor(private readonly body?: Held) {}
  add<T extends { dispose(): void }>(item: T): T {
    if (!this.body?.items.has(item)) this.items.add(item);
    return item;
  }
  *pictures(): Iterable<THREE.Texture> {
    for (const item of this.items) if (item instanceof THREE.Texture) yield item;
  }
  dispose() {
    for (const item of this.items) item.dispose();
    this.items.clear();
  }
}

/** Turns a pack's materials into this shader's, each made once. */
function paint(pack: Pack, held: Held, shared: Shared, cut: { value: THREE.Vector2 }) {
  const made = new Map<string, THREE.ShaderMaterial>();
  const texture = (index: unknown, srgb: boolean, clamp?: boolean) => {
    if (typeof index !== "number") return { value: WHITE as THREE.Texture };
    const found = held.add(pack.texture(index, { srgb, clamp }));
    found.anisotropy = 8;
    return { value: found };
  };
  return (index: number, face: boolean): THREE.ShaderMaterial => {
    const known = made.get(`${index} ${face}`);
    if (known) return known;
    const look = pack.materials[index];
    const e = look?.extras ?? {};
    const eye = e.shader === "eyerefract" && e.iris !== undefined;
    const additive = number(e.additive, 0) > 0;
    const glass = !eye && (number(e.translucent, 0) > 0 || number(e.alpha, 1) < 1 || additive);
    const defines: Record<string, string> = {};
    if (face) defines.FACE = "";
    if (eye) defines.EYE = "";
    if (e.bump !== undefined) defines.BUMP = "";
    if (e.warp !== undefined) defines.RAMP = "";
    if (number(e.phong, 0) > 0.5) defines.PHONG = "";
    if (e.expTex !== undefined) defines.EXPONENT = "";
    if (number(e.baseMask, 0) > 0.5) defines.BASE_MASK = "";
    if (number(e.selfIllum, 0) > 0.5) defines.SELF_LIT = "";
    if (number(e.alphaTest, 0) > 0) defines.CUTOUT = "";
    if (glass) defines.GLASS = "";
    if (e.mapAlpha === false) defines.NO_ALPHA = "";
    if (e.bumpAlpha === false) defines.PLAIN_BUMP = "";
    if (number(e.albedoTint, 0) > 0) defines.TINTED_SHINE = "";
    if (number(e.rimMask, 0) > 0) defines.RIM_MASK = "";
    if (e.illumMask !== undefined) defines.LIT_MASK = "";
    // An eye's shine is the glint alone.
    if (e.env === true && !eye) {
      const bumped = e.bump !== undefined && e.bumpAlpha !== false;
      if (e.envMask !== undefined) defines.ENV = "1";
      else if (number(e.envBaseMask, 0) > 0) defines.ENV = "2";
      else defines.ENV = bumped && number(e.envBumpMask, 0) > 0 ? "3" : "0";
    }
    if (e.shader === "unlitgeneric") defines.UNLIT = "";
    if (e.envColor !== undefined) defines.PICTURE_ENV = "";
    if (additive) defines.ADDITIVE = "";
    const material = new THREE.ShaderMaterial({
      name: look?.name,
      defines,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      lights: true,
      side: look?.doubleSided || e.noCull ? THREE.DoubleSide : THREE.FrontSide,
      transparent: glass,
      depthWrite: !glass,
      uniforms: {
        ...THREE.UniformsUtils.clone(THREE.UniformsLib.lights),
        ...castUniforms,
        ...shared,
        uCut: cut,
        tMap: texture(eye ? e.iris : e.map, true, eye || undefined),
        tBump: texture(e.bump, false),
        tExponent: texture(e.expTex, false),
        tRamp: texture(e.warp, true, true),
        tOcclusion: texture(e.ao, false),
        uColor: { value: triple(eye ? null : e.color, [1, 1, 1]) },
        uFresnel: { value: triple(e.fresnel, [0, 0.5, 1]) },
        tLitMask: texture(e.illumMask, false),
        tEnvMask: texture(e.envMask, false),
        uExponentScale: { value: number(e.expFactor, 149) },
        uShineTint: { value: triple(e.phongTint, [1, 1, 1]) },
        uLitTint: { value: triple(e.selfIllumTint, [1, 1, 1]) },
        uEnvTint: { value: triple(e.envTint, [1, 1, 1]) },
        uEnvColor: { value: triple(e.envColor, [1, 1, 1]) },
        uAlpha: { value: number(e.alpha, 1) },
        uExponent: { value: number(e.exp, 5) },
        uBoost: { value: number(e.boost, 1) },
        uRim: { value: number(e.rim, 0) },
        uRimExponent: { value: number(e.rimExp, 4) },
        uRimBoost: { value: number(e.rimBoost, 1) },
      },
    });
    const beam = additive && "UNLIT" in defines;
    if (additive) {
      // Screen colours cannot simply be summed as light can: this comes close and never burns out.
      material.blending = THREE.CustomBlending;
      material.blendSrc = THREE.OneFactor;
      material.blendDst = THREE.OneMinusSrcColorFactor;
      // In a still, glass must show on a clear background while a beam of light should not.
      material.blendSrcAlpha = beam ? THREE.ZeroFactor : THREE.OneFactor;
      material.blendDstAlpha = beam ? THREE.OneFactor : THREE.OneMinusSrcAlphaFactor;
    }
    material.userData = { glass, additive, beam };
    made.set(`${index} ${face}`, held.add(material));
    return material;
  };
}

type Part = { meshes: THREE.SkinnedMesh[]; cut: { value: THREE.Vector2 } };

/** How a figure stands in a close-up, and the room that takes, in metres. */
export type Stance = {
  /** How far it turns so that its weapon is seen from the side. */
  turn: number;
  /** From the ground to the top of the figure or its raised weapon. */
  top: number;
  /** How far the weapon then reaches to the viewer's right. */
  reach: number;
  /** How far that end of the weapon is in front of the figure. */
  near: number;
  /** The same for a weapon that points to the viewer's left. */
  left?: { reach: number; near: number };
  /** The two ends of each part of the weapon, once the figure has turned. */
  lines: [THREE.Vector3, THREE.Vector3][];
};

/** One weapon on a figure: its shapes, its own bones and how the body holds it. */
export type Arms = Part & {
  item: number | null;
  clips: Map<string, THREE.AnimationAction>;
  held: Held;
  nodes: THREE.Object3D[];
  bones: Set<THREE.Object3D>;
  /** At rest, where the figure matters most. */
  posing: Stance;
  /** Ready to use the weapon, which then matters most. */
  showing: Stance;
};
type Leg = {
  thigh: THREE.Object3D;
  shin: THREE.Object3D;
  foot: THREE.Object3D;
  sole: number;
  /** The three turns as the clip has them, before they were bent to the ground. */
  posed: [THREE.Quaternion, THREE.Quaternion, THREE.Quaternion];
};

const ONCE = new Set(["pick", "draw", "fire"]);
/** Turned this far, every class shows its weapon from the side and still its face. */
const SHOW_TURN = 1.1;
const OTHER_TURN = -0.7;
const EYELID = 0.12;
const BLINK = 0.09;

/** A character, a pair of first-person hands, or a building, ready to stand on stage. */
export class Actor {
  readonly root = new THREE.Group();
  readonly head: THREE.Object3D | null;
  readonly body: Part;
  /** From the ground to the top of the body, without its weapon; 0 when unknown. */
  readonly top: number;
  /** The room it takes, in metres from where it stands. */
  readonly box: THREE.Box3;
  arms: Arms;
  /** How far the first-person hands move for the minimized setting. */
  readonly minimized: THREE.Vector3;
  private readonly held = new Held();
  private readonly shared: Shared = {
    uAmbient: { value: Array.from({ length: 6 }, () => new THREE.Vector3(0.3, 0.3, 0.3)) },
    uSun: { value: 1 },
    uFill: { value: 1 },
    uKeep: { value: 1 },
    uLit: { value: 1 },
    uOutline: { value: 0 },
    uBlink: { value: EYELID },
  };
  private readonly inner: THREE.Group;
  private readonly mixer: THREE.AnimationMixer;
  private readonly named = new Map<string, THREE.Object3D>();
  private readonly glows: THREE.Sprite[] = [];
  private readonly legs: Leg[] = [];
  private layer = 0;
  private playing: THREE.AnimationAction | null = null;
  /** Every clip that still shows, and how strongly; together they make 1. */
  private readonly weights = new Map<THREE.AnimationAction, number>();
  private fade = 0;
  private resting = "idle";
  private blinkIn = 1 + Math.random() * 4;
  private ground: Ground | null = null;
  private base = 0;
  private yaw = 0;
  private turned = 0;
  private drop: number | null = null;

  constructor(pack: Pack, item: number | null) {
    this.inner = pack.gltf.scene;
    this.root.add(this.inner);
    this.mixer = new THREE.AnimationMixer(this.inner);
    this.mixer.addEventListener("finished", (e) => {
      if (e.action === this.playing) this.play(this.resting, 0.5);
    });
    const parts = split(this.inner);
    const own = weaponBones(parts);
    this.inner.traverse((o) => {
      if (o.name && !own.has(o) && !this.named.has(o.name)) this.named.set(o.name, o);
    });
    const { extras } = pack;
    this.head = this.named.get(String(extras.head ?? "bip_head")) ?? null;
    const cut = { value: new THREE.Vector2() };
    this.body = { meshes: parts.body, cut };
    this.dress(pack, this.body, this.held);
    this.arms = this.arm(pack, item, parts.weapon, own);

    this.top = topOf(extras.box as Box);
    this.box = roomOf(extras.box as Box);
    this.minimized = triple(extras.minimized, [0, -0.254, 0.254]);
    for (const foot of records(extras.feet).slice(0, SPOTS.length)) {
      const node = this.named.get(String(foot.node));
      const shin = node?.parent;
      const thigh = shin?.parent;
      if (node && shin && thigh) {
        const posed: Leg["posed"] = [
          thigh.quaternion.clone(),
          shin.quaternion.clone(),
          node.quaternion.clone(),
        ];
        this.legs.push({ foot: node, shin, thigh, sole: number(foot.sole, 0.08), posed });
      }
    }
    for (const at of records(extras.glows)) {
      const node = this.named.get(String(at.node));
      if (!node) continue;
      node.updateWorldMatrix(true, false);
      const size = number(at.size, 0.1) / (node.matrixWorld.getMaxScaleOnAxis() || 1);
      const sprite = glow(triple(at.color, [1, 0.45, 0.06]), size);
      this.held.add(sprite.material);
      this.glows.push(sprite);
      node.add(sprite);
    }
    this.play("idle", 0);
    this.pose(0);
  }

  get meshes(): THREE.SkinnedMesh[] {
    return [...this.body.meshes, ...this.arms.meshes];
  }

  private dress(pack: Pack, part: Part, held: Held) {
    const material = paint(pack, held, this.shared, part.cut);
    for (const mesh of part.meshes) {
      const look = material(mesh.userData.material, mesh.geometry.hasAttribute("_face"));
      mesh.material = look;
      // Posed shapes leave the bounds they were stored with.
      mesh.frustumCulled = false;
      mesh.boundingSphere = new THREE.Sphere();
      mesh.castShadow = !look.userData.additive;
      mesh.receiveShadow = true;
      mesh.layers.set(this.layer);
      held.add(mesh.geometry);
      held.add(mesh.skeleton);
    }
  }

  private arm(
    pack: Pack,
    item: number | null,
    meshes: THREE.SkinnedMesh[],
    bones: Set<THREE.Object3D>,
  ): Arms {
    const clips = new Map<string, THREE.AnimationAction>();
    for (const clip of pack.gltf.animations) {
      const action = this.mixer.clipAction(clip);
      if (ONCE.has(clip.name)) {
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
      }
      clips.set(clip.name, action);
    }
    const { boxes, box } = pack.extras as { boxes?: Record<string, Box>; box?: Box };
    const top = topOf(boxes?.idle ?? box);
    const nodes = [...new Set(meshes.flatMap((mesh) => mesh.parent ?? []))];
    const cut = { value: new THREE.Vector2() };
    const arms: Arms = {
      item,
      meshes,
      cut,
      clips,
      held: new Held(this.held),
      nodes,
      bones,
      posing: { turn: 0, top, reach: 0, near: 0, lines: [] },
      showing: { turn: SHOW_TURN, top: topOf(boxes?.stand) || top, reach: 0, near: 0, lines: [] },
    };
    this.dress(pack, arms, arms.held);
    this.sideways(arms, arms.posing, clips.get("idle") ?? clips.get("stand"));
    this.sideways(arms, arms.showing, clips.get("stand") ?? clips.get("idle"));
    return arms;
  }

  /** Looks at how a clip holds the weapon, and leaves the figure as it was. */
  private sideways({ meshes }: Arms, stance: Stance, action?: THREE.AnimationAction) {
    const clip = action?.getClip();
    if (!clip || !meshes.length) return;
    const mixer = new THREE.AnimationMixer(this.inner);
    mixer.clipAction(clip).play();
    mixer.update(0);
    this.root.updateMatrixWorld(true);
    const back = this.root.matrixWorld.clone().invert();
    // Each part as the line through its longest side, from the middle to one end.
    const lines: { middle: THREE.Vector3; half: THREE.Vector3 }[] = [];
    for (const { geometry, skeleton } of meshes) {
      const [bone] = skeleton.bones;
      const [inverse] = skeleton.boneInverses;
      if (!geometry.boundingBox || !bone || !inverse) continue;
      const size = geometry.boundingBox.getSize(new THREE.Vector3());
      const length = Math.max(size.x, size.y, size.z);
      if (!length) continue;
      const along = new THREE.Vector3(
        Number(size.x === length),
        Number(size.y === length),
        Number(size.z === length && size.y !== length && size.x !== length),
      );
      TIDY.multiplyMatrices(back, bone.matrixWorld).multiply(inverse);
      const middle = geometry.boundingBox.getCenter(new THREE.Vector3()).applyMatrix4(TIDY);
      const metres = TIDY.getMaxScaleOnAxis() * length;
      lines.push({ middle, half: along.transformDirection(TIDY).multiplyScalar(metres / 2) });
    }
    lines.sort((a, b) => b.half.length() - a.half.length());
    const [main] = lines;
    if (!main) return;
    if (!stance.turn) {
      const ahead = Math.abs(main.half.z) / main.half.length();
      // A long weapon needs less of a turn to be seen, and stays nearer the figure.
      const most = main.half.length() > 0.6 ? 0.6 : 0.95;
      stance.turn = most * THREE.MathUtils.smoothstep(ahead, 0.45, 0.8);
    }
    if (stance.turn === SHOW_TURN && this.head) {
      const head = this.head.getWorldPosition(new THREE.Vector3()).applyMatrix4(back);
      // One carried on the shoulder hides the face from this side, so it is seen from the other.
      if (headCovered(head, meshes, back, SHOW_TURN) > 0.55) stance.turn = OTHER_TURN;
    }
    stance.lines = lines.map(({ middle, half }) => {
      for (const v of [middle, half]) v.applyAxisAngle(UP, stance.turn);
      return [middle.clone().sub(half), middle.clone().add(half)];
    });
    const ends = stance.lines.flat();
    const right = ends.reduce((a, b) => (b.x > a.x ? b : a));
    stance.reach = right.x;
    stance.near = right.z;
    if (stance.turn < 0) {
      const left = ends.reduce((a, b) => (b.x < a.x ? b : a));
      stance.left = { reach: -left.x, near: left.z };
    }
    mixer.stopAllAction();
    this.root.updateMatrixWorld(true);
  }

  /** Takes the weapon out of another pack of the same class and hangs it, unseen, on this body. */
  fit(pack: Pack, item: number | null): Arms {
    const { scene, animations } = pack.gltf;
    const parts = split(scene);
    const own = weaponBones(parts);
    const moved = new Map<string, string>();
    scene.traverse((o) => {
      const here = own.has(o) ? o : this.named.get(o.name);
      if (here) moved.set(o.uuid, here.uuid);
    });
    for (const mesh of parts.weapon) {
      const { bones, boneInverses } = mesh.skeleton;
      const here = bones.map((bone) =>
        own.has(bone) ? bone : ((this.named.get(bone.name) as THREE.Bone | undefined) ?? bone),
      );
      mesh.bind(new THREE.Skeleton(here, boneInverses), mesh.bindMatrix);
    }
    for (const bone of own) {
      if (bone.parent && !own.has(bone.parent)) {
        (this.named.get(bone.parent.name) ?? this.inner).add(bone);
      }
    }
    for (const clip of animations) {
      clip.tracks = clip.tracks.filter((track) => {
        const dot = track.name.lastIndexOf(".");
        const here = moved.get(track.name.slice(0, dot));
        track.name = `${here}${track.name.slice(dot)}`;
        return here !== undefined;
      });
    }
    const arms = this.arm(pack, item, parts.weapon, own);
    for (const node of arms.nodes) {
      node.visible = false;
      this.inner.add(node);
    }
    return arms;
  }

  /** Changes to other arms; the old ones stay drawn until `lower`, for one to wipe over the other. */
  raise(arms: Arms, fade: number) {
    this.arms = arms;
    for (const node of arms.nodes) node.visible = true;
    this.play(this.resting, fade);
  }
  lower(arms: Arms) {
    if (arms !== this.arms) for (const node of arms.nodes) node.visible = false;
  }
  discard(arms: Arms) {
    for (const action of arms.clips.values()) {
      action.stop();
      this.weights.delete(action);
      this.mixer.uncacheClip(action.getClip());
    }
    for (const node of [...arms.nodes, ...arms.bones]) node.removeFromParent();
    arms.held.dispose();
  }

  /** A weapon that has no pose of its own for this clip is simply held. */
  play(name: string, fade = 0.35) {
    const { clips } = this.arms;
    const once = ONCE.has(name);
    if (!once) this.resting = name;
    const action =
      clips.get(name) ?? (once ? undefined : (clips.get("stand") ?? clips.get("idle")));
    if (!action || (!once && action === this.playing)) return;
    if (once || !this.weights.has(action)) action.reset().play();
    this.playing = action;
    this.fade = this.weights.size ? fade : 0;
    this.blend(0);
  }

  /** Lets the clip that plays now take over from the others, wherever they are in fading. */
  private blend(dt: number) {
    const { playing, weights, fade } = this;
    if (!playing) return;
    const was = weights.get(playing) ?? 0;
    const now = fade > 0 ? Math.min(1, was + dt / fade) : 1;
    for (const [action, weight] of weights) {
      if (action === playing) continue;
      if (now >= 1) {
        action.stop();
        weights.delete(action);
        continue;
      }
      const rest = (weight * (1 - now)) / (1 - was);
      weights.set(action, rest);
      action.setEffectiveWeight(rest);
    }
    weights.set(playing, now);
    playing.setEffectiveWeight(now);
  }
  get time() {
    return this.playing?.time ?? 0;
  }
  seek(time: number) {
    if (!this.playing) return;
    this.playing.time = time % Math.max(0.01, this.playing.getClip().duration);
    this.pose(0);
  }

  /** Moves the clips on. They skip bones that did not change, so the bent legs are put back first. */
  private pose(dt: number) {
    for (const { thigh, shin, foot, posed } of this.legs) {
      thigh.quaternion.copy(posed[0]);
      shin.quaternion.copy(posed[1]);
      foot.quaternion.copy(posed[2]);
    }
    this.blend(dt);
    this.mixer.update(dt);
    for (const { thigh, shin, foot, posed } of this.legs) {
      posed[0].copy(thigh.quaternion);
      posed[1].copy(shin.quaternion);
      posed[2].copy(foot.quaternion);
    }
  }

  place(at: THREE.Vector3Tuple, yaw: number, ground: Ground | null) {
    this.root.position.set(...at);
    this.yaw = yaw;
    this.root.rotation.set(0, yaw + this.turned, 0);
    this.base = at[1];
    this.ground = ground;
    this.drop = null;
  }

  /** How far the figure has turned away from where its spot faces. */
  get turn() {
    return this.turned;
  }
  set turn(value: number) {
    this.turned = value;
    this.root.rotation.y = this.yaw + value;
  }

  /** `fill` strengthens the light from the viewer's side, for people standing in the shade. */
  light(ambient: AmbientCube, sun: number, fill: number) {
    for (const [i, side] of this.shared.uAmbient.value.entries()) {
      const from = ambient[i];
      if (from) side.fromArray(from);
    }
    this.shared.uSun.value = sun;
    this.shared.uFill.value = fill;
  }

  /** 1 is fully there, 0 is gone. */
  get keep() {
    return this.shared.uKeep.value;
  }
  set keep(value: number) {
    this.shared.uKeep.value = value;
    for (const sprite of this.glows) sprite.material.opacity = value;
  }

  /** How brightly the figure shows next to the one that matters. */
  get lit() {
    return this.shared.uLit.value;
  }
  set lit(value: number) {
    this.shared.uLit.value = value;
  }

  /** Light from behind, 0 to 1. */
  get outline() {
    return this.shared.uOutline.value;
  }
  set outline(value: number) {
    this.shared.uOutline.value = value;
  }

  /** Draws a part only below (side 1) or above (side -1) a height; 0 draws all of it. */
  cut(part: Part, y: number, side: number) {
    part.cut.value.set(y, side);
    if (part === this.body) for (const sprite of this.glows) sprite.visible = side === 0;
  }

  /** Which cameras see this figure. */
  setLayer(layer: number) {
    this.layer = layer;
    this.root.traverse((o) => {
      o.layers.set(layer);
    });
  }

  /** In front of the veil that darkens everything else, or behind it. */
  setFront(on: boolean) {
    for (const mesh of this.meshes) {
      const material = mesh.material as THREE.ShaderMaterial;
      material.transparent = on || material.userData.glass === true;
      mesh.renderOrder = on ? 11 : 0;
    }
  }

  /** In the middle of something that should not be cut short. */
  get acting(): boolean {
    return this.playing?.loop === THREE.LoopOnce && this.playing.isRunning();
  }

  *pictures(): Iterable<THREE.Texture> {
    yield* this.held.pictures();
    yield* this.arms.held.pictures();
  }

  /** Where the weapon is and how large, in the world. */
  weaponBounds(into: THREE.Sphere): THREE.Sphere | null {
    let any = false;
    for (const mesh of this.arms.meshes) {
      const { boundingSphere } = mesh.geometry;
      const [bone] = mesh.skeleton.bones;
      const [inverse] = mesh.skeleton.boneInverses;
      if (!boundingSphere || !bone || !inverse) continue;
      AT.copy(boundingSphere).applyMatrix4(TIDY.multiplyMatrices(bone.matrixWorld, inverse));
      if (any) into.union(AT);
      else into.copy(AT);
      any = true;
    }
    return any ? into : null;
  }

  /** The corners of the weapon as it is held, seen along a direction. Only before it is first drawn. */
  weaponFrom(view: THREE.Matrix4): THREE.Box3 {
    const box = new THREE.Box3();
    const at = new THREE.Vector3();
    for (const mesh of this.arms.meshes) {
      if ((mesh.material as THREE.Material).userData.beam) continue;
      const { count } = mesh.geometry.getAttribute("position");
      const used = mesh.geometry.index;
      for (let i = 0; i < (used?.count ?? count); i++) {
        mesh.getVertexPosition(used?.getX(i) ?? i, at).applyMatrix4(mesh.matrixWorld);
        box.expandByPoint(at.applyMatrix4(view));
      }
    }
    return box;
  }

  update(dt: number) {
    this.pose(dt);
    this.blinkIn -= dt;
    // Lids rest slightly closed, and shut for a moment every few seconds.
    if (this.blinkIn < 0) this.blinkIn = 2 + Math.random() * 4;
    const shut = Math.max(0, 1 - Math.abs(this.blinkIn - BLINK) / BLINK);
    this.shared.uBlink.value = EYELID + (1 - EYELID) * shut;
    this.settle(dt);
  }

  /** Puts both soles on the ground: the hips sink to the lower one and the knees take the rest. */
  private settle(dt: number) {
    const { ground, legs, root, base } = this;
    if (!ground || !legs.length) return;
    root.position.y = base;
    let lowest = Number.POSITIVE_INFINITY;
    for (const [i, leg] of legs.entries()) {
      const spot = SPOTS[i] as THREE.Vector3;
      leg.foot.updateWorldMatrix(true, false);
      spot.setFromMatrixPosition(leg.foot.matrixWorld);
      lowest = Math.min(lowest, ground.height(spot.x, spot.z) - base);
    }
    const sink = THREE.MathUtils.clamp(lowest, -MAX_STEP, MAX_STEP);
    this.drop = this.drop === null ? sink : THREE.MathUtils.damp(this.drop, sink, 14, dt);
    root.position.y = base + this.drop;
    root.updateMatrixWorld(true);
    for (const [i, leg] of legs.entries()) {
      const spot = SPOTS[i] as THREE.Vector3;
      ground.normal(spot.x, spot.z, NORMAL);
      const lift = Math.max(spot.y - base, leg.sole) + leg.sole * (1 / NORMAL.y - 1);
      spot.y = ground.height(spot.x, spot.z) + lift;
      TILT.setFromUnitVectors(UP, NORMAL);
      plant(leg, spot, TILT);
    }
  }

  dispose() {
    this.mixer.stopAllAction();
    this.root.removeFromParent();
    this.arms.held.dispose();
    this.held.dispose();
  }
}

type Box = { min?: number[]; max?: number[] } | undefined;
const topOf = (box: Box) => THREE.MathUtils.clamp(number(box?.max?.[1], 0), 0, 4);
function roomOf(box: Box): THREE.Box3 {
  const [low, high] = [triple(box?.min, [0, 0, 0]), triple(box?.max, [0, 0, 0])];
  return new THREE.Box3(low.clampScalar(-3, 0.5), high.clampScalar(0, 3));
}

const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((v) => v && typeof v === "object") : [];

type Parts = { body: THREE.SkinnedMesh[]; weapon: THREE.SkinnedMesh[] };

function split(scene: THREE.Group): Parts {
  const parts: Parts = { body: [], weapon: [] };
  scene.traverse((o) => {
    if (!(o instanceof THREE.SkinnedMesh)) return;
    (o.parent?.name === "body" ? parts.body : parts.weapon).push(o);
  });
  // A pack of one thing, such as a building, is all body.
  return parts.body.length ? parts : { body: parts.weapon, weapon: [] };
}

/** Bones that only the weapon moves with. */
function weaponBones({ body, weapon }: Parts): Set<THREE.Object3D> {
  const shared = new Set(body.flatMap((mesh) => mesh.skeleton.bones));
  const own = weapon.flatMap((mesh) => mesh.skeleton.bones).filter((bone) => !shared.has(bone));
  return new Set(own);
}

let glowPicture: THREE.Texture | null = null;
function glow(color: THREE.Vector3, size: number): THREE.Sprite {
  if (!glowPicture) {
    const side = 64;
    const pixels = new Uint8Array(side * side * 4).fill(255);
    for (let i = 0; i < side * side; i++) {
      const away = Math.hypot((i % side) - 31.5, Math.floor(i / side) - 31.5) / 32;
      const core = 0.45 * THREE.MathUtils.smoothstep(0.32 - away, 0, 0.2);
      const strength = core + 0.5 * Math.max(0, 1 - away) ** 2;
      pixels[i * 4 + 3] = 255 * strength;
    }
    glowPicture = new THREE.DataTexture(pixels, side, side);
    glowPicture.magFilter = glowPicture.minFilter = THREE.LinearFilter;
    glowPicture.needsUpdate = true;
  }
  const material = new THREE.SpriteMaterial({
    map: glowPicture,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const shown = color.toArray().map((c) => Math.max(0, c) ** (1 / 2.2)) as THREE.Vector3Tuple;
  material.color.setRGB(...shown);
  const sprite = new THREE.Sprite(material);
  sprite.scale.setScalar(size);
  sprite.renderOrder = 12;
  return sprite;
}

const MAX_STEP = 0.4;
const UP = new THREE.Vector3(0, 1, 0);
// Working space for the legs, which are solved for everyone on every frame.
const SPOTS = [new THREE.Vector3(), new THREE.Vector3()];
const NORMAL = new THREE.Vector3();
const TILT = new THREE.Quaternion();
const HIP = new THREE.Vector3();
const KNEE = new THREE.Vector3();
const ANKLE = new THREE.Vector3();
const HIP_TURN = new THREE.Quaternion();
const KNEE_TURN = new THREE.Quaternion();
const PARENT = new THREE.Quaternion();
const FOOT = new THREE.Quaternion();
const TURN = new THREE.Quaternion();
const TO_KNEE = new THREE.Vector3();
const TO_ANKLE = new THREE.Vector3();
const TO_TARGET = new THREE.Vector3();
const AXIS = new THREE.Vector3();
const TIDY = new THREE.Matrix4();
const AT = new THREE.Sphere();

/**
 * How much of a head is behind the weapon, from 0 to 1, for a viewer in front of
 * a figure that has turned by `turn`. The shapes are read as they are posed now.
 */
export function headCovered(
  head: THREE.Vector3,
  weapon: THREE.SkinnedMesh[],
  back: THREE.Matrix4,
  turn: number,
): number {
  const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
  // Across, up and toward the viewer, from the middle of the head.
  const seen = (v: THREE.Vector3) => v.set(v.x * cos + v.z * sin, v.y, v.z * cos - v.x * sin);
  const middle = seen(head.clone());
  middle.y += HEAD.up;
  const open = [...HEAD_SPOTS];
  const corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;
  const [a, b, c] = corners;
  for (const mesh of weapon) {
    // Nothing new is made for each triangle: there are thousands of them.
    const index = mesh.geometry.index;
    const count = index?.count ?? mesh.geometry.getAttribute("position").count;
    for (let i = 0; i + 2 < count && open.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const v = corners[k];
        mesh.getVertexPosition(index ? index.getX(i + k) : i + k, v).applyMatrix4(mesh.matrixWorld);
        seen(v.applyMatrix4(back)).sub(middle);
      }
      if (Math.max(a.z, b.z, c.z) < 0) continue;
      for (let k = open.length - 1; k >= 0; k--) if (inside(open[k], a, b, c)) open.splice(k, 1);
    }
  }
  return 1 - open.length / HEAD_SPOTS.length;
}
const HEAD = { up: 0.08, radius: 0.13 };
const HEAD_SPOTS = [-1, -0.5, 0, 0.5, 1].flatMap((x) =>
  [-1, -0.5, 0, 0.5, 1]
    .filter((y) => Math.hypot(x, y) <= 1.05)
    .map((y) => new THREE.Vector2(x * HEAD.radius, y * HEAD.radius)),
);
/** Whether a triangle, seen from the front, covers a point and is nearer than it. */
function inside(p: THREE.Vector2, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3): boolean {
  const atA = side(p, b, c);
  const atB = side(p, c, a);
  const atC = side(p, a, b);
  const all = atA + atB + atC;
  if (!all || Math.min(atA / all, atB / all, atC / all) < 0) return false;
  return (atA * a.z + atB * b.z + atC * c.z) / all > 0;
}
const side = (p: THREE.Vector2, u: THREE.Vector3, v: THREE.Vector3) =>
  (v.x - u.x) * (p.y - u.y) - (v.y - u.y) * (p.x - u.x);

/** The angle between two sides of a triangle, facing the third. */
function corner(a: number, b: number, facing: number): number {
  return Math.acos(THREE.MathUtils.clamp((a * a + b * b - facing * facing) / (2 * a * b), -1, 1));
}

/**
 * Bends a leg so its ankle reaches `target`, keeping the knee in its own plane.
 * `hipTurn` turns the whole leg and `kneeTurn` bends the shin before that; both
 * are world turns.
 */
export function solveLeg(
  hip: THREE.Vector3,
  knee: THREE.Vector3,
  ankle: THREE.Vector3,
  target: THREE.Vector3,
  hipTurn: THREE.Quaternion,
  kneeTurn: THREE.Quaternion,
) {
  TO_KNEE.subVectors(knee, hip);
  TO_ANKLE.subVectors(ankle, hip);
  TO_TARGET.subVectors(target, hip);
  const thigh = TO_KNEE.length();
  const shin = knee.distanceTo(ankle);
  const reach = thigh + shin;
  const before = THREE.MathUtils.clamp(TO_ANKLE.length(), 1e-6, reach);
  // Stopping just short of straight keeps the knee from snapping.
  const longest = Math.max(before, reach * 0.995);
  const shortest = Math.abs(thigh - shin) + reach * 0.02;
  const after = THREE.MathUtils.clamp(TO_TARGET.length(), shortest, longest);
  AXIS.crossVectors(TO_KNEE, TO_ANKLE);
  const straight = AXIS.lengthSq() < reach ** 4 * 1e-10;
  hipTurn.setFromUnitVectors(TO_ANKLE.normalize(), TO_TARGET.normalize());
  if (straight) {
    kneeTurn.identity();
    return;
  }
  AXIS.normalize();
  kneeTurn.setFromAxisAngle(AXIS, corner(thigh, shin, before) - corner(thigh, shin, after));
  TURN.setFromAxisAngle(AXIS, corner(thigh, before, shin) - corner(thigh, after, shin));
  hipTurn.multiply(TURN);
}

/** Turns a bone by a world turn, given its parent's own turn. */
function turnBone(bone: THREE.Object3D, parent: THREE.Quaternion, turn: THREE.Quaternion) {
  bone.quaternion.premultiply(parent).premultiply(turn).premultiply(parent.invert());
}

function plant({ thigh, shin, foot }: Leg, target: THREE.Vector3, tilt: THREE.Quaternion) {
  HIP.setFromMatrixPosition(thigh.matrixWorld);
  KNEE.setFromMatrixPosition(shin.matrixWorld);
  ANKLE.setFromMatrixPosition(foot.matrixWorld);
  FOOT.setFromRotationMatrix(TIDY.extractRotation(foot.matrixWorld)).premultiply(tilt);
  solveLeg(HIP, KNEE, ANKLE, target, HIP_TURN, KNEE_TURN);
  turnBone(shin, worldTurn(shin.parent), KNEE_TURN);
  turnBone(thigh, worldTurn(thigh.parent), HIP_TURN);
  thigh.updateMatrixWorld(true);
  foot.quaternion.copy(worldTurn(shin).invert().multiply(FOOT));
  foot.updateMatrixWorld(true);
}

function worldTurn(object: THREE.Object3D | null): THREE.Quaternion {
  return object
    ? PARENT.setFromRotationMatrix(TIDY.extractRotation(object.matrixWorld))
    : PARENT.identity();
}
