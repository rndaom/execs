/**
 * Plain shapes in the scene's own file format, so the preview has a team, a
 * place and a weapon without a copy of the game. Metres, Y up, facing +Z.
 */
type Vec3 = [number, number, number];
type Box = { at: Vec3; size: Vec3; color: number; bone?: number };
type Bone = { name: string; at: Vec3; parent?: number };
type Clip = {
  name: string;
  bone: number;
  seconds: number;
  turns: [number, number, number, number][];
};
type Shape = { node: string; boxes: Box[] };

const SIDES: [Vec3, Vec3, Vec3][] = [
  [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  [
    [-1, 0, 0],
    [0, 0, 1],
    [0, 1, 0],
  ],
  [
    [0, 1, 0],
    [0, 0, 1],
    [1, 0, 0],
  ],
  [
    [0, -1, 0],
    [1, 0, 0],
    [0, 0, 1],
  ],
  [
    [0, 0, 1],
    [1, 0, 0],
    [0, 1, 0],
  ],
  [
    [0, 0, -1],
    [0, 1, 0],
    [1, 0, 0],
  ],
];

function writePack(
  shapes: Shape[],
  bones: Bone[],
  clips: Clip[],
  extras: Record<string, unknown>,
): ArrayBuffer {
  const parts: Uint8Array[] = [];
  const bufferViews: object[] = [];
  const accessors: object[] = [];
  let length = 0;
  const store = (
    data: Float32Array | Uint16Array | Uint8Array,
    componentType: number,
    type: string,
    width: number,
    more: object = {},
  ) => {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.length });
    parts.push(bytes);
    length += bytes.length;
    const pad = (4 - (length % 4)) % 4;
    parts.push(new Uint8Array(pad));
    length += pad;
    accessors.push({
      bufferView: bufferViews.length - 1,
      componentType,
      type,
      count: data.length / width,
      ...more,
    });
    return accessors.length - 1;
  };

  const colors: number[] = [];
  const skinned = bones.length > 0;
  const meshes = shapes.map(({ boxes }) => ({
    primitives: boxes.map(({ at, size, color, bone = 0 }) => {
      const position: number[] = [];
      const normal: number[] = [];
      const index: number[] = [];
      for (const [n, u, v] of SIDES) {
        const first = position.length / 3;
        for (const [a, b] of [
          [-1, -1],
          [1, -1],
          [1, 1],
          [-1, 1],
        ] as const) {
          for (const axis of [0, 1, 2] as const) {
            position.push(at[axis] + ((n[axis] + a * u[axis] + b * v[axis]) * size[axis]) / 2);
            normal.push(n[axis]);
          }
        }
        index.push(first, first + 1, first + 2, first, first + 2, first + 3);
      }
      const count = position.length / 3;
      const half = size.map((side) => side / 2);
      if (!colors.includes(color)) colors.push(color);
      const attributes: Record<string, number> = {
        POSITION: store(new Float32Array(position), 5126, "VEC3", 3, {
          min: at.map((v, i) => v - (half[i] ?? 0)),
          max: at.map((v, i) => v + (half[i] ?? 0)),
        }),
        NORMAL: store(new Float32Array(normal), 5126, "VEC3", 3),
        TEXCOORD_0: store(new Float32Array(count * 2), 5126, "VEC2", 2),
      };
      if (skinned) {
        const joints = new Uint8Array(count * 4);
        const weights = new Float32Array(count * 4);
        for (let i = 0; i < count; i++) {
          joints[i * 4] = bone;
          weights[i * 4] = 1;
        }
        attributes.JOINTS_0 = store(joints, 5121, "VEC4", 4);
        attributes.WEIGHTS_0 = store(weights, 5126, "VEC4", 4);
      } else {
        attributes.COLOR_0 = store(
          new Float32Array(count * 4).map((_, i) => (i % 4 === 3 ? 1 : 0.55)),
          5126,
          "VEC4",
          4,
        );
      }
      return {
        attributes,
        indices: store(new Uint16Array(index), 5123, "SCALAR", 1),
        material: colors.indexOf(color),
      };
    }),
  }));

  const inverse = new Float32Array(bones.length * 16);
  bones.forEach(({ at }, i) => {
    inverse.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -at[0], -at[1], -at[2], 1], i * 16);
  });
  const first = shapes.length;
  const childrenOf = (parent: number | undefined) =>
    bones.flatMap((bone, i) => (bone.parent === parent ? [first + i] : []));
  const nodes = [
    ...shapes.map(({ node }, mesh) => ({ name: node, mesh, ...(skinned ? { skin: mesh } : {}) })),
    ...bones.map(({ name, at, parent }, i) => {
      const from = parent === undefined ? [0, 0, 0] : (bones[parent]?.at ?? [0, 0, 0]);
      const children = childrenOf(i);
      return {
        name,
        translation: at.map((v, axis) => v - (from[axis] ?? 0)),
        ...(children.length ? { children } : {}),
      };
    }),
  ];
  // A body leaves out the weapon's bones, which come last: the scene tells them apart by that.
  const skins = skinned
    ? shapes.map(({ boxes }) => ({
        inverseBindMatrices: store(inverse, 5126, "MAT4", 16),
        joints: bones
          .slice(0, Math.max(...boxes.map((box) => box.bone ?? 0)) + 1)
          .map((_, i) => first + i),
      }))
    : [];
  const animations = clips.map(({ name, bone, seconds, turns }) => {
    const times = new Float32Array(turns.map((_, i) => (seconds * i) / (turns.length - 1)));
    const input = store(times, 5126, "SCALAR", 1);
    const output = store(new Float32Array(turns.flat()), 5126, "VEC4", 4);
    return {
      name,
      samplers: [{ input, output }],
      channels: [{ sampler: 0, target: { node: first + bone, path: "rotation" } }],
    };
  });
  const json = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [
      {
        nodes: [...shapes.map((_, i) => i), ...childrenOf(undefined)],
        extras: { ...extras, textures: [] },
      },
    ],
    nodes,
    meshes,
    skins,
    animations,
    materials: colors.map((color) => ({
      name: "plain",
      extras: {
        kind: skinned ? undefined : "vl",
        color: [16, 8, 0].map((shift) => (((color >> shift) & 255) / 255) ** 2.2),
      },
    })),
    accessors,
    bufferViews,
    buffers: [{ byteLength: length }],
  };

  let text = new TextEncoder().encode(JSON.stringify(json));
  if (text.length % 4) {
    const padded = new Uint8Array(text.length + 4 - (text.length % 4)).fill(32);
    padded.set(text);
    text = padded;
  }
  const out = new Uint8Array(28 + text.length + length);
  const at = new DataView(out.buffer);
  const words = [0x46546c67, 2, out.length, text.length, 0x4e4f534a];
  words.forEach((word, i) => {
    at.setUint32(i * 4, word, true);
  });
  out.set(text, 20);
  at.setUint32(20 + text.length, length, true);
  at.setUint32(24 + text.length, 0x004e4942, true);
  let offset = 28 + text.length;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out.buffer;
}

/** Height and width beside an average build. */
const BUILDS: Record<string, [number, number]> = {
  scout: [0.95, 0.8],
  soldier: [1, 1.1],
  pyro: [1, 1.05],
  demoman: [1.02, 1.05],
  heavy: [1.1, 1.5],
  engineer: [0.92, 1.05],
  medic: [1.03, 0.9],
  sniper: [1.05, 0.85],
  spy: [1.03, 0.85],
};
const RED = 0xa8483c;
const CLOTH = 0x5a4a40;
const SKIN = 0xc79a78;
const MODDED = 0x6f8f6a;
const TURN = (angle: number): [number, number, number, number] => [
  0,
  Math.sin(angle / 2),
  0,
  Math.cos(angle / 2),
];

export function standInCharacter(cls: string, item: number | null, modded: boolean): ArrayBuffer {
  const [tall, wide] = BUILDS[cls] ?? [1, 1];
  const y = (v: number) => v * tall;
  const w = 0.42 * wide;
  const length = 0.35 + ((item ?? 0) % 7) * 0.08;
  const bones: Bone[] = [
    { name: "bip_pelvis", at: [0, y(0.95), 0] },
    { name: "bip_spine", at: [0, y(1.1), 0], parent: 0 },
    { name: "bip_head", at: [0, y(1.6), 0], parent: 1 },
    { name: "weapon_bone", at: [-w * 0.75, y(1.05), 0.3], parent: 1 },
  ];
  const shirt = modded ? MODDED : RED;
  return writePack(
    [
      {
        node: "body",
        boxes: [
          { at: [-w * 0.27, y(0.45), 0], size: [w * 0.4, y(0.9), 0.2], color: CLOTH, bone: 0 },
          { at: [w * 0.27, y(0.45), 0], size: [w * 0.4, y(0.9), 0.2], color: CLOTH, bone: 0 },
          { at: [0, y(1.18), 0], size: [w, y(0.56), 0.28 * wide], color: shirt, bone: 1 },
          { at: [0, y(1.63), 0], size: [0.2, y(0.26), 0.22], color: SKIN, bone: 2 },
          { at: [-w * 0.65, y(1.2), 0.12], size: [0.12, 0.12, 0.42], color: shirt, bone: 1 },
          { at: [w * 0.65, y(1.2), 0.12], size: [0.12, 0.12, 0.42], color: shirt, bone: 1 },
        ],
      },
      {
        node: "weapon",
        boxes: [
          { at: [-w * 0.65, y(1.12), 0.4], size: [0.08, 0.12, length], color: 0x8a8580, bone: 3 },
        ],
      },
    ],
    bones,
    [
      { name: "idle", bone: 1, seconds: 4, turns: [TURN(-0.05), TURN(0.05), TURN(-0.05)] },
      { name: "stand", bone: 1, seconds: 1, turns: [TURN(0), TURN(0)] },
      { name: "pick", bone: 1, seconds: 0.8, turns: [TURN(0), TURN(-0.5), TURN(0)] },
    ],
    { class: cls, head: "bip_head", feet: [], glows: [] },
  );
}

export function standInHands(cls: string, item: number | null, modded: boolean): ArrayBuffer {
  const length = 0.45 + ((item ?? 0) % 7) * 0.05;
  return writePack(
    [
      {
        node: "body",
        boxes: [
          { at: [-0.2, -0.24, 0.35], size: [0.09, 0.09, 0.5], color: modded ? MODDED : RED },
          { at: [-0.18, -0.2, 0.63], size: [0.08, 0.08, 0.12], color: SKIN },
        ],
      },
      {
        node: "weapon",
        boxes: [{ at: [-0.18, -0.14, 0.7], size: [0.07, 0.1, length], color: 0x8a8580, bone: 1 }],
      },
    ],
    [
      { name: "arms", at: [0, 0, 0] },
      { name: "weapon_bone", at: [-0.18, -0.16, 0.5], parent: 0 },
    ],
    [
      { name: "idle", bone: 0, seconds: 1, turns: [TURN(0), TURN(0)] },
      { name: "draw", bone: 0, seconds: 0.4, turns: [TURN(-0.6), TURN(0)] },
      { name: "fire", bone: 0, seconds: 0.3, turns: [TURN(0), TURN(-0.06), TURN(0)] },
    ],
    { class: cls },
  );
}

export function standInPlace(): ArrayBuffer {
  const line = Object.keys(BUILDS);
  const boxes: Box[] = [
    { at: [0, -0.1, 0], size: [40, 0.2, 40], color: 0x9a8062 },
    { at: [0, 2.5, -6], size: [30, 5, 0.4], color: 0x7d5a44 },
    { at: [-6, 1, -3.5], size: [2, 2, 2], color: 0x8a6d4c },
    { at: [6.5, 0.6, -3], size: [1.2, 1.2, 1.2], color: 0x8a6d4c },
  ];
  return writePack([{ node: "world", boxes }], [], [], {
    meta: {
      kind: "yard",
      exposure: 1.3,
      lineup: { pos: [0, 1.5, 10.5], target: [0, 1.15, 0], fov: 30 },
      spots: line.map((cls, i) => ({
        class: cls,
        pos: [(i - 4) * 1.05, 0, -Math.abs(i - 4) * 0.12],
        yaw: 0,
      })),
      eye: { pos: [0, 1.7, 7], target: [0, 1.5, 0], fov: 50 },
      eyeSpots: [
        { class: "soldier", pos: [-2, 0, 0], yaw: 0.4 },
        { class: "heavy", pos: [2.4, 0, -1], yaw: -0.4 },
      ],
      sun: { dir: [0.4, 0.8, 0.6], color: [1, 0.92, 0.8] },
    },
  });
}
