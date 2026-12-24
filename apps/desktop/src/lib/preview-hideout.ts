import * as THREE from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";

/** Plain shapes in place of the Hideout, which the app builds from the player's own game files. */
export async function previewHideout(): Promise<ArrayBuffer> {
  const scene = new THREE.Scene();
  function add(name: string, geometry: THREE.BufferGeometry, color: number, at: number[]) {
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color }));
    mesh.name = name;
    mesh.position.set(at[0], at[1], at[2]);
    scene.add(mesh);
  }
  add("floor", new THREE.BoxGeometry(20, 0.1, 20), 0x6b625c, [0, -0.05, 0]);
  add("wall", new THREE.BoxGeometry(0.1, 5, 20), 0x857a70, [-3, 2.5, 0]);
  add("wraith_body", new THREE.CapsuleGeometry(0.28, 0.95), 0x4c5a6b, [0, 0.755, 0]);
  add("wraith_head", new THREE.SphereGeometry(0.17), 0xb8a898, [0, 1.71, 0]);
  return (await new GLTFExporter().parseAsync(scene, { binary: true })) as ArrayBuffer;
}
