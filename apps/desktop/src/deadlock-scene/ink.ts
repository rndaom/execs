import * as THREE from "three";

const QUAD = new THREE.PlaneGeometry(2, 2);
export const flatCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

/** A picture drawn over the whole canvas. */
export function overlay(
  fragment: string,
  uniforms: Record<string, THREE.IUniform>,
): THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> {
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    uniforms,
    vertexShader:
      "varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: fragment,
  });
  const mesh = new THREE.Mesh(QUAD, material);
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * The game draws its heroes with a thin line around every shape and a hard
 * light edge where light comes from behind. Both are found where one surface
 * ends in front of another, in a picture of depths and directions. Where the
 * light edge shows is ported from ValveResourceFormat
 * (https://github.com/ValveResourceFormat/ValveResourceFormat),
 * Copyright (c) 2015 ValveResourceFormat Contributors, MIT license.
 */
const INK = /* glsl */ `
uniform sampler2D shape;
uniform sampler2D tint;
uniform vec2 pixel;
/** Height of one pixel at one metre, and how wide lines are, in pixels. */
uniform float reach;
uniform float wide;
uniform vec3 rimColor;
/** Up, as the camera sees it. */
uniform vec3 up;
uniform vec3 hoverColor;
uniform vec2 strength;
uniform vec2 hover;
/** Turns metres from the camera into what the depth buffer holds. */
uniform vec2 depth;
varying vec2 at;

float behind(vec4 here, vec4 there, float room) {
  return there.w < 0.5 ? 1.0 : smoothstep(room, room * 1.6, there.z - here.z);
}
vec4 lineAt(vec2 p) {
  vec4 here = texture2D(shape, p);
  vec2 x = vec2(pixel.x, 0.0) * wide;
  vec2 y = vec2(0.0, pixel.y) * wide;
  vec4 right = texture2D(shape, p + x);
  vec4 left = texture2D(shape, p - x);
  vec4 above = texture2D(shape, p + y);
  vec4 below = texture2D(shape, p - y);
  if (hover.y > 0.0 && abs(here.w - hover.x) > 0.25) {
    float near = 0.0;
    for (int i = 0; i < 8; i++) {
      float turn = float(i) * 0.7854;
      vec2 d = vec2(cos(turn), sin(turn)) * pixel * wide * 1.8;
      near = max(near, step(abs(texture2D(shape, p + d).w - hover.x), 0.25));
    }
    if (near > 0.0) return vec4(hoverColor, 1.0) * hover.y;
  }
  if (here.w < 0.5) return vec4(0.0);
  vec4 look = texture2D(tint, p);
  float both = floor(look.a * 255.0 + 0.5);
  float inked = floor(both / 16.0) / 15.0;
  float lit = mod(both, 16.0) / 15.0;
  // One pixel covers more of a figure that is far away, where full lines would fill it.
  float size = here.z * reach;
  float weight = clamp(0.0045 / size, 0.3, 1.0);
  float steep = sqrt(max(1.0 - dot(here.xy, here.xy), 0.02));
  float room = size * wide * (4.0 + 5.0 / steep) + 0.006;
  vec4 ends = vec4(behind(here, right, room), behind(here, left, room), behind(here, above, room), behind(here, below, room));
  float edge = max(max(ends.x, ends.y), max(ends.z, ends.w));
  // Straps and wires would be nothing but line.
  edge *= 1.0 - 0.65 * max(ends.x * ends.y, ends.z * ends.w);
  vec3 n = vec3(here.xy, steep);
  float fold = 0.0;
  if (right.w > 0.5 && abs(right.z - here.z) < room) {
    fold = max(fold, distance(n, vec3(right.xy, sqrt(max(1.0 - dot(right.xy, right.xy), 0.0)))));
  }
  if (below.w > 0.5 && abs(below.z - here.z) < room) {
    fold = max(fold, distance(n, vec3(below.xy, sqrt(max(1.0 - dot(below.xy, below.xy), 0.0)))));
  }
  float line = max(edge, 0.7 * smoothstep(0.75, 1.15, fold)) * inked * weight * strength.x;
  // The light edge shows where, a short step out from the surface, there is nothing close behind.
  vec2 out_ = normalize(mix(n, up, 0.5)).xy * 0.0127 / size;
  vec4 there = texture2D(shape, p + out_ * pixel);
  float open = there.w < 0.5 ? 1.0 : smoothstep(0.0, 0.0127, there.z - here.z - 0.0635);
  float rim = min(open * lit * strength.y, 0.9);
  return vec4(look.rgb, 1.0) * line + vec4(rimColor, 1.0) * rim * (1.0 - line);
}
void main() {
  vec2 half_ = pixel * 0.3;
  vec4 sum = lineAt(at + half_) + lineAt(at - half_)
    + lineAt(at + vec2(half_.x, -half_.y)) + lineAt(at + vec2(-half_.x, half_.y));
  if (sum.a < 0.01) discard;
  // Lines hide behind what stands in front of the figure; the edge around it lies outside of it.
  vec4 here = texture2D(shape, at);
  float near = here.z * 0.996 - 0.01;
  gl_FragDepth = here.w < 0.5 || near <= 0.0 ? 0.0 : clamp(0.5 * (depth.y / near - depth.x) + 0.5, 0.0, 1.0);
  gl_FragColor = sum * 0.25;
}`;

export class Ink {
  /** Directions and depths, and beside them the colour of each line. */
  readonly target = new THREE.WebGLRenderTarget(4, 4, {
    count: 2,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
  });
  private readonly quad = overlay(INK, {
    shape: { value: this.target.textures[0] },
    tint: { value: this.target.textures[1] },
    pixel: { value: new THREE.Vector2(1, 1) },
    up: { value: new THREE.Vector3(0, 1, 0) },
    reach: { value: 0.001 },
    wide: { value: 1 },
    rimColor: { value: new THREE.Vector3(0.75, 0.74, 0.7) },
    hoverColor: { value: new THREE.Vector3(1, 1, 1) },
    strength: { value: new THREE.Vector2(0.8, 1.5) },
    hover: { value: new THREE.Vector2(0, 0) },
    depth: { value: new THREE.Vector2(0, 0) },
  });

  constructor(hoverColor: THREE.Color) {
    const [shape] = this.target.textures;
    if (shape) shape.type = THREE.HalfFloatType;
    this.quad.material.premultipliedAlpha = true;
    this.quad.material.depthTest = true;
    this.set("hoverColor").setFromColor(hoverColor);
  }

  private set(name: string) {
    return (this.quad.material.uniforms[name] as THREE.IUniform).value;
  }

  resize(width: number, height: number) {
    this.target.setSize(width, height);
    this.set("pixel").set(1 / width, 1 / height);
    const { wide } = this.quad.material.uniforms;
    if (wide) wide.value = Math.max(1, height / 1080);
  }

  /** Colour of the light edge, as it is shown. */
  rim(color: THREE.Color) {
    this.set("rimColor").setFromColor(color);
  }

  /** Draws the lines of what is in `target` over the picture that is being drawn. */
  draw(gl: THREE.WebGLRenderer, cam: THREE.PerspectiveCamera, who: number, hover: number) {
    const { reach } = this.quad.material.uniforms;
    if (reach) {
      reach.value = (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / this.target.height;
    }
    this.set("up").set(0, 1, 0).transformDirection(cam.matrixWorldInverse);
    this.set("hover").set(who, hover);
    const { elements } = cam.projectionMatrix;
    this.set("depth").set(elements[10], elements[14]);
    gl.render(this.quad, flatCamera);
  }

  dispose() {
    this.target.dispose();
    this.quad.material.dispose();
  }
}

const SIDE = 128;
const DARK = /* glsl */ `
varying float vUp;
void main() {
  // Nearer to the ground is darker.
  gl_FragColor = vec4(vec3(exp(-max(vUp, 0.0) * 7.0)), 1.0);
}`;
const DARK_VERTEX = /* glsl */ `
#include <common>
#include <skinning_pars_vertex>
uniform float base;
varying float vUp;
void main() {
  #include <skinbase_vertex>
  #include <begin_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
  vUp = (modelMatrix * vec4(transformed, 1.0)).y - base;
}`;
const SOFTEN = /* glsl */ `
uniform sampler2D picture;
uniform vec2 along;
uniform float most;
varying vec2 at;
void main() {
  float sum = 0.0;
  float all = 0.0;
  for (int i = -8; i <= 8; i++) {
    float w = exp(-float(i * i) / 22.0);
    sum += texture2D(picture, at + along * float(i)).r * w;
    all += w;
  }
  vec2 rim = abs(at - 0.5) * 2.0;
  float fade = 1.0 - smoothstep(0.8, 1.0, max(rim.x, rim.y));
  gl_FragColor = vec4(vec3(sum / all * most * fade), 1.0);
}`;

/** The soft dark on the ground close under a figure, seen from below it. */
export class Under {
  readonly reach = 1.1;
  private readonly sharp = new THREE.WebGLRenderTarget(SIDE, SIDE);
  private readonly half = new THREE.WebGLRenderTarget(SIDE, SIDE, { depthBuffer: false });
  private readonly soft = new THREE.WebGLRenderTarget(SIDE, SIDE, { depthBuffer: false });
  private readonly cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 0.8);
  private readonly dark = new THREE.ShaderMaterial({
    vertexShader: DARK_VERTEX,
    fragmentShader: DARK,
    uniforms: { base: { value: 0 } },
    side: THREE.DoubleSide,
  });
  private readonly blur = overlay(SOFTEN, {
    picture: { value: null },
    along: { value: new THREE.Vector2() },
    most: { value: 1 },
  });

  get texture(): THREE.Texture {
    return this.soft.texture;
  }

  /** `layer` holds only this figure's shapes. */
  draw(gl: THREE.WebGLRenderer, scene: THREE.Scene, at: THREE.Vector3, layer: number) {
    const { cam, reach, dark, blur } = this;
    // Looking up from the ground, with the picture's axes along x and z.
    Object.assign(cam, { left: -reach, right: reach, top: reach, bottom: -reach });
    cam.position.copy(at).y -= 0.05;
    cam.up.set(0, 0, 1);
    cam.lookAt(at.x, at.y + 1, at.z);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    cam.layers.set(layer);
    (dark.uniforms.base as THREE.IUniform<number>).value = at.y;
    scene.overrideMaterial = dark;
    gl.setRenderTarget(this.sharp);
    gl.setClearColor(0, 1);
    gl.clear();
    gl.render(scene, cam);
    scene.overrideMaterial = null;
    const { picture, along, most } = blur.material.uniforms as Record<string, THREE.IUniform>;
    if (!picture || !along || !most) return;
    for (const [from, to, x, y, much] of [
      [this.sharp, this.half, 1 / SIDE, 0, 1],
      [this.half, this.soft, 0, 1 / SIDE, 1.7],
    ] as const) {
      picture.value = from.texture;
      along.value.set(x, y);
      most.value = much;
      gl.setRenderTarget(to);
      gl.render(blur, flatCamera);
    }
    gl.setRenderTarget(null);
  }

  dispose() {
    for (const target of [this.sharp, this.half, this.soft]) target.dispose();
    this.dark.dispose();
    this.blur.material.dispose();
  }
}
