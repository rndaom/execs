import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { decodeBlocks, readPack } from "./pack";

type Json = Record<string, unknown>;

/** Writes a small binary glTF from views and a JSON part. */
function build(json: Json, parts: ArrayBufferView[]): Uint8Array {
  const views: Json[] = [];
  const bodies: Uint8Array[] = [];
  let at = 0;
  for (const part of parts) {
    const bytes = new Uint8Array(part.buffer, part.byteOffset, part.byteLength);
    views.push({ buffer: 0, byteOffset: at, byteLength: bytes.length });
    const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4);
    padded.set(bytes);
    bodies.push(padded);
    at += padded.length;
  }
  let text = JSON.stringify({ asset: { version: "2.0" }, bufferViews: views, ...json });
  while (text.length % 4) text += " ";
  const head = new TextEncoder().encode(text);
  const out = new Uint8Array(28 + head.length + at);
  const put = new DataView(out.buffer);
  put.setUint32(0, 0x46546c67, true);
  put.setUint32(4, 2, true);
  put.setUint32(8, out.length, true);
  put.setUint32(12, head.length, true);
  put.setUint32(16, 0x4e4f534a, true);
  out.set(head, 20);
  put.setUint32(20 + head.length, at, true);
  put.setUint32(24 + head.length, 0x004e4942, true);
  let to = 28 + head.length;
  for (const body of bodies) {
    out.set(body, to);
    to += body.length;
  }
  return out;
}

const identity = new THREE.Matrix4().toArray();
const triangle = () =>
  build(
    {
      scene: 0,
      scenes: [
        {
          nodes: [0, 1],
          extras: {
            head: "bone",
            textures: [
              { format: "bc1", width: 4, height: 4, mips: [5], clamp: [true, false] },
              { format: "rgb9e5", width: 1, height: 2, mips: [6] },
              { format: "rgba8", width: 1, height: 2, mips: [6] },
              { format: "bc1", width: 2, height: 2, mips: [5] },
            ],
          },
        },
      ],
      nodes: [
        { name: "bone", translation: [0, 1, 0], extras: { tag: "grass" } },
        { name: "weapon", mesh: 0, skin: 0 },
      ],
      skins: [{ joints: [0], inverseBindMatrices: 3 }],
      meshes: [
        {
          primitives: [
            { attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2, _FACE: 0 }, material: 0 },
          ],
        },
      ],
      materials: [{ name: "steel", doubleSided: true, extras: { map: 0 } }],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          type: "VEC3",
          count: 3,
          min: [0, 0, 0],
          max: [1, 1, 0],
        },
        { bufferView: 1, componentType: 5121, type: "VEC4", count: 3 },
        { bufferView: 2, componentType: 5126, type: "VEC4", count: 3 },
        { bufferView: 3, componentType: 5126, type: "MAT4", count: 1 },
        { bufferView: 4, componentType: 5126, type: "SCALAR", count: 2 },
        { bufferView: 7, componentType: 5126, type: "VEC3", count: 2 },
      ],
      animations: [
        {
          name: "idle",
          samplers: [{ input: 4, output: 5 }],
          channels: [{ sampler: 0, target: { node: 0, path: "translation" } }],
        },
      ],
    },
    [
      new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      new Uint8Array(12),
      new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
      new Float32Array(identity),
      new Float32Array([0, 1]),
      new Uint8Array([0x00, 0xf8, 0xe0, 0x07, 0b11100100, 0, 0, 0]),
      new Uint32Array([0x80402010, 0x12345678]),
      new Float32Array([0, 1, 0, 0, 2, 0]),
    ],
  );

describe("readPack", () => {
  it("reads shapes, skeletons, clips and extras", () => {
    const pack = readPack(triangle());
    expect(pack.extras.head).toBe("bone");
    expect(pack.materials).toEqual([{ name: "steel", doubleSided: true, extras: { map: 0 } }]);
    const bone = pack.gltf.scene.getObjectByName("bone");
    expect(bone?.userData).toEqual({ tag: "grass" });
    const mesh = pack.gltf.scene.getObjectByName("weapon")?.children[0] as THREE.SkinnedMesh;
    expect(mesh.isSkinnedMesh).toBe(true);
    expect(mesh.userData.material).toBe(0);
    expect(mesh.skeleton.bones).toEqual([bone]);
    expect(mesh.geometry.getAttribute("position").count).toBe(3);
    expect(mesh.geometry.hasAttribute("_face")).toBe(true);
    expect(mesh.geometry.boundingSphere?.center.toArray()).toEqual([0.5, 0.5, 0]);
    const [clip] = pack.gltf.animations;
    expect(clip?.name).toBe("idle");
    expect(clip?.duration).toBe(1);
    expect(clip?.tracks[0]?.name).toBe(`${bone?.uuid}.position`);
  });

  it("reads the same from bytes that start off a boundary", () => {
    const bytes = triangle();
    const shifted = new Uint8Array(bytes.length + 1);
    shifted.set(bytes, 1);
    expect(readPack(shifted.subarray(1)).gltf.animations).toHaveLength(1);
  });

  it("keeps compressed pictures compressed and gives the same texture twice", () => {
    const pack = readPack(triangle());
    const texture = pack.texture(0, { srgb: true });
    expect(texture).toBeInstanceOf(THREE.CompressedTexture);
    expect(texture.colorSpace).toBe(THREE.SRGBColorSpace);
    expect([texture.wrapS, texture.wrapT]).toEqual([
      THREE.ClampToEdgeWrapping,
      THREE.RepeatWrapping,
    ]);
    expect(pack.texture(0, { srgb: true })).toBe(texture);
    expect(pack.texture(0, { srgb: false })).not.toBe(texture);
  });

  it("unpacks a compressed picture too small for whole blocks", () => {
    const texture = readPack(triangle()).texture(3, { srgb: true });
    expect(texture).toBeInstanceOf(THREE.DataTexture);
    expect(Array.from((texture.image as { data: Uint8Array }).data.slice(0, 8))).toEqual([
      255, 0, 0, 255, 0, 255, 0, 255,
    ]);
  });

  it("hands over shared-exponent light as linear 32-bit numbers", () => {
    const texture = readPack(triangle()).texture(1, { srgb: false });
    expect(texture.format).toBe(THREE.RGBFormat);
    expect(texture.type).toBe(THREE.UnsignedInt5999Type);
    expect(texture.colorSpace).toBe(THREE.NoColorSpace);
    expect(texture.generateMipmaps).toBe(false);
    expect(texture.flipY).toBe(false);
    const { data } = texture.image as { data: Uint32Array };
    expect(Array.from(data)).toEqual([0x80402010, 0x12345678]);
  });

  it("lets go of a picture once it is on the graphics card", () => {
    const texture = readPack(triangle()).texture(2, { srgb: false });
    texture.onUpdate?.(texture);
    expect((texture.image as { data?: Uint8Array }).data).toBeUndefined();
  });

  it("lets go of a reflection once it is on the graphics card", () => {
    const pack = readPack(triangle());
    const cube = pack.cube(
      1,
      Array.from({ length: 6 }, () => [6]),
    );
    expect(cube.type).toBe(THREE.UnsignedInt5999Type);
    cube.onUpdate?.(cube);
    expect(cube.image).toEqual(Array.from({ length: 6 }, () => ({ width: 1, height: 1 })));
    expect(() => pack.cube(64, [[6]])).toThrow("could not be read");
  });

  it("refuses a pack cut short anywhere", () => {
    const bytes = triangle();
    for (let length = 0; length < bytes.length; length += 3) {
      expect(() => readPack(bytes.slice(0, length))).toThrow("could not be read");
    }
  });

  it("never hangs on or crashes past damaged bytes", () => {
    const bytes = triangle();
    let seed = 7;
    const next = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed;
    };
    for (let round = 0; round < 400; round++) {
      const damaged = bytes.slice();
      for (let k = 0; k < 4; k++) damaged[12 + (next() % (damaged.length - 12))] = next() % 256;
      try {
        const pack = readPack(damaged);
        for (let i = 0; i < 4; i++) pack.texture(i, { srgb: true });
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
      }
    }
  });

  it("refuses bones that hang from each other in a ring", () => {
    const ring = build(
      { scenes: [{ nodes: [0] }], nodes: [{ children: [1] }, { children: [0] }] },
      [],
    );
    expect(() => readPack(ring)).toThrow("could not be read");
  });
});

describe("decodeBlocks", () => {
  it("reads the clear colour of the oldest format", () => {
    const block = new Uint8Array([0, 0, 0xff, 0xff, 0b11111111, 0, 0, 0]);
    expect(Array.from(decodeBlocks(block, 4, 4, "bc1").slice(0, 4))).toEqual([0, 0, 0, 0]);
  });

  it("reads both kinds of separate transparency", () => {
    const color = [0xff, 0xff, 0, 0, 0, 0, 0, 0];
    const steps = new Uint8Array([0xf0, 0, 0, 0, 0, 0, 0, 0, ...color]);
    expect(decodeBlocks(steps, 4, 4, "bc2")[3]).toBe(0);
    expect(decodeBlocks(steps, 4, 4, "bc2")[7]).toBe(255);
    const ramp = new Uint8Array([200, 100, 0b001000, 0, 0, 0, 0, 0, ...color]);
    expect(decodeBlocks(ramp, 4, 4, "bc3")[3]).toBe(200);
    expect(decodeBlocks(ramp, 4, 4, "bc3")[7]).toBe(100);
  });
});
