import type { DecodedSourceModel, ModInspectInventory } from "./bridge";

export type Tf2ViewmodelPreset = {
  id: string;
  classLabel: string;
  weaponLabel: string;
  modelPath: string;
};

/**
 * Curated stock TF2 first-person viewmodels (`v_models`) across all nine
 * classes. Each carries both hands/sleeves and the weapon in one MDL with RED
 * and BLU skin families.
 */
export const TF2_VIEWMODEL_PRESETS: readonly Tf2ViewmodelPreset[] = [
  {
    id: "soldier-rl",
    classLabel: "Soldier",
    weaponLabel: "Rocket Launcher",
    modelPath: "models/weapons/v_models/v_rocketlauncher_soldier.mdl",
  },
  {
    id: "soldier-shotgun",
    classLabel: "Soldier",
    weaponLabel: "Shotgun",
    modelPath: "models/weapons/v_models/v_shotgun_soldier.mdl",
  },
  {
    id: "soldier-shovel",
    classLabel: "Soldier",
    weaponLabel: "Shovel",
    modelPath: "models/weapons/v_models/v_shovel_soldier.mdl",
  },
  {
    id: "scout-scattergun",
    classLabel: "Scout",
    weaponLabel: "Scattergun",
    modelPath: "models/weapons/v_models/v_scattergun_scout.mdl",
  },
  {
    id: "scout-pistol",
    classLabel: "Scout",
    weaponLabel: "Pistol",
    modelPath: "models/weapons/v_models/v_pistol_scout.mdl",
  },
  {
    id: "scout-bat",
    classLabel: "Scout",
    weaponLabel: "Bat",
    modelPath: "models/weapons/v_models/v_bat_scout.mdl",
  },
  {
    id: "pyro-shotgun",
    classLabel: "Pyro",
    weaponLabel: "Shotgun",
    modelPath: "models/weapons/v_models/v_shotgun_pyro.mdl",
  },
  {
    id: "pyro-axe",
    classLabel: "Pyro",
    weaponLabel: "Fire Axe",
    modelPath: "models/weapons/v_models/v_fireaxe_pyro.mdl",
  },
  {
    id: "demo-gl",
    classLabel: "Demoman",
    weaponLabel: "Grenade Launcher",
    modelPath: "models/weapons/v_models/v_grenadelauncher_demo.mdl",
  },
  {
    id: "demo-sticky",
    classLabel: "Demoman",
    weaponLabel: "Stickybomb Launcher",
    modelPath: "models/weapons/v_models/v_stickybomb_launcher_demo.mdl",
  },
  {
    id: "demo-bottle",
    classLabel: "Demoman",
    weaponLabel: "Bottle",
    modelPath: "models/weapons/v_models/v_bottle_demoman.mdl",
  },
  {
    id: "heavy-minigun",
    classLabel: "Heavy",
    weaponLabel: "Minigun",
    modelPath: "models/weapons/v_models/v_minigun_heavy.mdl",
  },
  {
    id: "heavy-fists",
    classLabel: "Heavy",
    weaponLabel: "Fists",
    modelPath: "models/weapons/v_models/v_fist_heavy.mdl",
  },
  {
    id: "engie-wrench",
    classLabel: "Engineer",
    weaponLabel: "Wrench",
    modelPath: "models/weapons/v_models/v_wrench_engineer.mdl",
  },
  {
    id: "engie-shotgun",
    classLabel: "Engineer",
    weaponLabel: "Shotgun",
    modelPath: "models/weapons/v_models/v_shotgun_engineer.mdl",
  },
  {
    id: "medic-medigun",
    classLabel: "Medic",
    weaponLabel: "Medi Gun",
    modelPath: "models/weapons/v_models/v_medigun_medic.mdl",
  },
  {
    id: "medic-syringe",
    classLabel: "Medic",
    weaponLabel: "Syringe Gun",
    modelPath: "models/weapons/v_models/v_syringegun_medic.mdl",
  },
  {
    id: "sniper-rifle",
    classLabel: "Sniper",
    weaponLabel: "Sniper Rifle",
    modelPath: "models/weapons/v_models/v_sniperrifle_sniper.mdl",
  },
  {
    id: "sniper-smg",
    classLabel: "Sniper",
    weaponLabel: "SMG",
    modelPath: "models/weapons/v_models/v_smg_sniper.mdl",
  },
  {
    id: "spy-knife",
    classLabel: "Spy",
    weaponLabel: "Knife",
    modelPath: "models/weapons/v_models/v_knife_spy.mdl",
  },
  {
    id: "spy-revolver",
    classLabel: "Spy",
    weaponLabel: "Revolver",
    modelPath: "models/weapons/v_models/v_revolver_spy.mdl",
  },
];

export function decodeBase64Bytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function decodeFloat32Base64(b64: string): Float32Array {
  const bytes = decodeBase64Bytes(b64);
  return new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 4));
}

export function decodeUint32Base64(b64: string): Uint32Array {
  const bytes = decodeBase64Bytes(b64);
  return new Uint32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 4));
}

export function encodeBytesBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export type ModelFraming = {
  center: [number, number, number];
  radius: number;
  distance: number;
};

export function computeModelFraming(
  boundsMin: [number, number, number],
  boundsMax: [number, number, number],
  fovDeg = 45,
): ModelFraming {
  const cx = (boundsMin[0] + boundsMax[0]) * 0.5;
  const cy = (boundsMin[1] + boundsMax[1]) * 0.5;
  const cz = (boundsMin[2] + boundsMax[2]) * 0.5;
  const dx = Math.max(0.01, boundsMax[0] - boundsMin[0]);
  const dy = Math.max(0.01, boundsMax[1] - boundsMin[1]);
  const dz = Math.max(0.01, boundsMax[2] - boundsMin[2]);
  const radius = Math.max(0.1, Math.hypot(dx, dy, dz) * 0.5);
  const halfRad = (Math.max(15, Math.min(120, fovDeg)) * Math.PI) / 360;
  const distance = (radius / Math.sin(halfRad)) * 1.18;
  return { center: [cx, cy, cz], radius, distance };
}

export function skinFamilyLabel(index: number, total: number): string {
  if (total >= 2) {
    if (index === 0) return "RED";
    if (index === 1) return "BLU";
  }
  return `Skin ${index + 1}`;
}

/**
 * Render an RGBA8 buffer (from a decoded VTF) into a PNG data URL for 2D
 * preview tiles. Returns `null` when canvas 2D is unavailable.
 */
export function rgbaBase64ToDataUrl(width: number, height: number, rgbaB64: string): string | null {
  if (typeof document === "undefined" || width <= 0 || height <= 0) return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const bytes = decodeBase64Bytes(rgbaB64);
  if (bytes.length < width * height * 4) return null;
  const image = ctx.createImageData(width, height);
  image.data.set(bytes.subarray(0, width * height * 4));
  ctx.putImageData(image, 0, 0);
  return canvas.toDataURL("image/png");
}

function buildBoxGeometry(
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
  baseVertex: number,
) {
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;
  const faces: { n: [number, number, number]; corners: [number, number, number][] }[] = [
    {
      n: [0, 0, 1],
      corners: [
        [-hx, -hy, hz],
        [hx, -hy, hz],
        [hx, hy, hz],
        [-hx, hy, hz],
      ],
    },
    {
      n: [0, 0, -1],
      corners: [
        [hx, -hy, -hz],
        [-hx, -hy, -hz],
        [-hx, hy, -hz],
        [hx, hy, -hz],
      ],
    },
    {
      n: [1, 0, 0],
      corners: [
        [hx, -hy, hz],
        [hx, -hy, -hz],
        [hx, hy, -hz],
        [hx, hy, hz],
      ],
    },
    {
      n: [-1, 0, 0],
      corners: [
        [-hx, -hy, -hz],
        [-hx, -hy, hz],
        [-hx, hy, hz],
        [-hx, hy, -hz],
      ],
    },
    {
      n: [0, 1, 0],
      corners: [
        [-hx, hy, hz],
        [hx, hy, hz],
        [hx, hy, -hz],
        [-hx, hy, -hz],
      ],
    },
    {
      n: [0, -1, 0],
      corners: [
        [-hx, -hy, -hz],
        [hx, -hy, -hz],
        [hx, -hy, hz],
        [-hx, -hy, hz],
      ],
    },
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let v = baseVertex;
  for (const face of faces) {
    const faceUvs: [number, number][] = [
      [0, 1],
      [1, 1],
      [1, 0],
      [0, 0],
    ];
    for (let i = 0; i < 4; i += 1) {
      const c = face.corners[i];
      positions.push(cx + c[0], cy + c[1], cz + c[2]);
      normals.push(face.n[0], face.n[1], face.n[2]);
      uvs.push(faceUvs[i][0], faceUvs[i][1]);
    }
    indices.push(v, v + 1, v + 2, v, v + 2, v + 3);
    v += 4;
  }
  return { positions, normals, uvs, indices, nextVertex: v };
}

/**
 * Deterministic procedural preview mesh for `?preview=` browser dev mode so the
 * 3D viewer and Mod Inspector can be exercised without a Tauri backend.
 */
export function buildPreviewSourceModel(
  modelPath: string,
  variant: "stock" | "mod" = "stock",
): DecodedSourceModel {
  const barrel = buildBoxGeometry(0, 1.8, 0, 4.2, 4.2, 22, 0);
  const muzzle = buildBoxGeometry(0, 1.8, 11.4, 5.2, 5.2, 2.2, barrel.nextVertex);
  const hand = buildBoxGeometry(-0.4, -2.0, -3.5, 3.4, 4.6, 4.8, muzzle.nextVertex);

  const positions = new Float32Array([...barrel.positions, ...muzzle.positions, ...hand.positions]);
  const normals = new Float32Array([...barrel.normals, ...muzzle.normals, ...hand.normals]);
  const uvs = new Float32Array([...barrel.uvs, ...muzzle.uvs, ...hand.uvs]);
  const weaponIndices = [...barrel.indices, ...muzzle.indices];
  const indices = new Uint32Array([...weaponIndices, ...hand.indices]);

  const makeSolidTex = (r: number, g: number, b: number) => {
    const rgba = new Uint8Array(16 * 16 * 4);
    for (let y = 0; y < 16; y += 1) {
      for (let x = 0; x < 16; x += 1) {
        const stripe = (x + y) % 4 === 0 ? 1.08 : 0.94;
        const i = (y * 16 + x) * 4;
        rgba[i] = Math.min(255, Math.round(r * stripe));
        rgba[i + 1] = Math.min(255, Math.round(g * stripe));
        rgba[i + 2] = Math.min(255, Math.round(b * stripe));
        rgba[i + 3] = 255;
      }
    }
    return encodeBytesBase64(rgba);
  };

  return {
    modelPath,
    name: modelPath.split("/").pop() ?? "preview.mdl",
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
    boundsMin: [-2.6, -4.3, -11.0],
    boundsMax: [2.6, 4.4, 12.5],
    positionsB64: encodeBytesBase64(new Uint8Array(positions.buffer)),
    normalsB64: encodeBytesBase64(new Uint8Array(normals.buffer)),
    uvsB64: encodeBytesBase64(new Uint8Array(uvs.buffer)),
    indicesB64: encodeBytesBase64(new Uint8Array(indices.buffer)),
    skinFamilies: [
      [0, 2],
      [1, 3],
    ],
    submeshes: [
      {
        bodypart: "weapon",
        materialSlot: 0,
        indexOffset: 0,
        indexCount: weaponIndices.length,
        isHand: false,
      },
      {
        bodypart: "hands",
        materialSlot: 1,
        indexOffset: weaponIndices.length,
        indexCount: hand.indices.length,
        isHand: true,
      },
    ],
    materials: [
      {
        name: variant === "mod" ? "custom_launcher_red" : "v_rocketlauncher_red",
        width: 16,
        height: 16,
        rgbaB64: variant === "mod" ? makeSolidTex(218, 134, 56) : makeSolidTex(134, 124, 114),
        color: [1, 1, 1],
        alphaTest: false,
        translucent: false,
        doubleSided: false,
      },
      {
        name: variant === "mod" ? "custom_launcher_blu" : "v_rocketlauncher_blu",
        width: 16,
        height: 16,
        rgbaB64: variant === "mod" ? makeSolidTex(84, 152, 214) : makeSolidTex(110, 126, 140),
        color: [1, 1, 1],
        alphaTest: false,
        translucent: false,
        doubleSided: false,
      },
      {
        name: "soldier_sleeves_red",
        width: 16,
        height: 16,
        rgbaB64: makeSolidTex(166, 66, 56),
        color: [1, 1, 1],
        alphaTest: false,
        translucent: false,
        doubleSided: false,
      },
      {
        name: "soldier_sleeves_blu",
        width: 16,
        height: 16,
        rgbaB64: makeSolidTex(68, 108, 154),
        color: [1, 1, 1],
        alphaTest: false,
        translucent: false,
        doubleSided: false,
      },
    ],
  };
}

export function buildPreviewModInventory(
  modId: string,
  modName: string,
  pack: string,
): ModInspectInventory {
  return {
    modId,
    modName,
    pack,
    models: [
      {
        path: "models/weapons/c_models/c_rocketlauncher/c_rocketlauncher.mdl",
        label: "c rocketlauncher",
        hasStockCounterpart: true,
      },
      {
        path: "models/weapons/v_models/v_rocketlauncher_soldier.mdl",
        label: "v rocketlauncher soldier",
        hasStockCounterpart: true,
      },
    ],
    textures: [
      {
        path: "materials/models/weapons/c_models/c_rocketlauncher/c_rocketlauncher.vtf",
        label: "c rocketlauncher",
        bytes: 174_912,
      },
    ],
    sounds: [
      {
        path: "sound/weapons/rocket_shoot.wav",
        label: "rocket shoot",
        bytes: 42_180,
      },
    ],
    truncated: false,
  };
}
