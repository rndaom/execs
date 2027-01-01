import * as THREE from "three";
import { decodeBc6h } from "./bc6h";
import { decodeBc7, decodeRgtc } from "./bc7";

/**
 * A pack is one binary glTF. Shapes, skeletons and clips are plain glTF.
 * Textures stay in the graphics card's own formats and are listed in the
 * scene's extras, and materials name them by number in their extras.
 */
export type TextureInfo = {
  /** `rgb9e5` and `bc6h` are linear light, with values above 1. */
  format: "bc1" | "bc2" | "bc3" | "bc4" | "bc5" | "bc6h" | "bc7" | "rgba8" | "rgb9e5";
  width: number;
  height: number;
  /** Buffer views, largest picture first. */
  mips: number[];
  clamp?: [boolean, boolean];
};

export type PackMaterial = {
  name: string;
  doubleSided: boolean;
  extras: Record<string, unknown>;
};

export type TextureUse = { srgb: boolean; clamp?: boolean };

export type Pack = {
  gltf: { scene: THREE.Group; animations: THREE.AnimationClip[] };
  /** Everything the builder put in the scene's extras. */
  extras: Record<string, unknown>;
  /** Meshes carry their place in this list as `userData.material`. */
  materials: PackMaterial[];
  /** Asking twice for the same use gives the same texture. */
  texture(index: number, use: TextureUse): THREE.Texture;
  /** Six linear `rgb9e5` faces (+x, -x, +y, -y, +z, -z), each a list of views, largest first. */
  cube(size: number, faces: number[][]): THREE.CubeTexture;
  /** The bytes of one buffer view, without copying them. */
  view(index: number): Uint8Array;
};

type Json = Record<string, unknown>;
type Typed = Float32Array | Uint32Array | Uint16Array | Int16Array | Uint8Array | Int8Array;

const MAX_NODES = 4096;
const COMPONENTS = {
  5120: Int8Array,
  5121: Uint8Array,
  5122: Int16Array,
  5123: Uint16Array,
  5125: Uint32Array,
  5126: Float32Array,
} as const;
const WIDTH: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const ATTRIBUTES: Record<string, string> = {
  POSITION: "position",
  NORMAL: "normal",
  TANGENT: "tangent",
  TEXCOORD_0: "uv",
  TEXCOORD_1: "uv1",
  COLOR_0: "color",
  JOINTS_0: "skinIndex",
  WEIGHTS_0: "skinWeight",
};
const TRACKS: Record<string, string> = {
  rotation: "quaternion",
  translation: "position",
  scale: "scale",
};

const broken = () => new Error("This pack could not be read.");
const list = (json: Json, key: string): Json[] => (Array.isArray(json[key]) ? json[key] : []);
const whole = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw broken();
  return value;
};
function pick<T>(items: T[], index: unknown): T {
  const item = items[whole(index)];
  if (item === undefined) throw broken();
  return item;
}

function chunks(bytes: Uint8Array): { json: Json; bin: Uint8Array } {
  const at = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 20 || at.getUint32(0, true) !== 0x46546c67) throw broken();
  const size = at.getUint32(12, true);
  if (20 + size > bytes.length) throw broken();
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + size)));
  } catch {
    throw broken();
  }
  if (!json || typeof json !== "object") throw broken();
  const start = 28 + size;
  if (start > bytes.length) return { json: json as Json, bin: new Uint8Array() };
  const length = at.getUint32(20 + size, true);
  if (start + length > bytes.length) throw broken();
  return { json: json as Json, bin: bytes.subarray(start, start + length) };
}

/** Reads entries that lie further apart than they are long. */
function spaced(
  Kind: (typeof COMPONENTS)[keyof typeof COMPONENTS],
  width: number,
  step: number,
  items: number,
  data: Uint8Array,
  skip: number,
): { array: Typed; width: number } {
  const each = Kind.BYTES_PER_ELEMENT;
  if (step < width * each || step > 252 || step % each !== 0) throw broken();
  if (items && skip + (items - 1) * step + width * each > data.length) throw broken();
  // Graphics cards want entries of whole four bytes, so three single bytes keep their gap.
  const wide = each === 1 && width === 3 ? 4 : width;
  const array = new Kind(items * wide);
  const bytes = new Uint8Array(array.buffer);
  for (let i = 0; i < items; i++) {
    const from = skip + i * step;
    const to = i * wide * each;
    // Avoid allocating a view for every vertex in a map.
    for (let j = 0; j < width * each; j++) bytes[to + j] = data[from + j] ?? 0;
  }
  return { array, width: wide };
}

/**
 * `bptc: false` is for a graphics card that cannot read BC4 to BC7. Such a
 * picture is empty until `unpack` has run through, piece by piece, because all
 * of them together would hold up the page.
 */
export function readPack(input: ArrayBuffer | Uint8Array, { bptc = true } = {}): Pack {
  let bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  // Numbers are read in place, which needs them on their own boundaries.
  if (bytes.byteOffset % 4 !== 0) bytes = bytes.slice();
  const { json, bin } = chunks(bytes);
  const views = list(json, "bufferViews");
  const accessors = list(json, "accessors");
  const extras = (pick(list(json, "scenes"), json.scene ?? 0).extras ?? {}) as Json;
  const infos = (Array.isArray(extras.textures) ? extras.textures : []) as TextureInfo[];

  const view = (index: number): Uint8Array => {
    const item = pick(views, index);
    const from = whole(item.byteOffset ?? 0);
    const to = from + whole(item.byteLength);
    if (to > bin.length) throw broken();
    return bin.subarray(from, to);
  };
  const numbers: Numbers = (index) => {
    const item = pick(accessors, index);
    const Kind = COMPONENTS[item.componentType as keyof typeof COMPONENTS];
    const width = WIDTH[item.type as string];
    if (!Kind || !width) throw broken();
    const normalized = item.normalized === true;
    const data = view(whole(item.bufferView));
    const skip = whole(item.byteOffset ?? 0);
    const count = whole(item.count) * width;
    const size = width * Kind.BYTES_PER_ELEMENT;
    const step = whole(pick(views, item.bufferView).byteStride ?? size);
    if (step !== size)
      return { ...spaced(Kind, width, step, count / width, data, skip), normalized };
    if (skip + count * Kind.BYTES_PER_ELEMENT > data.length) throw broken();
    if ((data.byteOffset + skip) % Kind.BYTES_PER_ELEMENT !== 0) throw broken();
    const array = new Kind(data.buffer as ArrayBuffer, data.byteOffset + skip, count);
    return { array, width, normalized };
  };

  const materials = list(json, "materials").map((m) => ({
    name: typeof m.name === "string" ? m.name : "",
    doubleSided: m.doubleSided === true,
    extras: (m.extras ?? {}) as Json,
  }));
  const textures = new Map<string, THREE.Texture>();
  return {
    gltf: readScene(json, materials.length, accessors, numbers),
    extras,
    materials,
    view,
    cube: (size, faces) => makeCube(size, faces, view),
    texture(index, use) {
      const info = pick(infos, index);
      const clamp = use.clamp ? [true, true] : (info.clamp ?? [false, false]);
      const key = `${index} ${use.srgb} ${clamp}`;
      let texture = textures.get(key);
      if (!texture) {
        texture = makeTexture(bptc ? info : unpackable(info), view, bptc);
        texture.colorSpace = use.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        texture.wrapS = clamp[0] ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
        texture.wrapT = clamp[1] ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
        textures.set(key, texture);
      }
      return texture;
    },
  };
}

type Numbers = (index: unknown) => { array: Typed; width: number; normalized: boolean };

// These stand alone because a function made while reading would hold on to the whole pack.
function dropShape(this: THREE.BufferAttribute) {
  this.array = new Uint8Array();
}
function dropPicture(texture: THREE.Texture) {
  const { width, height } = texture.image as { width: number; height: number };
  texture.mipmaps = [];
  texture.source.data = { width, height };
  texture.onUpdate = null;
}

function dropCube(texture: THREE.Texture) {
  const { width, height } = (texture.image as THREE.DataTexture[])[0]?.image ?? {
    width: 1,
    height: 1,
  };
  texture.mipmaps = [];
  texture.source.data = Array.from({ length: 6 }, () => ({ width, height }));
  texture.onUpdate = null;
}

function readScene(json: Json, materials: number, accessors: Json[], numbers: Numbers) {
  const scene = new THREE.Group();
  const nodes = list(json, "nodes");
  if (nodes.length > MAX_NODES) throw broken();
  const attributes = new Map<number, THREE.BufferAttribute>();
  // Shapes are copied out, or one that is never drawn would keep the whole pack in memory.
  // Once on the graphics card, the copy goes too.
  const attribute = (index: number) => {
    let found = attributes.get(index);
    if (!found) {
      const { array, width, normalized } = numbers(index);
      found = new THREE.BufferAttribute(array.slice(), width, normalized);
      found.onUpload(dropShape);
      attributes.set(index, found);
    }
    return found;
  };
  const placeholder = new THREE.MeshBasicMaterial();
  const shapes = list(json, "meshes").map((mesh) =>
    list(mesh, "primitives").map((primitive) => {
      const geometry = new THREE.BufferGeometry();
      const named = (primitive.attributes ?? {}) as Json;
      for (const [name, index] of Object.entries(named)) {
        geometry.setAttribute(ATTRIBUTES[name] ?? name.toLowerCase(), attribute(whole(index)));
      }
      const { min, max } = pick(accessors, named.POSITION) as { min?: number[]; max?: number[] };
      if (primitive.indices !== undefined) {
        const order = attribute(whole(primitive.indices));
        if (order.itemSize !== 1) throw broken();
        geometry.setIndex(order);
      }
      if (min?.length === 3 && max?.length === 3) {
        const box = new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max));
        geometry.boundingBox = box;
        geometry.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
      }
      const material = whole(primitive.material ?? 0);
      if (material >= Math.max(1, materials)) throw broken();
      return { geometry, material };
    }),
  );

  const skinned: { mesh: THREE.SkinnedMesh; skin: unknown }[] = [];
  const made = nodes.map((node): THREE.Object3D => {
    const parts = node.mesh === undefined ? [] : pick(shapes, node.mesh);
    const object = parts.length ? new THREE.Group() : new THREE.Bone();
    for (const { geometry, material } of parts) {
      const mesh =
        node.skin === undefined
          ? new THREE.Mesh(geometry, placeholder)
          : new THREE.SkinnedMesh(geometry, placeholder);
      if (mesh instanceof THREE.SkinnedMesh) skinned.push({ mesh, skin: node.skin });
      mesh.userData.material = material;
      object.add(mesh);
    }
    object.name = typeof node.name === "string" ? node.name : "";
    if (node.extras && typeof node.extras === "object") object.userData = { ...node.extras };
    if (Array.isArray(node.matrix) && node.matrix.length === 16) {
      object.matrix.fromArray(node.matrix as number[]);
      object.matrix.decompose(object.position, object.quaternion, object.scale);
    }
    if (Array.isArray(node.translation)) object.position.fromArray(node.translation as number[]);
    if (Array.isArray(node.rotation)) object.quaternion.fromArray(node.rotation as number[]);
    if (Array.isArray(node.scale)) object.scale.fromArray(node.scale as number[]);
    return object;
  });
  nodes.forEach((node, i) => {
    const parent = pick(made, i);
    for (const child of Array.isArray(node.children) ? node.children : []) {
      const object = pick(made, child);
      if (object.parent) throw broken();
      for (let up: THREE.Object3D | null = parent; up; up = up.parent) {
        if (up === object) throw broken();
      }
      parent.add(object);
    }
  });
  const roots = pick(list(json, "scenes"), json.scene ?? 0).nodes;
  for (const root of Array.isArray(roots) ? roots : []) scene.add(pick(made, root));

  const skins = list(json, "skins").map((skin) => {
    const bones = (Array.isArray(skin.joints) ? skin.joints : []).map((j) => pick(made, j));
    const inverse = numbers(skin.inverseBindMatrices).array;
    if (inverse.length < bones.length * 16) throw broken();
    return new THREE.Skeleton(
      bones as THREE.Bone[],
      bones.map((_, i) => new THREE.Matrix4().fromArray(inverse, i * 16)),
    );
  });
  for (const { mesh, skin } of skinned) mesh.bind(pick(skins, skin), new THREE.Matrix4());

  const curves = new Map<number, Float32Array<ArrayBuffer>>();
  const curve = (index: number) => {
    let found = curves.get(index);
    if (!found) {
      const { array } = numbers(index);
      if (!(array instanceof Float32Array)) throw broken();
      found = array.slice();
      curves.set(index, found);
    }
    return found;
  };
  const animations = list(json, "animations").map((clip) => {
    const samplers = list(clip, "samplers");
    const tracks = list(clip, "channels").flatMap((channel) => {
      const target = (channel.target ?? {}) as Json;
      const path = TRACKS[target.path as string];
      if (!path) return [];
      const sampler = pick(samplers, channel.sampler);
      const times = curve(whole(sampler.input));
      const values = curve(whole(sampler.output));
      const name = `${pick(made, target.node).uuid}.${path}`;
      const turn = path === "quaternion";
      if (!times.length || values.length !== times.length * (turn ? 4 : 3)) throw broken();
      return turn
        ? new THREE.QuaternionKeyframeTrack(name, times, values)
        : new THREE.VectorKeyframeTrack(name, times, values);
    });
    return new THREE.AnimationClip(String(clip.name ?? ""), -1, tracks);
  });
  return { scene, animations };
}

const BLOCK = { bc1: 8, bc2: 16, bc3: 16, bc4: 8, bc5: 16, bc6h: 16, bc7: 16 } as const;
const COMPRESSED = {
  bc1: THREE.RGBA_S3TC_DXT1_Format,
  bc2: THREE.RGBA_S3TC_DXT3_Format,
  bc3: THREE.RGBA_S3TC_DXT5_Format,
  bc4: THREE.RED_RGTC1_Format,
  bc5: THREE.RED_GREEN_RGTC2_Format,
  bc6h: THREE.RGB_BPTC_UNSIGNED_Format,
  bc7: THREE.RGBA_BPTC_Format,
} as const;

type View = (index: number) => Uint8Array;

/** The pack already holds every size, so nothing is made on the graphics card. */
function setUp(texture: THREE.Texture, levels: number) {
  texture.flipY = false;
  texture.generateMipmaps = false;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = levels > 1 ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  texture.needsUpdate = true;
}

function light(data: Uint8Array): Uint32Array<ArrayBuffer> {
  const at = data.byteOffset % 4 === 0 ? data : data.slice();
  return new Uint32Array(at.buffer as ArrayBuffer, at.byteOffset, at.length >> 2);
}

/** Unpacked pictures take four times the room, so the largest sizes are left out. */
function unpackable(info: TextureInfo): TextureInfo {
  if (info.format !== "bc7") return info;
  let { width, height, mips } = info;
  while (Math.max(width, height) > 1024 && Array.isArray(mips) && mips.length > 1) {
    width = Math.max(1, width >> 1);
    height = Math.max(1, height >> 1);
    mips = mips.slice(1);
  }
  return { ...info, width, height, mips };
}

const STRIP = 32;
type Level = { width: number; height: number; data: Uint8Array | Uint16Array };

/** The picture to come, with the work that is left in its `userData`. */
function emptyPicture(info: TextureInfo, view: View): THREE.DataTexture {
  const { format, width, height } = info;
  const light = format === "bc6h";
  // Baked light is smooth, and in full size it would take 40 MB.
  const half = light && info.mips.length === 1 && Math.max(width, height) > 1024;
  const size = BLOCK[format as keyof typeof BLOCK];
  const sources = info.mips.map((mip, level) => {
    const w = Math.max(1, width >> level);
    const h = Math.max(1, height >> level);
    const row = Math.ceil(w / 4) * size;
    const data = view(mip).subarray(0, Math.ceil(h / 4) * row);
    if (data.length < Math.ceil(h / 4) * row) throw broken();
    return { w, h, row, data };
  });
  const read = (data: Uint8Array, w: number, h: number) =>
    light
      ? decodeBc6h(data, w, h, half)
      : format === "bc7"
        ? decodeBc7(data, w, h)
        : decodeRgtc(data, w, h, format === "bc4" ? 1 : 2);
  const [wide, high] = half ? [width >> 1, height >> 1] : [width, height];
  const type = light ? THREE.HalfFloatType : THREE.UnsignedByteType;
  const texture = new THREE.DataTexture(null, wide, high, THREE.RGBAFormat, type);
  texture.userData.unpack = (function* () {
    const levels: Level[] = [];
    for (const { w, h, row, data } of sources) {
      const [across, down] = half ? [w >> 1, h >> 1] : [w, h];
      const all = new (light ? Uint16Array : Uint8Array)(across * down * 4);
      for (let y = 0; y < h; y += STRIP) {
        const part = data.subarray((y / 4) * row, ((y + STRIP) / 4) * row);
        const at = (half ? y >> 1 : y) * across * 4;
        all.set(read(part, w, Math.min(STRIP, h - y)).subarray(0, all.length - at), at);
        yield;
      }
      levels.push({ width: across, height: down, data: all });
    }
    texture.image.data = (levels[0]?.data ?? null) as typeof texture.image.data;
    if (levels.length > 1) texture.mipmaps = levels as unknown as THREE.Texture["mipmaps"];
    texture.needsUpdate = true;
  })();
  setUp(texture, info.mips.length);
  texture.onUpdate = dropPicture;
  return texture;
}

/** Fills a picture that `bptc: false` left empty, a small piece at each step. */
export function* unpack(texture: THREE.Texture): Generator<void> {
  const work = texture.userData.unpack as Generator<void> | undefined;
  if (!work) return;
  yield* work;
  delete texture.userData.unpack;
}

function makeTexture(info: TextureInfo, view: View, bptc: boolean): THREE.Texture {
  const { format, width, height } = info;
  if (!(width > 0 && height > 0 && width <= 16384 && height <= 16384)) throw broken();
  if (!Array.isArray(info.mips) || !info.mips.length || info.mips.length > 16) throw broken();
  const block = BLOCK[format as keyof typeof BLOCK];
  // The graphics card takes compressed pictures only in whole blocks of four.
  const readable = block !== undefined && (bptc || /^bc[123]$/.test(format));
  const packed = readable && width % 4 === 0 && height % 4 === 0;
  if (block && !packed && /^bc[4-7]h?$/.test(format)) {
    const texture = emptyPicture(info, view);
    if (bptc) for (const _ of unpack(texture));
    return texture;
  }
  const mipmaps = info.mips.map((mip, level) => {
    const w = Math.max(1, width >> level);
    const h = Math.max(1, height >> level);
    const need = block ? Math.ceil(w / 4) * Math.ceil(h / 4) * block : w * h * 4;
    const data = view(mip).subarray(0, need);
    if (data.length < need) throw broken();
    if (format === "rgb9e5") return { width: w, height: h, data: light(data) };
    const plain = packed || !block;
    if (plain) return { width: w, height: h, data };
    return {
      width: w,
      height: h,
      data: decodeBlocks(data, w, h, format as "bc1" | "bc2" | "bc3"),
    };
  });
  const first = mipmaps[0]?.data as Uint8Array<ArrayBuffer>;
  let texture: THREE.Texture;
  if (packed) {
    const levels = mipmaps as THREE.CompressedTextureMipmap[];
    const kind = COMPRESSED[format as keyof typeof COMPRESSED];
    texture = new THREE.CompressedTexture(levels, width, height, kind);
  } else if (format === "rgb9e5") {
    const kind = THREE.UnsignedInt5999Type;
    texture = new THREE.DataTexture(first, width, height, THREE.RGBFormat, kind);
  } else {
    texture = new THREE.DataTexture(first, width, height);
  }
  if (!packed && mipmaps.length > 1) texture.mipmaps = mipmaps as THREE.Texture["mipmaps"];
  setUp(texture, mipmaps.length);
  texture.onUpdate = dropPicture;
  return texture;
}

function makeCube(size: number, faces: number[][], view: View): THREE.CubeTexture {
  const levels = faces[0]?.length ?? 0;
  if (!(size > 0 && size <= 1024) || faces.length !== 6 || !levels || levels > 11) throw broken();
  const level = (at: number) =>
    faces.map((mips) => {
      const side = Math.max(1, size >> at);
      const data = view(whole(mips[at]));
      if (data.length < side * side * 4) throw broken();
      const pixels = light(data.subarray(0, side * side * 4)) as unknown as Uint8Array<ArrayBuffer>;
      return new THREE.DataTexture(pixels, side, side);
    });
  const texture = new THREE.CubeTexture(level(0));
  texture.format = THREE.RGBFormat;
  texture.type = THREE.UnsignedInt5999Type;
  const smaller = Array.from({ length: levels - 1 }, (_, i) => ({ image: level(i + 1) }));
  texture.mipmaps = smaller as unknown as THREE.CubeTexture["mipmaps"];
  setUp(texture, levels);
  texture.onUpdate = dropCube;
  return texture;
}

/** Plain pixels from a compressed picture, for sizes and canvases that cannot take blocks. */
export function decodeBlocks(
  data: Uint8Array,
  width: number,
  height: number,
  format: "bc1" | "bc2" | "bc3",
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(width * height * 4);
  const size = BLOCK[format];
  const colors = new Uint8Array(16);
  const alphas = new Uint8Array(8);
  const across = Math.ceil(width / 4);
  const byte = (n: number) => data[n] ?? 0;
  const spread = (slot: number, v: number) => {
    colors[slot] = ((v >> 11) * 527 + 23) >> 6;
    colors[slot + 1] = (((v >> 5) & 63) * 259 + 33) >> 6;
    colors[slot + 2] = ((v & 31) * 527 + 23) >> 6;
    colors[slot + 3] = 255;
  };
  for (let i = 0; (i + 1) * size <= data.length; i++) {
    const at = i * size;
    const c = at + size - 8;
    const a = byte(c) | (byte(c + 1) << 8);
    const b = byte(c + 2) | (byte(c + 3) << 8);
    spread(0, a);
    spread(4, b);
    const four = format !== "bc1" || a > b;
    for (let k = 0; k < 3; k++) {
      const p = colors[k] ?? 0;
      const q = colors[4 + k] ?? 0;
      colors[8 + k] = four ? (2 * p + q) / 3 : (p + q) / 2;
      colors[12 + k] = four ? (p + 2 * q) / 3 : 0;
    }
    colors[11] = 255;
    colors[15] = four ? 255 : 0;
    const first = byte(at);
    const last = byte(at + 1);
    const steps = first > last ? 7 : 5;
    alphas[0] = first;
    alphas[1] = last;
    for (let k = 1; k < steps; k++) alphas[k + 1] = ((steps - k) * first + k * last) / steps;
    if (steps === 5) {
      alphas[6] = 0;
      alphas[7] = 255;
    }
    for (let p = 0; p < 16; p++) {
      const x = (i % across) * 4 + (p % 4);
      const y = Math.floor(i / across) * 4 + (p >> 2);
      if (x >= width || y >= height) continue;
      const to = (y * width + x) * 4;
      const color = ((byte(c + 4 + (p >> 2)) >> ((p % 4) * 2)) & 3) * 4;
      for (let k = 0; k < 4; k++) out[to + k] = colors[color + k] ?? 0;
      if (format === "bc2") {
        out[to + 3] = ((byte(at + (p >> 1)) >> ((p % 2) * 4)) & 15) * 17;
      } else if (format === "bc3") {
        const bit = p * 3;
        const pair = byte(at + 2 + (bit >> 3)) | (byte(at + 3 + (bit >> 3)) << 8);
        out[to + 3] = alphas[(pair >> (bit & 7)) & 7] ?? 0;
      }
    }
  }
  return out;
}
