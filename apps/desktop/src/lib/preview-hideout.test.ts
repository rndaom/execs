// @vitest-environment jsdom
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { expect, it } from "vitest";
import { createPreviewApi } from "./preview-bridge";

it("gives the HP bar scene a figure to stand under the bar", async () => {
  const bytes = await createPreviewApi("deadlock-hud").getDeadlockHideoutPreview();
  const embeddedOnly = new THREE.LoadingManager().setURLModifier((url) => {
    throw new Error(`Unexpected request for ${url}`);
  });
  const { scene } = await new GLTFLoader(embeddedOnly).parseAsync(bytes, "");
  const figure = new THREE.Box3();
  scene.traverse((mesh) => {
    if (mesh instanceof THREE.Mesh && mesh.name.startsWith("wraith")) figure.expandByObject(mesh);
  });
  expect(figure.min.y).toBeCloseTo(0);
  expect(figure.max.y).toBeCloseTo(1.88);
});
