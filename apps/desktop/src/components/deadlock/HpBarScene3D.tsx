import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { Api } from "../../lib/api";
import type { DeadlockHpBarConfig } from "../../lib/bridge";
import type { CombatStageBackdropId, CombatStageViewMode } from "../../lib/deadlock-hpbars-ui";
import { HpBarVisual } from "./HpBarVisual";

export type SceneTargetTeam = "enemy" | "ally" | "neutral";

export type SceneUnitState = {
  id: string;
  team: SceneTargetTeam;
  playerName: string;
  heroName: string;
  distanceLabel: string;
  hp: number;
  trailHp: number;
  shield: number;
  healAmt: number;
  wiggling: boolean;
  wiggleEpoch: number;
  recentlyHit: boolean;
};

export default function HpBarScene3D({
  api,
  config,
  units,
  hpPool,
  backdropId,
  viewMode,
  selectedUnitId,
  active,
  cameraResetSeq,
  onSelectAndHit,
  onOrbitDirtyChange,
  onWebglUnavailable,
}: {
  api?: Api;
  config: DeadlockHpBarConfig;
  units: readonly SceneUnitState[];
  hpPool: number;
  backdropId: CombatStageBackdropId;
  viewMode: CombatStageViewMode;
  selectedUnitId: string;
  active: boolean;
  cameraResetSeq: number;
  onSelectAndHit: (unitId: string) => void;
  onOrbitDirtyChange?: (dirty: boolean) => void;
  onWebglUnavailable?: () => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const [model, setModel] = useState<THREE.Group | null>(null);
  const [renderer, setRenderer] = useState<THREE.WebGLRenderer | null>(null);
  const unit = units.find((item) => item.id === selectedUnitId) ?? units[0];
  const hit = useRef(() => {});
  hit.current = () => onSelectAndHit(unit.id);

  useEffect(() => {
    let cancelled = false;
    let root: THREE.Group | undefined;
    function release(group: THREE.Group) {
      group.traverse((mesh) => {
        if (!(mesh instanceof THREE.Mesh)) return;
        mesh.geometry.dispose();
        for (const material of [mesh.material].flat()) {
          for (const value of Object.values(material)) {
            if (value instanceof THREE.Texture) {
              value.dispose();
              value.image?.close?.();
            }
          }
          material.dispose();
        }
      });
    }
    async function load() {
      const bytes = await api?.getDeadlockHideoutPreview();
      if (cancelled) return;
      if (!bytes?.byteLength) throw new Error("Missing Hideout");
      const loader = new GLTFLoader(
        new THREE.LoadingManager().setURLModifier((url) => {
          if (!url.startsWith("blob:")) throw new Error("Expected embedded textures");
          return url;
        }),
      );
      const { scene } = await loader.parseAsync(bytes, "");
      if (cancelled) return release(scene);
      root = scene;
      setModel(scene);
    }
    load().catch(() => {
      if (!cancelled) onWebglUnavailable?.();
    });
    return () => {
      cancelled = true;
      if (root) release(root);
    };
  }, [api, onWebglUnavailable]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !model) return;
    let gl: THREE.WebGLRenderer;
    try {
      gl = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      onWebglUnavailable?.();
      return;
    }
    gl.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    gl.shadowMap.enabled = true;
    gl.domElement.style.width = "100%";
    gl.domElement.style.height = "100%";
    host.append(gl.domElement);
    const lost = () => onWebglUnavailable?.();
    gl.domElement.addEventListener("webglcontextlost", lost);
    setRenderer(gl);
    return () => {
      gl.domElement.removeEventListener("webglcontextlost", lost);
      gl.dispose();
      gl.domElement.remove();
    };
  }, [model, onWebglUnavailable]);

  const cameraState = useRef({ viewMode, cameraResetSeq, position: new THREE.Vector3() });
  useEffect(() => {
    const host = hostRef.current;
    if (!renderer || !host || !model || !active) return;
    const scene = new THREE.Scene();
    const dark = backdropId === "dark";
    const warm = backdropId === "busy";
    scene.background = new THREE.Color(0x342f31);
    const fill = new THREE.HemisphereLight(dark ? 0x9abaff : 0xfff4df, 0xc5a595, dark ? 0.85 : 2);
    const key = new THREE.DirectionalLight(warm ? 0xff9955 : 0xfff3e1, dark ? 1 : 2);
    key.position.set(3, 5, 4);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.normalBias = 0.012;
    scene.add(model, fill, key);
    if (backdropId === "neutral") {
      fill.color.set(0xffffff);
      fill.groundColor.set(0xffffff);
      key.intensity = 0.5;
    }
    const hero: THREE.Mesh[] = [];
    model.traverse((mesh) => {
      if (!(mesh instanceof THREE.Mesh)) return;
      if (mesh.material.isMeshStandardMaterial) mesh.material.metalness = 0;
      // Source 2 uses the wood layer's vertex colors as a blend mask.
      if (mesh.name.includes("wood_rough_01_layer")) mesh.material.vertexColors = false;
      mesh.receiveShadow = true;
      if (mesh.name.startsWith("wraith")) {
        mesh.castShadow = true;
        mesh.material.emissiveIntensity = 0;
        mesh.visible = !/card|gun/.test(mesh.name);
        if (mesh.visible) hero.push(mesh);
      }
    });
    const head = new THREE.Box3();
    for (const mesh of hero) head.expandByObject(mesh);
    if (head.isEmpty()) {
      key.shadow.dispose();
      onWebglUnavailable?.();
      return;
    }
    const top = head.getCenter(new THREE.Vector3());
    top.y = head.max.y + 0.06;
    const camera = new THREE.PerspectiveCamera(42, 1, 0.03, 35);
    const canvas = renderer.domElement;
    const controls = new OrbitControls(camera, canvas);
    controls.enablePan = false;
    controls.minAzimuthAngle = 0.85;
    controls.maxAzimuthAngle = 1.9;
    controls.minDistance = viewMode === "closeup" ? 2.9 : 4.6;
    controls.maxDistance = 6;
    controls.minPolarAngle = 1.24;
    controls.maxPolarAngle = 1.72;
    const close = viewMode === "closeup";
    controls.target.set(0, close ? 1.81 : 1.38, 0);
    const state = cameraState.current;
    if (
      !state.position.length() ||
      state.viewMode !== viewMode ||
      state.cameraResetSeq !== cameraResetSeq
    ) {
      state.viewMode = viewMode;
      state.cameraResetSeq = cameraResetSeq;
      state.position.set(close ? 3 : 4.6, 1.65, close ? 1.1 : 1.75);
      onOrbitDirtyChange?.(false);
    }
    camera.position.copy(state.position);
    controls.update();
    function render() {
      if (!host || !renderer || !anchor.current || !host.clientHeight || !host.clientWidth) return;
      const { clientWidth: w, clientHeight: h } = host;
      if (
        canvas.width !== Math.floor(w * renderer.getPixelRatio()) ||
        canvas.height !== Math.floor(h * renderer.getPixelRatio())
      )
        renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.render(scene, camera);
      const p = top.clone().project(camera);
      anchor.current.style.transform = `translate(${((1 + p.x) * w) / 2}px,${((1 - p.y) * h) / 2}px) translate(-50%,-100%)`;
    }
    controls.addEventListener("change", () => {
      state.position.copy(camera.position);
      onOrbitDirtyChange?.(true);
      render();
    });
    const resize = new ResizeObserver(render);
    resize.observe(host);
    render();
    const start = new THREE.Vector2();
    function down(e: PointerEvent) {
      start.set(e.clientX, e.clientY);
    }
    function click(e: MouseEvent) {
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4) return;
      const ray = new THREE.Raycaster();
      ray.setFromCamera(
        new THREE.Vector2(
          (2 * e.offsetX) / canvas.clientWidth - 1,
          1 - (2 * e.offsetY) / canvas.clientHeight,
        ),
        camera,
      );
      if (ray.intersectObjects(hero, false).length) hit.current();
    }
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("click", click);
    return () => {
      resize.disconnect();
      controls.dispose();
      key.shadow.dispose();
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("click", click);
    };
  }, [
    model,
    renderer,
    active,
    viewMode,
    backdropId,
    cameraResetSeq,
    onOrbitDirtyChange,
    onWebglUnavailable,
  ]);

  return (
    <div
      data-testid="hpbar-3d-viewport"
      className="hpbar-3d-viewport cursor-grab active:cursor-grabbing"
    >
      <div ref={hostRef} className="hpbar-3d-canvas-host" aria-hidden="true" />
      {!renderer ? <div className="hpbar-3d-loading" /> : null}
      <div className="hpbar-3d-overlay-layer">
        <div ref={anchor} className="hpbar-3d-anchor">
          {renderer && (
            <button
              type="button"
              className="hpbar-3d-hit"
              style={{ pointerEvents: "auto" }}
              data-testid={
                viewMode === "closeup" ? "hpbar-closeup-target" : `hpbar-target-${unit.id}`
              }
              aria-label={`Deal damage to ${unit.team} Wraith (${unit.hp} of ${hpPool} HP)`}
              onClick={() => onSelectAndHit(unit.id)}
            >
              <HpBarVisual {...unit} config={config} maxHp={hpPool} heroName="Wraith" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
