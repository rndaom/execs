import { readFileSync } from "node:fs";
import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import type { Pack, PackMaterial } from "../scene/pack";
import { Figure } from "./figure";
import { orPlain, Place } from "./place";
import { BACK, lookKey, narrow, rimOf, type Setup, setupKey } from "./stage";
import { EXPOSURE } from "./tone";

const SPOT = { camera: { pos: [0, 1, 5] }, hero: { pos: [0, 0, 0], yaw: 0 } };

/** A pack as `readPack` hands it over, made from shapes and materials. */
function pack(
  extras: Record<string, unknown>,
  parts: { group?: string; material: Record<string, unknown>; color?: boolean }[],
  clips: THREE.AnimationClip[] = [],
) {
  const scene = new THREE.Group();
  const materials: PackMaterial[] = [];
  const textures: THREE.Texture[] = [];
  for (const { group, material, color } of parts) {
    const geometry = new THREE.BoxGeometry();
    if (color) geometry.setAttribute("color", new THREE.BufferAttribute(new Uint8Array(96), 4));
    const mesh = new THREE.Mesh(geometry);
    mesh.userData.material = materials.length;
    materials.push({ name: "", doubleSided: false, extras: material });
    let into: THREE.Object3D = scene;
    if (group) {
      into = scene.getObjectByName(group) ?? new THREE.Group();
      into.name = group;
      scene.add(into);
    }
    into.add(mesh);
  }
  const made: Pack = {
    gltf: { scene, animations: clips },
    extras,
    materials,
    texture: (index) => {
      textures[index] ??= new THREE.Texture();
      return textures[index];
    },
    cube: () => new THREE.CubeTexture(),
    view: () => new Uint8Array(),
  };
  const meshes: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[] = [];
  scene.traverse((o) => {
    if (o instanceof THREE.Mesh) meshes.push(o);
  });
  return { made, meshes, textures };
}

const setup: Setup = {
  view: { at: "hero" },
  hero: "hero_inferno",
  look: { kind: "profile" },
  enemy: "hero_haze",
  place: "midtown",
  rev: 0,
};

describe("what counts as another picture", () => {
  it("ignores the enemy where only one hero stands", () => {
    expect(setupKey({ ...setup, enemy: "hero_lash" })).toBe(setupKey(setup));
    const eye: Setup = { ...setup, view: { at: "eye" } };
    expect(setupKey({ ...eye, enemy: "hero_lash" })).not.toBe(setupKey(eye));
  });

  it("notices other files under the same names", () => {
    expect(setupKey({ ...setup, rev: 1 })).not.toBe(setupKey(setup));
    expect(setupKey({ ...setup, placeRev: "changed" })).not.toBe(setupKey(setup));
    expect(setupKey({ ...setup, look: { kind: "mod", id: "a" } })).not.toBe(setupKey(setup));
  });

  it("does not mind the order mods are tried in", () => {
    const one = lookKey({ kind: "with", on: ["b", "a"], off: [] });
    expect(lookKey({ kind: "with", on: ["a", "b", "a"], off: [] })).toBe(one);
    expect(lookKey({ kind: "with", on: [], off: ["a", "b"] })).not.toBe(one);
  });
});

describe("a narrowed picture", () => {
  it("closes in on the middle of the part beside a panel and keeps heights", () => {
    const cam = new THREE.PerspectiveCamera(70, 1000 / 800, 0.1, 100);
    cam.setViewOffset(1000, 800, -400, 0, 1400, 800);
    cam.updateProjectionMatrix();
    const at = (x: number, y: number) => {
      const p = new THREE.Vector3(x, y, -5).applyMatrix4(cam.projectionMatrix);
      return [((p.x + 1) / 2) * 1400, p.y] as const;
    };
    const [middle, side] = [at(0, 0), at(1, 1)];
    expect(middle[0]).toBeCloseTo(900);
    narrow(cam.projectionMatrix, 0.75, 400 / 1400);
    expect(at(0, 0)[0]).toBeCloseTo(900);
    expect(at(1, 1)[0] - 900).toBeCloseTo((side[0] - 900) * 0.75);
    expect(at(1, 1)[1]).toBeCloseTo(side[1]);
  });
});

it("gives light edges the colour of what is behind, as bright in the dark", () => {
  const viewer = new THREE.Vector3(0, 0, 1);
  const cube = (k: number) =>
    Array.from({ length: 6 }, (_, i) =>
      i === 5 ? [0.1 * k, 0.12 * k, 0.3 * k] : [0.1 * k, 0.08 * k, 0.05 * k],
    ) as Parameters<typeof rimOf>[0];
  const blue = rimOf(cube(1), viewer);
  expect(blue.b).toBeGreaterThan(blue.r);
  expect(rimOf(cube(1), viewer.clone().negate()).b).toBeLessThan(blue.b);
  expect(rimOf(cube(0.01), viewer).b).toBeCloseTo(blue.b);
  expect(rimOf(cube(0), viewer).r).toBeGreaterThan(0.5);
});

describe("a figure", () => {
  const clip = (name: string) =>
    new THREE.AnimationClip(name, 2, [new THREE.VectorKeyframeTrack(".position", [0], [0, 0, 0])]);

  it("draws a material that says nothing about lines or masks", () => {
    const { made, meshes } = pack({}, [{ material: { map: 0 } }]);
    const figure = new Figure(made);
    const drawn = meshes[0]?.material;
    expect(drawn?.uniforms.tMap?.value).toBeInstanceOf(THREE.Texture);
    figure.inked(true);
    const lines = meshes[0]?.material;
    expect(lines).not.toBe(drawn);
    expect(lines?.uniforms.uLine?.value.w).toBe(1);
    figure.inked(false);
    expect(meshes[0]?.material).toBe(drawn);
  });

  it("leaves see-through parts out of the lines and the shadow", () => {
    const { made, meshes } = pack({}, [{ material: { map: 0, translucent: true } }]);
    const figure = new Figure(made);
    expect(meshes[0]?.castShadow).toBe(false);
    figure.inked(true);
    expect(meshes[0]?.visible).toBe(false);
    figure.inked(false);
    expect(meshes[0]?.visible).toBe(true);
  });

  it("draws glass over what is behind it, and still gives it lines", () => {
    const { made } = pack({}, [{ material: { map: 0, glassValue: 0.8 } }]);
    new Figure(made);
    const drawn: THREE.Mesh[] = [];
    made.gltf.scene.traverse((o) => {
      if (o instanceof THREE.Mesh) drawn.push(o);
    });
    drawn.sort((a, b) => a.renderOrder - b.renderOrder);
    const looks = drawn.map(({ material }) => material as THREE.ShaderMaterial);
    expect(looks.map(({ colorWrite }) => colorWrite)).toEqual([false, true, true]);
    expect(looks.map(({ depthWrite }) => depthWrite)).toEqual([true, false, false]);
    expect(drawn.map(({ castShadow }) => castShadow)).toEqual([false, false, true]);
  });

  it("works out the directions a mod left out", () => {
    const { made } = pack({}, [{ material: { map: 0 } }]);
    const mesh = made.gltf.scene.children[0] as THREE.Mesh;
    mesh.geometry.deleteAttribute("normal");
    new Figure(made);
    expect(mesh.geometry.hasAttribute("normal")).toBe(true);
  });

  it("reads metal from the picture's alpha only where that is not for holes", () => {
    const { made, meshes } = pack({}, [
      { material: { map: 0 } },
      { material: { map: 0, alphatest: 0.5 } },
      { material: { map: 0, metal: 1 } },
    ]);
    new Figure(made);
    const said = meshes.map(({ material }) => Object.keys(material.defines));
    expect(said[0]).toContain("METAL_IN_ALPHA");
    expect(said[1]).not.toContain("METAL_IN_ALPHA");
    expect(said[2]).toContain("METAL_MAP");
  });

  it("takes one flat value where a picture would say the same", () => {
    const { made, meshes } = pack({}, [
      { material: { mapValue: [1, 0.5, 0, 0.2], glowValue: 1, glowScale: 3 } },
    ]);
    new Figure(made);
    const { uniforms, defines } = meshes[0]?.material ?? {};
    expect(Array.from(uniforms?.tMap?.value.image.data)).toEqual([255, 128, 0, 51]);
    expect(uniforms?.tMap?.value.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(uniforms?.uGlowScale?.value).toBe(3);
    expect(defines).toHaveProperty("METAL_IN_ALPHA");
  });

  it("keeps standing when a clip is missing, and survives odd numbers", () => {
    const { made } = pack(
      { height: Number.NaN, box: { max: ["x", 400] }, head: "nobody" },
      [{ material: { map: "x", tint: [Number.NaN], glowScale: null } }],
      [clip("idle")],
    );
    const figure = new Figure(made);
    figure.play("aim", 0.3);
    figure.seek(3);
    expect(figure.time).toBeCloseTo(1);
    expect(figure.height).toBe(6);
    expect(figure.crown(new THREE.Vector3()).y).toBe(6);
  });

  it("sets its lowest foot on the ground under it", () => {
    const { made } = pack(
      {
        feet: [
          { node: "left", sole: 0.1 },
          { node: "right", sole: 0.1 },
        ],
      },
      [{ material: {} }],
    );
    const { scene } = made.gltf;
    for (const [name, x, y] of [
      ["left", 1, 0.4],
      ["right", -1, 0.7],
    ] as const) {
      const foot = new THREE.Object3D();
      foot.name = name;
      foot.position.set(x, y, 0);
      scene.add(foot);
    }
    const figure = new Figure(made);
    figure.place({ pos: [5, 2, 0], yaw: 0 }, (x) => (x > 5 ? 1.9 : 2.5));
    // Left is 0.3 up over ground at 1.9; right is 0.6 up over ground at 2.5.
    expect(figure.floor).toBe(2.5);
    expect(figure.root.position.y).toBeCloseTo(2 - 0.1);
    figure.place({ pos: [5, 2, 0], yaw: Math.PI }, (x) => (x > 5 ? 1.9 : 2.5));
    expect(figure.floor).toBe(2.5);
    expect(figure.root.position.y).toBeCloseTo(2.2);
  });

  it("lets go of all it held", () => {
    const { made, meshes, textures } = pack({}, [{ material: { map: 0, normal: 1 } }]);
    const figure = new Figure(made);
    const gone = vi.fn();
    for (const item of [...textures, meshes[0]?.geometry, meshes[0]?.material])
      item?.addEventListener("dispose", gone);
    figure.dispose();
    expect(gone).toHaveBeenCalledTimes(4);
  });
});

describe("a place", () => {
  it("stands on its own where the pack says nothing", () => {
    const place = new Place(pack({ meta: { ...SPOT, sun: { dir: ["x"] } } }, []).made);
    expect(place.duel).toBeNull();
    expect(place.exposure).toBeCloseTo(EXPOSURE);
    expect(place.sun.color.r).toBe(0);
    expect(place.sun.dir.length()).toBeCloseTo(1);
    expect(place.ambient.enemy).toBe(place.ambient.hero);
  });

  it("leaves out what is not a place of this game, and stands two apart without one", async () => {
    const parts = [{ group: "world", material: { color: 0x9a8062 } }];
    const other = new Place(pack({ meta: { kind: "yard", exposure: 1.3 } }, parts).made);
    const unread = await orPlain(Promise.reject(new Error("no place")));
    for (const place of [other, unread]) {
      expect(place.plain).toBe(true);
      expect(place.root.children).toHaveLength(0);
      const { hero, enemy } = place.duel ?? { hero: place.hero, enemy: place.hero };
      const between = new THREE.Vector3(...hero.pos).distanceTo(new THREE.Vector3(...enemy.pos));
      expect(between).toBeGreaterThanOrEqual(8);
    }
    const known = new Place(pack({ meta: SPOT }, parts).made);
    expect(await orPlain(known)).toBe(known);
    expect(known.plain).toBe(false);
  });

  it("has the app's own colour behind it", () => {
    const [, color] = /--color-bg: #(\w{6})/.exec(readFileSync("src/index.css", "utf8")) ?? [];
    // Pictures here hold colours as the screen shows them, so nothing may convert this one.
    expect(BACK.getHexString(THREE.LinearSRGBColorSpace)).toBe(color);
  });

  it("knows how high the ground is around its spots", () => {
    const parts = [{ group: "world", material: { kind: "lm", map: 0 }, color: true }];
    const place = new Place(
      pack({ meta: { ...SPOT, hero: { pos: [0, 0.4, 0], yaw: 0 } } }, parts).made,
    );
    // The box is one metre large around the middle, so its top lies half a metre up.
    expect(place.heightAt(0.2, 0.1, 0.4)).toBeCloseTo(0.5);
    expect(place.heightAt(0.8, 0, 0.4)).toBeNull();
    expect(place.heightAt(0.2, 0.1, -0.5)).toBeCloseTo(-0.5);
  });

  it("finds the floor around a second spot in a map without indices", () => {
    const meta = {
      ...SPOT,
      duel: { hero: SPOT.hero, enemy: { pos: [8, 0.4, 0], yaw: 0 } },
    };
    const { made, meshes } = pack({ meta }, [{ group: "world", material: {} }]);
    const shape = meshes[0]?.geometry;
    shape?.setIndex(null);
    shape?.setAttribute(
      "position",
      new THREE.Float32BufferAttribute([7, 0, -1, 9, 0, -1, 8, 1, 1, 7, 1, 0], 3),
    );
    const place = new Place(made);
    expect(place.heightAt(8, 0, 0.4)).toBeCloseTo(0.5);
    expect(place.heightAt(0, 0, 0)).toBeNull();
  });

  it("adds the lamp's light only where its shadows were stored", () => {
    const parts = [{ group: "world", material: { kind: "lm", map: 0 }, color: true }];
    const baked = pack({ meta: SPOT, lightmap: 1 }, parts);
    new Place(baked.made);
    expect(baked.meshes[0]?.material.defines).not.toHaveProperty("SUN_MAP");
    const split = pack({ meta: SPOT, lightmap: 1, sunmap: 2 }, parts);
    new Place(split.made);
    expect(split.meshes[0]?.material.defines).toHaveProperty("SUN_MAP");
  });

  it("draws a see-through layer in front of the surface it lies on", () => {
    const { made, meshes } = pack({ meta: SPOT }, [
      { group: "world", material: { kind: "vl", map: 0 } },
      { group: "world", material: { kind: "vl", map: 0, translucent: true } },
    ]);
    new Place(made);
    const [wall, snow] = meshes;
    expect(wall?.material.polygonOffset).toBe(false);
    expect(snow?.material.polygonOffset).toBe(true);
    expect(snow?.material.polygonOffsetUnits).toBeLessThan(0);
  });

  it("draws the sky first and lets nobody throw a shadow on it", () => {
    const { made, meshes } = pack({ meta: SPOT }, [
      { group: "world", material: { kind: "vl", map: 0 } },
      { group: "sky3d", material: { kind: "vl", map: 0 } },
      { group: "sky2d", material: { kind: "sky2d", map: 0 } },
    ]);
    new Place(made);
    const [world, far, dome] = meshes;
    expect(world?.receiveShadow).toBe(true);
    expect(far?.receiveShadow).toBe(false);
    expect(dome?.renderOrder).toBeLessThan(far?.renderOrder ?? 0);
    expect(dome?.material.depthWrite).toBe(false);
  });
});
