import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import type { DecodedSourceModel, SourceMaterial } from "../lib/bridge";
import {
  computeModelFraming,
  decodeBase64Bytes,
  decodeFloat32Base64,
  decodeUint32Base64,
} from "../lib/model-viewer-ui";

export type ViewmodelStageMode = {
  /** Snap camera to a responsive first-person viewmodel framing. */
  firstPerson: boolean;
  fov: number;
  minmode: boolean;
  flip: boolean;
  transparent: boolean;
  visibility: "shown" | "hands" | "hidden";
};

type OrbitState = {
  yaw: number;
  pitch: number;
  distance: number;
  baseDistance: number;
  target: THREE.Vector3;
};

type SceneRefs = {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  pivot: THREE.Group;
  grid: THREE.GridHelper;
  orbit: OrbitState;
  meshes: {
    mesh: THREE.Mesh;
    materialSlot: number;
    isHand: boolean;
  }[];
  materials: THREE.MeshStandardMaterial[];
  textures: THREE.Texture[];
  skinFamilies: number[][];
  radius: number;
  renderFrame: () => void;
};

function buildMaterial(mat: SourceMaterial): {
  material: THREE.MeshStandardMaterial;
  texture: THREE.DataTexture | null;
} {
  let texture: THREE.DataTexture | null = null;
  if (mat.rgbaB64 && mat.width > 0 && mat.height > 0) {
    const pixels = decodeBase64Bytes(mat.rgbaB64);
    if (pixels.length >= mat.width * mat.height * 4) {
      texture = new THREE.DataTexture(
        pixels.subarray(0, mat.width * mat.height * 4),
        mat.width,
        mat.height,
        THREE.RGBAFormat,
      );
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.RepeatWrapping;
      texture.flipY = false;
      texture.generateMipmaps = true;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
      texture.magFilter = THREE.LinearFilter;
      texture.needsUpdate = true;
    }
  }
  const color = new THREE.Color(mat.color[0], mat.color[1], mat.color[2]);
  const material = new THREE.MeshStandardMaterial({
    map: texture,
    color: texture ? color : new THREE.Color(0.56, 0.54, 0.51),
    roughness: 0.62,
    metalness: 0.14,
    alphaTest: mat.alphaTest ? 0.45 : 0,
    transparent: mat.translucent,
    side: mat.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
  });
  return { material, texture };
}

function disposeModelObjects(refs: SceneRefs) {
  for (const item of refs.meshes) {
    item.mesh.geometry.dispose();
    refs.pivot.remove(item.mesh);
  }
  refs.meshes = [];
  for (const mat of refs.materials) {
    mat.dispose();
  }
  refs.materials = [];
  for (const tex of refs.textures) {
    tex.dispose();
  }
  refs.textures = [];
}

/**
 * Interactive WebGL Source 1 3D model viewport powered by Three.js.
 * Lazy-loaded by callers so the initial desktop bundle stays lean.
 */
export default function SourceModelCanvas({
  model,
  skinIndex = 0,
  wireframe = false,
  resetKey = 0,
  viewmodelMode = null,
  className = "",
  testId = "source-model-canvas",
}: {
  model: DecodedSourceModel;
  skinIndex?: number;
  wireframe?: boolean;
  /** Incrementing this resets orbit rotation and zoom back to default framing. */
  resetKey?: number;
  /** Optional first-person viewmodel controls (Viewmodels pane). */
  viewmodelMode?: ViewmodelStageMode | null;
  className?: string;
  testId?: string;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<SceneRefs | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    lastX: number;
    lastY: number;
  } | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);

  // Initialize WebGL renderer, camera, lighting, and ResizeObserver once.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: false,
        powerPreference: "high-performance",
      });
    } catch {
      setWebglError("WebGL 3D preview is unavailable in this graphics environment.");
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x11100f, 1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.tabIndex = 0;
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 2000);
    const pivot = new THREE.Group();
    scene.add(pivot);

    // Subtle 3-point TF2-inspired lighting: warm front-right key, cool sky fill, rim highlight.
    const hemi = new THREE.HemisphereLight(0xcfd8e3, 0x2c2622, 0.95);
    scene.add(hemi);
    const key = new THREE.DirectionalLight(0xfff1dc, 1.55);
    key.position.set(1.4, 2.2, 2.0);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0x9bc4f0, 0.72);
    rim.position.set(-2.0, 1.2, -1.8);
    scene.add(rim);

    const grid = new THREE.GridHelper(120, 16, 0x35312d, 0x22201d);
    scene.add(grid);

    const orbit: OrbitState = {
      yaw: 0.65,
      pitch: 0.22,
      distance: 48,
      baseDistance: 48,
      target: new THREE.Vector3(0, 0, 0),
    };

    const refs: SceneRefs = {
      renderer,
      scene,
      camera,
      pivot,
      grid,
      orbit,
      meshes: [],
      materials: [],
      textures: [],
      skinFamilies: [],
      radius: 16,
      renderFrame: () => {
        const { yaw, pitch, distance, target } = refs.orbit;
        const cosPitch = Math.cos(pitch);
        refs.camera.position.set(
          target.x + distance * cosPitch * Math.sin(yaw),
          target.y + distance * Math.sin(pitch),
          target.z + distance * cosPitch * Math.cos(yaw),
        );
        refs.camera.lookAt(target);
        refs.renderer.render(refs.scene, refs.camera);
      },
    };
    sceneRef.current = refs;

    const resize = () => {
      const w = Math.max(1, host.clientWidth);
      const h = Math.max(1, host.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
      refs.renderFrame();
    };
    resize();

    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    observer?.observe(host);

    return () => {
      observer?.disconnect();
      disposeModelObjects(refs);
      grid.geometry.dispose();
      if (Array.isArray(grid.material)) {
        for (const m of grid.material) m.dispose();
      } else {
        grid.material.dispose();
      }
      renderer.dispose();
      renderer.domElement.remove();
      sceneRef.current = null;
    };
  }, []);

  // Load / replace geometry + materials whenever `model` changes.
  useEffect(() => {
    const refs = sceneRef.current;
    if (!refs) return;
    disposeModelObjects(refs);
    refs.renderer.domElement.setAttribute("aria-label", `Interactive 3D preview of ${model.name}`);

    const positions = decodeFloat32Base64(model.positionsB64);
    const normals = decodeFloat32Base64(model.normalsB64);
    const uvs = decodeFloat32Base64(model.uvsB64);
    const indices = decodeUint32Base64(model.indicesB64);
    const framing = computeModelFraming(model.boundsMin, model.boundsMax, 45);
    refs.radius = framing.radius;
    refs.skinFamilies = model.skinFamilies;

    // Build all materials once so switching RED/BLU skins swaps references instantaneously.
    for (const matSpec of model.materials) {
      const { material, texture } = buildMaterial(matSpec);
      refs.materials.push(material);
      if (texture) refs.textures.push(texture);
    }
    const fallbackMat = new THREE.MeshStandardMaterial({
      color: 0x8e8880,
      roughness: 0.65,
      metalness: 0.12,
    });
    refs.materials.push(fallbackMat);

    // Center model at origin so orbiting rotates cleanly around the model center.
    const centeredPos = new Float32Array(positions.length);
    const [cx, cy, cz] = framing.center;
    for (let i = 0; i + 2 < positions.length; i += 3) {
      centeredPos[i] = positions[i] - cx;
      centeredPos[i + 1] = positions[i + 1] - cy;
      centeredPos[i + 2] = positions[i + 2] - cz;
    }

    const posAttr = new THREE.BufferAttribute(centeredPos, 3);
    const normAttr = new THREE.BufferAttribute(normals, 3);
    const uvAttr = new THREE.BufferAttribute(uvs, 2);

    for (const sub of model.submeshes) {
      const slice = indices.subarray(sub.indexOffset, sub.indexOffset + sub.indexCount);
      if (slice.length < 3) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", posAttr);
      geo.setAttribute("normal", normAttr);
      geo.setAttribute("uv", uvAttr);
      geo.setIndex(new THREE.BufferAttribute(slice, 1));
      const mesh = new THREE.Mesh(geo, fallbackMat);
      refs.pivot.add(mesh);
      refs.meshes.push({
        mesh,
        materialSlot: sub.materialSlot,
        isHand: sub.isHand,
      });
    }

    // Position grid nicely beneath the model.
    const halfY = (model.boundsMax[1] - model.boundsMin[1]) * 0.5;
    refs.grid.position.set(0, -halfY - framing.radius * 0.04, 0);
    const gridScale = Math.max(0.25, framing.radius / 24);
    refs.grid.scale.set(gridScale, 1, gridScale);

    refs.orbit.baseDistance = framing.distance;
    refs.orbit.distance = framing.distance;
    refs.orbit.target.set(0, 0, 0);
    refs.camera.near = Math.max(0.05, framing.radius * 0.01);
    refs.camera.far = Math.max(400, framing.radius * 40);
    refs.camera.updateProjectionMatrix();
  }, [model]);

  const hasVmMode = viewmodelMode !== null;
  const vmFirstPerson = Boolean(viewmodelMode?.firstPerson);
  const vmFov = viewmodelMode?.fov ?? 70;
  const vmMinmode = Boolean(viewmodelMode?.minmode);
  const vmFlip = Boolean(viewmodelMode?.flip);
  const vmTransparent = Boolean(viewmodelMode?.transparent);
  const vmVisibility = viewmodelMode?.visibility ?? "shown";

  // Reset camera angle whenever `resetKey`, `model`, or `firstPerson` changes.
  useEffect(() => {
    const refs = sceneRef.current;
    if (!refs) return;
    // Key triggers a deliberate camera re-framing when switching models or pressing Reset.
    const _trigger = `${model.modelPath}:${resetKey}`;
    if (_trigger.length === 0) return;
    if (vmFirstPerson) {
      refs.orbit.yaw = 0.24;
      refs.orbit.pitch = 0.08;
      refs.orbit.distance = refs.orbit.baseDistance * 0.82;
      refs.orbit.target.set(-refs.radius * 0.14, refs.radius * 0.06, 0);
    } else {
      refs.orbit.yaw = 0.62;
      refs.orbit.pitch = 0.2;
      refs.orbit.distance = refs.orbit.baseDistance;
      refs.orbit.target.set(0, 0, 0);
    }
    refs.renderFrame();
  }, [model.modelPath, resetKey, vmFirstPerson]);

  // Apply skin family, wireframe, and live viewmodel state without rebuilding geometry.
  useEffect(() => {
    const refs = sceneRef.current;
    if (!refs) return;

    const family = refs.skinFamilies[skinIndex] ?? refs.skinFamilies[0] ?? [];
    const fallbackMat = refs.materials[refs.materials.length - 1];

    refs.pivot.scale.set(vmFlip ? -1 : 1, 1, 1);
    refs.pivot.position.set(
      vmFlip ? -refs.radius * 0.08 : 0,
      vmMinmode ? -refs.radius * 0.22 : 0,
      0,
    );
    refs.grid.visible = !vmFirstPerson;

    const fov = hasVmMode ? Math.max(32, Math.min(125, vmFov * 0.68)) : 45;
    if (Math.abs(refs.camera.fov - fov) > 0.05) {
      refs.camera.fov = fov;
      refs.camera.updateProjectionMatrix();
    }

    for (let i = 0; i < refs.materials.length; i += 1) {
      const mat = refs.materials[i];
      const spec = model.materials[i];
      mat.wireframe = wireframe;
      mat.transparent = vmTransparent || Boolean(spec?.translucent);
      mat.opacity = vmTransparent ? 0.54 : 1.0;
      mat.side = vmFlip || spec?.doubleSided ? THREE.DoubleSide : THREE.FrontSide;
      mat.needsUpdate = true;
    }

    for (const item of refs.meshes) {
      const matIdx = family[item.materialSlot] ?? item.materialSlot;
      item.mesh.material = refs.materials[matIdx] ?? fallbackMat;
      if (vmVisibility === "hidden") {
        item.mesh.visible = false;
      } else if (vmVisibility === "hands") {
        item.mesh.visible = item.isHand;
      } else {
        item.mesh.visible = true;
      }
    }

    refs.renderFrame();
  }, [
    model,
    skinIndex,
    wireframe,
    hasVmMode,
    vmFirstPerson,
    vmFov,
    vmMinmode,
    vmFlip,
    vmTransparent,
    vmVisibility,
  ]);

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      lastX: event.clientX,
      lastY: event.clientY,
    };
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    const refs = sceneRef.current;
    if (!drag || !refs || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.lastX;
    const dy = event.clientY - drag.lastY;
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    refs.orbit.yaw -= dx * 0.009;
    refs.orbit.pitch = Math.max(-1.42, Math.min(1.42, refs.orbit.pitch + dy * 0.009));
    refs.renderFrame();
  }

  function onPointerUp(event: React.PointerEvent<HTMLDivElement>) {
    if (dragRef.current?.pointerId === event.pointerId) {
      dragRef.current = null;
    }
  }

  function onWheel(event: React.WheelEvent<HTMLDivElement>) {
    const refs = sceneRef.current;
    if (!refs) return;
    event.preventDefault();
    const factor = event.deltaY > 0 ? 1.1 : 0.91;
    const minDist = Math.max(1.5, refs.orbit.baseDistance * 0.35);
    const maxDist = Math.max(40, refs.orbit.baseDistance * 3.2);
    refs.orbit.distance = Math.max(minDist, Math.min(maxDist, refs.orbit.distance * factor));
    refs.renderFrame();
  }

  function onDoubleClick() {
    const refs = sceneRef.current;
    if (!refs) return;
    refs.orbit.yaw = viewmodelMode?.firstPerson ? 0.24 : 0.62;
    refs.orbit.pitch = viewmodelMode?.firstPerson ? 0.08 : 0.2;
    refs.orbit.distance = viewmodelMode?.firstPerson
      ? refs.orbit.baseDistance * 0.82
      : refs.orbit.baseDistance;
    refs.renderFrame();
  }

  if (webglError) {
    return (
      <div
        data-testid={testId}
        className={`flex items-center justify-center rounded-[6px] border border-edge bg-bg px-4 text-center ${className}`}
      >
        <p className="t-meta">{webglError}</p>
      </div>
    );
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const refs = sceneRef.current;
    if (!refs) return;
    const step = 0.14;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      refs.orbit.yaw -= step;
      refs.renderFrame();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      refs.orbit.yaw += step;
      refs.renderFrame();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      refs.orbit.pitch = Math.min(1.42, refs.orbit.pitch + step);
      refs.renderFrame();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      refs.orbit.pitch = Math.max(-1.42, refs.orbit.pitch - step);
      refs.renderFrame();
    }
  }

  return (
    <div
      ref={hostRef}
      role="application"
      aria-label={`Interactive 3D preview of ${model.name}. Drag or use arrow keys to orbit, scroll to zoom.`}
      data-testid={testId}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onWheel={onWheel}
      onDoubleClick={onDoubleClick}
      className={`source-model-stage relative cursor-grab overflow-hidden rounded-[6px] border border-edge bg-bg select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-brand active:cursor-grabbing ${className}`}
    />
  );
}
