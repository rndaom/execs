import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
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
  position: readonly [number, number, number];
  barHeight: number;
  facingY: number;
  silhouette: "wraith" | "kelvin" | "haze" | "trooper";
  hp: number;
  trailHp: number;
  shield: number;
  healAmt: number;
  wiggling: boolean;
  wiggleEpoch: number;
  recentlyHit: boolean;
};

type LightingTheme = {
  sky: number;
  fog: number;
  fogNear: number;
  fogFar: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  sunColor: number;
  sunIntensity: number;
  sunPos: [number, number, number];
  rimColor: number;
  rimIntensity: number;
  lampColor: number;
  lampIntensity: number;
  windowColor: number;
  windowEmissiveIntensity: number;
  roadColor: number;
  stoneColor: number;
  brickColor: number;
  showGrid: boolean;
  showMotes: boolean;
  showStreet: boolean;
  exposure: number;
};

const LIGHTING_THEMES: Record<CombatStageBackdropId, LightingTheme> = {
  bright: {
    sky: 0x627a72,
    fog: 0x617870,
    fogNear: 20,
    fogFar: 62,
    hemiSky: 0xe6f5ee,
    hemiGround: 0x524940,
    hemiIntensity: 1.35,
    sunColor: 0xfff5df,
    sunIntensity: 2.25,
    sunPos: [10, 18, 12],
    rimColor: 0xa4dfd3,
    rimIntensity: 0.85,
    lampColor: 0xffd28a,
    lampIntensity: 0.5,
    windowColor: 0xb7dcd2,
    windowEmissiveIntensity: 0.42,
    roadColor: 0x3b4041,
    stoneColor: 0x7a857c,
    brickColor: 0x5d6861,
    showGrid: false,
    showMotes: false,
    showStreet: true,
    exposure: 1.18,
  },
  dark: {
    sky: 0x0e1118,
    fog: 0x0e1118,
    fogNear: 12,
    fogFar: 46,
    hemiSky: 0x3a4a6e,
    hemiGround: 0x181310,
    hemiIntensity: 0.55,
    sunColor: 0x6b88c9,
    sunIntensity: 0.85,
    sunPos: [-9, 14, -10],
    rimColor: 0xffb36b,
    rimIntensity: 0.9,
    lampColor: 0xffa84c,
    lampIntensity: 4.2,
    windowColor: 0xffb661,
    windowEmissiveIntensity: 0.9,
    roadColor: 0x16181e,
    stoneColor: 0x252831,
    brickColor: 0x1d2029,
    showGrid: false,
    showMotes: false,
    showStreet: true,
    exposure: 1.04,
  },
  busy: {
    sky: 0x1c1724,
    fog: 0x1f1928,
    fogNear: 14,
    fogFar: 50,
    hemiSky: 0xa274d9,
    hemiGround: 0x331d19,
    hemiIntensity: 0.75,
    sunColor: 0xffb169,
    sunIntensity: 1.3,
    sunPos: [11, 13, 6],
    rimColor: 0x4be3d6,
    rimIntensity: 1.25,
    lampColor: 0xff8040,
    lampIntensity: 3.6,
    windowColor: 0x65f0de,
    windowEmissiveIntensity: 1.15,
    roadColor: 0x1d1b24,
    stoneColor: 0x342f3e,
    brickColor: 0x2b2535,
    showGrid: false,
    showMotes: true,
    showStreet: true,
    exposure: 1.1,
  },
  neutral: {
    sky: 0x161514,
    fog: 0x161514,
    fogNear: 24,
    fogFar: 68,
    hemiSky: 0xd9d4ce,
    hemiGround: 0x242220,
    hemiIntensity: 0.9,
    sunColor: 0xffffff,
    sunIntensity: 1.25,
    sunPos: [8, 15, 10],
    rimColor: 0xa6b2bd,
    rimIntensity: 0.65,
    lampColor: 0xffffff,
    lampIntensity: 0,
    windowColor: 0x302e2c,
    windowEmissiveIntensity: 0,
    roadColor: 0x1b1a19,
    stoneColor: 0x242322,
    brickColor: 0x1f1e1d,
    showGrid: true,
    showMotes: false,
    showStreet: false,
    exposure: 1.05,
  },
};

type UnitRig = {
  id: string;
  root: THREE.Group;
  body: THREE.Group;
  hitMeshes: THREE.Object3D[];
  bodyMat: THREE.MeshStandardMaterial;
  accentMat: THREE.MeshStandardMaterial;
  visorMat: THREE.MeshStandardMaterial;
  groundRing: THREE.Mesh;
  groundRingMat: THREE.MeshBasicMaterial;
  selectRing: THREE.Mesh;
  selectRingMat: THREE.MeshBasicMaterial;
  shieldMesh: THREE.Group;
  shieldShellMat: THREE.MeshStandardMaterial;
  shieldBandMat: THREE.MeshBasicMaterial;
  healRing: THREE.Mesh;
  healMat: THREE.MeshBasicMaterial;
  basePos: THREE.Vector3;
  barHeight: number;
  lastWiggleEpoch: number;
  recoil: number;
  hitFlash: number;
  bobPhase: number;
};

type CameraGoal = {
  yaw: number;
  pitch: number;
  distance: number;
  target: THREE.Vector3;
};

function defaultCameraGoal(
  viewMode: CombatStageViewMode,
  selectedUnit: SceneUnitState | undefined,
): CameraGoal {
  if (viewMode === "closeup" && selectedUnit) {
    return {
      yaw: 0.14,
      pitch: 0.12,
      distance: 4.5,
      target: new THREE.Vector3(
        selectedUnit.position[0],
        selectedUnit.barHeight * 0.64,
        selectedUnit.position[2],
      ),
    };
  }
  return {
    yaw: 0.05,
    pitch: 0.18,
    distance: 15.2,
    target: new THREE.Vector3(0.0, 1.55, -4.4),
  };
}

function teamColorHex(config: DeadlockHpBarConfig, team: SceneTargetTeam): string {
  switch (team) {
    case "enemy":
      return config.enemyColor;
    case "ally":
      return config.allyColor;
    case "neutral":
      return config.neutralColor;
  }
}

function buildUnitRig(unit: SceneUnitState, teamHex: string, shieldHex: string): UnitRig {
  const root = new THREE.Group();
  root.position.set(unit.position[0], unit.position[1], unit.position[2]);
  root.rotation.y = unit.facingY;

  const body = new THREE.Group();
  root.add(body);

  const isTrooper = unit.silhouette === "trooper";
  const baseCoatColor = isTrooper
    ? 0x3b4240
    : unit.team === "ally"
      ? 0x3e4b52
      : unit.silhouette === "haze"
        ? 0x2c2936
        : 0x3a2d33;

  const bodyMat = new THREE.MeshStandardMaterial({
    color: baseCoatColor,
    roughness: 0.72,
    metalness: 0.18,
  });
  const darkMat = new THREE.MeshStandardMaterial({
    color: 0x1d1c20,
    roughness: 0.8,
    metalness: 0.22,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(teamHex),
    roughness: 0.48,
    metalness: 0.25,
    emissive: new THREE.Color(teamHex),
    emissiveIntensity: 0.16,
  });
  const visorMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(teamHex),
    emissive: new THREE.Color(teamHex),
    emissiveIntensity: 0.9,
    roughness: 0.25,
    metalness: 0.1,
  });

  const hitMeshes: THREE.Object3D[] = [];
  const addPart = (mesh: THREE.Mesh) => {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.unitId = unit.id;
    body.add(mesh);
    hitMeshes.push(mesh);
  };

  if (isTrooper) {
    // Stocky candle-lantern trooper silhouette
    const legGeo = new THREE.CylinderGeometry(0.11, 0.12, 0.48, 8);
    const leftLeg = new THREE.Mesh(legGeo, darkMat);
    leftLeg.position.set(-0.15, 0.24, 0);
    addPart(leftLeg);

    const rightLeg = new THREE.Mesh(legGeo, darkMat);
    rightLeg.position.set(0.15, 0.24, 0);
    addPart(rightLeg);

    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.38, 0.72, 10), bodyMat);
    torso.position.set(0, 0.82, 0);
    addPart(torso);

    const mantle = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.34, 0.14, 10), accentMat);
    mantle.position.set(0, 1.15, 0);
    addPart(mantle);

    const lantern = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.2, 0.34, 8), visorMat);
    lantern.position.set(0, 1.38, 0);
    addPart(lantern);

    const cap = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.16, 8), darkMat);
    cap.position.set(0, 1.62, 0);
    addPart(cap);

    const rifle = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.11, 0.68), darkMat);
    rifle.position.set(0.32, 0.92, 0.26);
    addPart(rifle);
  } else {
    // Articulated stylized Deadlock hero silhouette
    const legGeo = new THREE.CapsuleGeometry(0.12, 0.54, 4, 8);
    const leftLeg = new THREE.Mesh(legGeo, darkMat);
    leftLeg.position.set(-0.19, 0.42, 0.05);
    leftLeg.rotation.x = -0.06;
    addPart(leftLeg);

    const rightLeg = new THREE.Mesh(legGeo, darkMat);
    rightLeg.position.set(0.19, 0.42, -0.05);
    rightLeg.rotation.x = 0.06;
    addPart(rightLeg);

    const coatSkirt = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.42, 0.56, 10), bodyMat);
    coatSkirt.position.set(0, 0.84, 0);
    addPart(coatSkirt);

    const torsoW = unit.silhouette === "kelvin" ? 0.42 : 0.34;
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(torsoW, 0.27, 0.72, 10), bodyMat);
    torso.position.set(0, 1.4, 0);
    addPart(torso);

    // Shoulder pauldrons
    const pauldronGeo = new THREE.BoxGeometry(
      unit.silhouette === "kelvin" ? 0.32 : 0.24,
      0.16,
      0.28,
    );
    const leftPauldron = new THREE.Mesh(pauldronGeo, accentMat);
    leftPauldron.position.set(-(torsoW + 0.06), 1.66, 0);
    leftPauldron.rotation.z = 0.22;
    addPart(leftPauldron);

    const rightPauldron = new THREE.Mesh(pauldronGeo, accentMat);
    rightPauldron.position.set(torsoW + 0.06, 1.66, 0);
    rightPauldron.rotation.z = -0.22;
    addPart(rightPauldron);

    // Arms + weapon silhouette
    const armGeo = new THREE.CapsuleGeometry(0.085, 0.46, 4, 8);
    const leftArm = new THREE.Mesh(armGeo, bodyMat);
    leftArm.position.set(-(torsoW + 0.07), 1.32, 0.14);
    leftArm.rotation.x = -0.55;
    addPart(leftArm);

    const rightArm = new THREE.Mesh(armGeo, bodyMat);
    rightArm.position.set(torsoW + 0.07, 1.32, 0.2);
    rightArm.rotation.x = -0.78;
    addPart(rightArm);

    const weapon = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.14, 0.86), darkMat);
    weapon.position.set(torsoW + 0.04, 1.3, 0.52);
    addPart(weapon);

    // Head + distinctive noir headgear
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 12, 10), darkMat);
    head.position.set(0, 1.94, 0);
    addPart(head);

    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.06, 0.12), visorMat);
    visor.position.set(0, 1.95, 0.15);
    addPart(visor);

    if (unit.silhouette === "wraith") {
      // Noir wide-brim hat
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.4, 0.04, 14), darkMat);
      brim.position.set(0, 2.09, 0.02);
      brim.rotation.x = 0.08;
      addPart(brim);

      const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.21, 0.18, 12), darkMat);
      crown.position.set(0, 2.19, 0.0);
      addPart(crown);

      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.212, 0.215, 0.045, 12), accentMat);
      band.position.set(0, 2.12, 0.0);
      addPart(band);
    } else if (unit.silhouette === "haze") {
      // Sleek hood crest
      const hood = new THREE.Mesh(new THREE.ConeGeometry(0.26, 0.34, 8), bodyMat);
      hood.position.set(0, 2.16, -0.05);
      hood.rotation.x = -0.25;
      addPart(hood);
    } else {
      // Kelvin collar ring
      const collar = new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.055, 8, 16), accentMat);
      collar.position.set(0, 1.78, 0);
      collar.rotation.x = Math.PI / 2;
      addPart(collar);
    }
  }

  // Ground team ring
  const ringRadius = isTrooper ? 0.56 : 0.72;
  const groundRingMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(teamHex),
    transparent: true,
    opacity: 0.42,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const groundRing = new THREE.Mesh(
    new THREE.RingGeometry(ringRadius - 0.06, ringRadius, 32),
    groundRingMat,
  );
  groundRing.rotation.x = -Math.PI / 2;
  groundRing.position.y = 0.03;
  root.add(groundRing);

  // Selected target outer reticle ring
  const selectRingMat = new THREE.MeshBasicMaterial({
    color: 0xf2efeb,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const selectRing = new THREE.Mesh(
    new THREE.RingGeometry(ringRadius + 0.1, ringRadius + 0.16, 32),
    selectRingMat,
  );
  selectRing.rotation.x = -Math.PI / 2;
  selectRing.position.y = 0.035;
  root.add(selectRing);

  // Sleek translucent shield barrier shell + luminous equator band
  const shieldMesh = new THREE.Group();
  shieldMesh.position.y = isTrooper ? 0.92 : 1.24;
  const shieldRadius = isTrooper ? 0.72 : 0.96;

  const shieldShellMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(shieldHex),
    emissive: new THREE.Color(shieldHex),
    emissiveIntensity: 0.35,
    roughness: 0.2,
    metalness: 0.1,
    transparent: true,
    opacity: 0.13,
    depthWrite: false,
  });
  const shieldSphere = new THREE.Mesh(
    new THREE.SphereGeometry(shieldRadius, 24, 18),
    shieldShellMat,
  );
  shieldMesh.add(shieldSphere);

  const shieldBandMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(shieldHex),
    transparent: true,
    opacity: 0.58,
    depthWrite: false,
  });
  const shieldBand = new THREE.Mesh(
    new THREE.TorusGeometry(shieldRadius, 0.022, 8, 36),
    shieldBandMat,
  );
  shieldBand.rotation.x = Math.PI / 2 - 0.22;
  shieldMesh.add(shieldBand);

  shieldMesh.visible = unit.shield > 0;
  root.add(shieldMesh);

  // Heal pulse ring
  const healMat = new THREE.MeshBasicMaterial({
    color: 0x5fff80,
    transparent: true,
    opacity: 0.72,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const healRing = new THREE.Mesh(
    new THREE.RingGeometry(ringRadius - 0.04, ringRadius + 0.12, 32),
    healMat,
  );
  healRing.rotation.x = -Math.PI / 2;
  healRing.position.y = 0.2;
  healRing.visible = unit.healAmt > 0;
  root.add(healRing);

  return {
    id: unit.id,
    root,
    body,
    hitMeshes,
    bodyMat,
    accentMat,
    visorMat,
    groundRing,
    groundRingMat,
    selectRing,
    selectRingMat,
    shieldMesh,
    shieldShellMat,
    shieldBandMat,
    healRing,
    healMat,
    basePos: new THREE.Vector3(unit.position[0], unit.position[1], unit.position[2]),
    barHeight: unit.barHeight,
    lastWiggleEpoch: unit.wiggleEpoch,
    recoil: 0,
    hitFlash: 0,
    bobPhase: unit.position[0] * 0.9 + unit.position[2] * 0.4,
  };
}

/**
 * Interactive Three.js 3D Deadlock lane scene with real-time world-projected
 * overhead HP bars (`HpBarVisual`) anchored directly above 3D heroes and
 * troopers. Supports orbit drag, scroll zoom, click-to-hit raycasting,
 * lighting moods, and smooth Lane / Close-up camera framing.
 */
export default function HpBarScene3D({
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
  const overlayRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [hoveredUnitId, setHoveredUnitId] = useState<string | null>(null);

  const propsRef = useRef({
    config,
    units,
    backdropId,
    viewMode,
    selectedUnitId,
    active,
    onSelectAndHit,
    onOrbitDirtyChange,
    onWebglUnavailable,
  });
  propsRef.current = {
    config,
    units,
    backdropId,
    viewMode,
    selectedUnitId,
    active,
    onSelectAndHit,
    onOrbitDirtyChange,
    onWebglUnavailable,
  };

  const sceneApiRef = useRef<{
    applyLighting: (id: CombatStageBackdropId) => void;
    syncUnits: (
      cfg: DeadlockHpBarConfig,
      currentUnits: readonly SceneUnitState[],
      selId: string,
    ) => void;
    setGoal: (goal: CameraGoal, snap?: boolean) => void;
    setActive: (isActive: boolean) => void;
  } | null>(null);

  // Initialize Three.js WebGL scene once.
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
      propsRef.current.onWebglUnavailable?.();
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.style.touchAction = "none";
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.25, 140);

    // Lighting rig
    const hemiLight = new THREE.HemisphereLight(0xcfe8dc, 0x3c342e, 1.0);
    scene.add(hemiLight);

    const sunLight = new THREE.DirectionalLight(0xfff0d4, 1.6);
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.set(1024, 1024);
    sunLight.shadow.camera.near = 2;
    sunLight.shadow.camera.far = 60;
    sunLight.shadow.camera.left = -18;
    sunLight.shadow.camera.right = 18;
    sunLight.shadow.camera.top = 18;
    sunLight.shadow.camera.bottom = -18;
    sunLight.shadow.bias = -0.0005;
    scene.add(sunLight);

    const rimLight = new THREE.DirectionalLight(0x8ecfc2, 0.7);
    rimLight.position.set(-10, 8, -18);
    scene.add(rimLight);

    // Materials shared by lane architecture (updated live when lighting changes)
    const roadMat = new THREE.MeshStandardMaterial({
      color: 0x2c2f30,
      roughness: 0.92,
      metalness: 0.06,
    });
    const stoneMat = new THREE.MeshStandardMaterial({
      color: 0x5c665f,
      roughness: 0.85,
      metalness: 0.08,
    });
    const brickMat = new THREE.MeshStandardMaterial({
      color: 0x48524d,
      roughness: 0.88,
      metalness: 0.05,
    });
    const ironMat = new THREE.MeshStandardMaterial({
      color: 0x202226,
      roughness: 0.55,
      metalness: 0.65,
    });
    const stripeMat = new THREE.MeshStandardMaterial({
      color: 0xb9ae96,
      roughness: 0.9,
      metalness: 0.02,
      transparent: true,
      opacity: 0.34,
    });
    const windowMat = new THREE.MeshStandardMaterial({
      color: 0x9ec8be,
      emissive: 0x9ec8be,
      emissiveIntensity: 0.35,
      roughness: 0.3,
      metalness: 0.2,
    });
    const lanternMat = new THREE.MeshStandardMaterial({
      color: 0xffe4b0,
      emissive: 0xffc870,
      emissiveIntensity: 1.8,
      roughness: 0.2,
    });

    // Ground roadway (always visible)
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(90, 110), roadMat);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    // Calibration floor grid (shown in Neutral studio mode)
    const grid = new THREE.GridHelper(48, 36, 0x3b3835, 0x252321);
    grid.position.y = 0.015;
    grid.visible = false;
    scene.add(grid);

    // Street architecture group (hidden in Neutral studio mode for clean contrast checks)
    const streetGroup = new THREE.Group();
    scene.add(streetGroup);

    // Raised sidewalks on left and right
    const leftWalk = new THREE.Mesh(new THREE.BoxGeometry(10, 0.34, 70), stoneMat);
    leftWalk.position.set(-10.4, 0.17, -14);
    leftWalk.receiveShadow = true;
    streetGroup.add(leftWalk);

    const rightWalk = new THREE.Mesh(new THREE.BoxGeometry(10, 0.34, 70), stoneMat);
    rightWalk.position.set(10.4, 0.17, -14);
    rightWalk.receiveShadow = true;
    streetGroup.add(rightWalk);

    // Lane center markings
    for (let z = 6; z >= -34; z -= 4.2) {
      const dash = new THREE.Mesh(new THREE.PlaneGeometry(0.18, 2.0), stripeMat);
      dash.rotation.x = -Math.PI / 2;
      dash.position.set(0, 0.014, z);
      streetGroup.add(dash);
    }

    // Flanking Cursed Apple noir buildings with lit window bays
    const buildings: Array<[number, number, number, number, number, number]> = [
      [-11.8, 7.5, -2.5, 5.2, 15.0, 9.5],
      [-12.2, 9.5, -13.5, 5.4, 19.0, 10.5],
      [-11.5, 6.8, -25.0, 5.2, 13.6, 10.0],
      [11.8, 8.2, -3.5, 5.2, 16.4, 10.0],
      [12.3, 10.5, -15.5, 5.6, 21.0, 11.0],
      [11.6, 7.0, -27.5, 5.2, 14.0, 10.0],
    ];
    for (const [bx, by, bz, bw, bh, bd] of buildings) {
      const bldg = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), brickMat);
      bldg.position.set(bx, by, bz);
      bldg.receiveShadow = true;
      streetGroup.add(bldg);

      // Stone cornice ledge
      const cornice = new THREE.Mesh(new THREE.BoxGeometry(bw + 0.45, 0.42, bd + 0.45), stoneMat);
      cornice.position.set(bx, bh - 0.3, bz);
      streetGroup.add(cornice);

      // Street-facing window bays
      const faceX = bx < 0 ? bx + bw / 2 + 0.04 : bx - bw / 2 - 0.04;
      for (let row = 0; row < 3; row++) {
        for (let col = -1; col <= 1; col++) {
          const win = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.5, 1.05), windowMat);
          win.position.set(faceX, 3.2 + row * 3.1, bz + col * 2.5);
          streetGroup.add(win);
        }
      }
    }

    // Mid-lane viaduct bridge / arch framing the far hero
    const archZ = -19.5;
    const leftPier = new THREE.Mesh(new THREE.BoxGeometry(2.4, 8.0, 3.2), stoneMat);
    leftPier.position.set(-6.4, 4.0, archZ);
    leftPier.castShadow = true;
    leftPier.receiveShadow = true;
    streetGroup.add(leftPier);

    const rightPier = new THREE.Mesh(new THREE.BoxGeometry(2.4, 8.0, 3.2), stoneMat);
    rightPier.position.set(6.4, 4.0, archZ);
    rightPier.castShadow = true;
    rightPier.receiveShadow = true;
    streetGroup.add(rightPier);

    const bridgeDeck = new THREE.Mesh(new THREE.BoxGeometry(16.0, 1.8, 3.6), stoneMat);
    bridgeDeck.position.set(0, 7.6, archZ);
    bridgeDeck.castShadow = true;
    streetGroup.add(bridgeDeck);

    // Overhead lane transit rail (Deadlock zipline silhouette)
    const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 56, 8), ironMat);
    rail.rotation.x = Math.PI / 2;
    rail.position.set(0, 6.2, -12);
    streetGroup.add(rail);

    for (let z = 4; z >= -28; z -= 8) {
      const strut = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.1, 0.12), ironMat);
      strut.position.set(0, 6.75, z);
      streetGroup.add(strut);
    }

    // Tactical lane cover blocks
    const coverA = new THREE.Mesh(new THREE.BoxGeometry(1.7, 1.15, 0.55), stoneMat);
    coverA.position.set(-3.9, 0.58, -5.2);
    coverA.rotation.y = 0.14;
    coverA.castShadow = true;
    coverA.receiveShadow = true;
    streetGroup.add(coverA);

    const coverB = new THREE.Mesh(new THREE.BoxGeometry(1.85, 1.15, 0.55), stoneMat);
    coverB.position.set(3.8, 0.58, -9.8);
    coverB.rotation.y = -0.18;
    coverB.castShadow = true;
    coverB.receiveShadow = true;
    streetGroup.add(coverB);

    // Wrought-iron streetlamps with glowing bulbs and point lights
    const lampLights: THREE.PointLight[] = [];
    const lampCoords: Array<[number, number]> = [
      [-5.6, 1.0],
      [5.6, -4.5],
      [-5.6, -12.5],
      [5.6, -15.5],
    ];
    for (const [lx, lz] of lampCoords) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 4.8, 8), ironMat);
      pole.position.set(lx, 2.4, lz);
      streetGroup.add(pole);

      const armDir = lx < 0 ? 1 : -1;
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.07, 0.07), ironMat);
      arm.position.set(lx + armDir * 0.45, 4.72, lz);
      streetGroup.add(arm);

      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.19, 10, 8), lanternMat);
      bulb.position.set(lx + armDir * 0.85, 4.55, lz);
      streetGroup.add(bulb);

      const pl = new THREE.PointLight(0xffb866, 2.2, 16, 1.7);
      pl.position.set(lx + armDir * 0.85, 4.35, lz);
      streetGroup.add(pl);
      lampLights.push(pl);
    }

    // Teamfight visual clutter motes (shown in Busy fight mode)
    const moteCount = 46;
    const motePositions = new Float32Array(moteCount * 3);
    const moteColors = new Float32Array(moteCount * 3);
    const motePalette = [
      new THREE.Color(0xff9b3d),
      new THREE.Color(0x4be3d6),
      new THREE.Color(0xd966ff),
      new THREE.Color(0xffe17d),
    ];
    for (let i = 0; i < moteCount; i++) {
      const t = (i * 1.6180339) % 1;
      const s = ((i * Math.E) % 1) - 0.5;
      motePositions[i * 3] = s * 10.5;
      motePositions[i * 3 + 1] = 0.9 + ((i * 0.73) % 4.4);
      motePositions[i * 3 + 2] = 2.5 - t * 26.0;
      const c = motePalette[i % motePalette.length];
      moteColors[i * 3] = c.r;
      moteColors[i * 3 + 1] = c.g;
      moteColors[i * 3 + 2] = c.b;
    }
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute("position", new THREE.BufferAttribute(motePositions, 3));
    moteGeo.setAttribute("color", new THREE.BufferAttribute(moteColors, 3));
    const moteMat = new THREE.PointsMaterial({
      size: 0.34,
      vertexColors: true,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const motes = new THREE.Points(moteGeo, moteMat);
    motes.visible = false;
    scene.add(motes);

    // Build 3D unit rigs
    const rigs = new Map<string, UnitRig>();
    const allHitMeshes: THREE.Object3D[] = [];
    for (const unit of propsRef.current.units) {
      const rig = buildUnitRig(
        unit,
        teamColorHex(propsRef.current.config, unit.team),
        propsRef.current.config.shieldColor,
      );
      scene.add(rig.root);
      rigs.set(unit.id, rig);
      allHitMeshes.push(...rig.hitMeshes);
    }

    const applyLighting = (id: CombatStageBackdropId) => {
      const theme = LIGHTING_THEMES[id];
      scene.background = new THREE.Color(theme.sky);
      scene.fog = new THREE.Fog(theme.fog, theme.fogNear, theme.fogFar);
      hemiLight.color.setHex(theme.hemiSky);
      hemiLight.groundColor.setHex(theme.hemiGround);
      hemiLight.intensity = theme.hemiIntensity;
      sunLight.color.setHex(theme.sunColor);
      sunLight.intensity = theme.sunIntensity;
      sunLight.position.set(theme.sunPos[0], theme.sunPos[1], theme.sunPos[2]);
      rimLight.color.setHex(theme.rimColor);
      rimLight.intensity = theme.rimIntensity;
      roadMat.color.setHex(theme.roadColor);
      stoneMat.color.setHex(theme.stoneColor);
      brickMat.color.setHex(theme.brickColor);
      windowMat.color.setHex(theme.windowColor);
      windowMat.emissive.setHex(theme.windowColor);
      windowMat.emissiveIntensity = theme.windowEmissiveIntensity;
      lanternMat.emissive.setHex(theme.lampColor);
      lanternMat.emissiveIntensity = theme.lampIntensity > 0 ? 1.8 : 0.1;
      for (const pl of lampLights) {
        pl.color.setHex(theme.lampColor);
        pl.intensity = theme.lampIntensity;
      }
      grid.visible = theme.showGrid;
      motes.visible = theme.showMotes;
      streetGroup.visible = theme.showStreet;
      renderer.toneMappingExposure = theme.exposure;
    };

    // Camera orbit + smooth goal interpolation
    const initialUnit = propsRef.current.units.find(
      (u) => u.id === propsRef.current.selectedUnitId,
    );
    const goal = defaultCameraGoal(propsRef.current.viewMode, initialUnit);
    const current = {
      yaw: goal.yaw,
      pitch: goal.pitch,
      distance: goal.distance,
      target: goal.target.clone(),
    };
    let userOrbited = false;

    const updateCameraFromOrbit = () => {
      const cosP = Math.cos(current.pitch);
      camera.position.set(
        current.target.x + current.distance * cosP * Math.sin(current.yaw),
        Math.max(0.85, current.target.y + current.distance * Math.sin(current.pitch)),
        current.target.z + current.distance * cosP * Math.cos(current.yaw),
      );
      camera.lookAt(current.target);
      camera.updateMatrixWorld();
    };

    const syncUnits = (
      cfg: DeadlockHpBarConfig,
      currentUnits: readonly SceneUnitState[],
      selId: string,
    ) => {
      for (const unit of currentUnits) {
        const rig = rigs.get(unit.id);
        if (!rig) continue;
        const hex = teamColorHex(cfg, unit.team);
        rig.accentMat.color.set(hex);
        rig.accentMat.emissive.set(hex);
        rig.visorMat.color.set(hex);
        rig.visorMat.emissive.set(hex);
        rig.groundRingMat.color.set(hex);
        rig.shieldShellMat.color.set(cfg.shieldColor);
        rig.shieldShellMat.emissive.set(cfg.shieldColor);
        rig.shieldBandMat.color.set(cfg.shieldColor);
        rig.shieldMesh.visible = unit.shield > 0;
        rig.healMat.color.set(cfg.healingColor);
        rig.healRing.visible = unit.healAmt > 0;
        rig.selectRingMat.opacity = unit.id === selId ? 0.72 : 0;

        if (unit.wiggleEpoch !== rig.lastWiggleEpoch) {
          rig.lastWiggleEpoch = unit.wiggleEpoch;
          rig.recoil = 1;
          rig.hitFlash = 1;
        }
      }
    };

    applyLighting(propsRef.current.backdropId);
    syncUnits(propsRef.current.config, propsRef.current.units, propsRef.current.selectedUnitId);
    updateCameraFromOrbit();

    const resize = () => {
      const w = Math.max(host.clientWidth, 1);
      const h = Math.max(host.clientHeight, 1);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    ro?.observe(host);

    // Pointer orbit, hover raycast, and click-to-hit
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let drag: {
      pointerId: number;
      startX: number;
      startY: number;
      lastX: number;
      lastY: number;
      moved: boolean;
    } | null = null;

    const pickUnitAt = (clientX: number, clientY: number): string | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObjects(allHitMeshes, false);
      const hit = hits[0]?.object;
      return typeof hit?.userData.unitId === "string" ? hit.userData.unitId : null;
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      renderer.domElement.setPointerCapture(e.pointerId);
      drag = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        moved: false,
      };
    };

    const onPointerMove = (e: PointerEvent) => {
      if (drag && drag.pointerId === e.pointerId) {
        const dx = e.clientX - drag.lastX;
        const dy = e.clientY - drag.lastY;
        drag.lastX = e.clientX;
        drag.lastY = e.clientY;
        if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 4) {
          drag.moved = true;
        }
        if (drag.moved) {
          goal.yaw = Math.max(-1.05, Math.min(1.05, goal.yaw - dx * 0.0065));
          goal.pitch = Math.max(0.04, Math.min(0.68, goal.pitch + dy * 0.005));
          if (!userOrbited) {
            userOrbited = true;
            propsRef.current.onOrbitDirtyChange?.(true);
          }
        }
        return;
      }
      const picked = pickUnitAt(e.clientX, e.clientY);
      setHoveredUnitId((prev) => (prev === picked ? prev : picked));
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!drag || drag.pointerId !== e.pointerId) return;
      const wasClick = !drag.moved;
      if (renderer.domElement.hasPointerCapture(e.pointerId)) {
        renderer.domElement.releasePointerCapture(e.pointerId);
      }
      drag = null;
      if (wasClick) {
        const picked = pickUnitAt(e.clientX, e.clientY);
        if (picked) {
          propsRef.current.onSelectAndHit(picked);
        }
      }
    };

    const onPointerLeave = () => {
      setHoveredUnitId(null);
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = Math.exp(Math.sign(e.deltaY) * 0.08);
      const minD = propsRef.current.viewMode === "closeup" ? 2.9 : 6.2;
      const maxD = propsRef.current.viewMode === "closeup" ? 9.5 : 26.0;
      goal.distance = Math.max(minD, Math.min(maxD, goal.distance * factor));
      if (!userOrbited) {
        userOrbited = true;
        propsRef.current.onOrbitDirtyChange?.(true);
      }
    };

    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointermove", onPointerMove);
    renderer.domElement.addEventListener("pointerup", onPointerUp);
    renderer.domElement.addEventListener("pointercancel", onPointerUp);
    renderer.domElement.addEventListener("pointerleave", onPointerLeave);
    renderer.domElement.addEventListener("wheel", onWheel, { passive: false });

    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const projVec = new THREE.Vector3();
    const worldAnchor = new THREE.Vector3();
    let rafId = 0;
    let runningLoop = propsRef.current.active;
    let lastTime = performance.now();

    const projectOverlays = () => {
      const w = host.clientWidth;
      const h = host.clientHeight;
      if (w <= 0 || h <= 0) return;

      const { viewMode: vm, selectedUnitId: selId } = propsRef.current;

      for (const rig of rigs.values()) {
        const el = overlayRefs.current.get(rig.id);
        if (!el) continue;

        const isFocused = vm !== "closeup" || rig.id === selId;
        if (!isFocused) {
          el.style.opacity = "0";
          el.style.pointerEvents = "none";
          continue;
        }

        worldAnchor.set(rig.basePos.x, rig.barHeight, rig.basePos.z);
        projVec.copy(worldAnchor).project(camera);

        if (projVec.z >= 1 || projVec.z <= -1) {
          el.style.opacity = "0";
          el.style.pointerEvents = "none";
          continue;
        }

        const x = (projVec.x * 0.5 + 0.5) * w;
        const y = (-projVec.y * 0.5 + 0.5) * h;
        const dist = Math.max(1.5, camera.position.distanceTo(worldAnchor));
        const depthScale =
          vm === "closeup"
            ? Math.max(1.25, Math.min(1.85, 7.6 / dist))
            : Math.max(0.68, Math.min(1.16, 12.8 / dist));

        el.style.opacity = "1";
        el.style.pointerEvents = "auto";
        el.style.zIndex = String(Math.max(2, Math.round(1000 - dist * 10)));
        el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -100%) scale(${depthScale.toFixed(3)})`;
      }
    };

    const tick = (now: number) => {
      if (!runningLoop) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      const elapsed = now * 0.001;

      // Smoothly interpolate camera towards goal
      const lerpFactor = Math.min(1, dt * 8.5);
      current.yaw += (goal.yaw - current.yaw) * lerpFactor;
      current.pitch += (goal.pitch - current.pitch) * lerpFactor;
      current.distance += (goal.distance - current.distance) * lerpFactor;
      current.target.lerp(goal.target, lerpFactor);
      updateCameraFromOrbit();

      // Animate units (subtle breathing, hit recoil, shield spin, heal pulse)
      for (const rig of rigs.values()) {
        if (rig.recoil > 0.001) {
          rig.recoil = Math.max(0, rig.recoil - dt * 5.2);
          rig.body.position.z = -rig.recoil * 0.22;
          rig.body.rotation.x = -rig.recoil * 0.14;
        } else {
          rig.body.position.z = 0;
          rig.body.rotation.x = 0;
        }

        if (rig.hitFlash > 0.001) {
          rig.hitFlash = Math.max(0, rig.hitFlash - dt * 4.5);
          rig.bodyMat.emissive.setHex(0xffffff);
          rig.bodyMat.emissiveIntensity = rig.hitFlash * 0.35;
        } else {
          rig.bodyMat.emissiveIntensity = 0;
        }

        if (!reducedMotion) {
          rig.body.position.y = Math.sin(elapsed * 2.1 + rig.bobPhase) * 0.032;
          if (rig.shieldMesh.visible) {
            rig.shieldMesh.rotation.y = elapsed * 0.45;
          }
          if (rig.healRing.visible) {
            const cycle = (elapsed * 1.35) % 1;
            rig.healRing.position.y = 0.15 + cycle * 1.45;
            rig.healMat.opacity = (1 - cycle) * 0.78;
          }
        }
      }

      if (motes.visible && !reducedMotion) {
        motes.rotation.y = Math.sin(elapsed * 0.22) * 0.08;
        motes.position.y = Math.sin(elapsed * 0.9) * 0.18;
      }

      renderer.render(scene, camera);
      projectOverlays();
      rafId = window.requestAnimationFrame(tick);
    };

    // Render one immediate frame so overlays are positioned on first paint
    renderer.render(scene, camera);
    projectOverlays();

    if (runningLoop) {
      rafId = window.requestAnimationFrame(tick);
    }

    sceneApiRef.current = {
      applyLighting,
      syncUnits,
      setGoal: (nextGoal, snap = false) => {
        goal.yaw = nextGoal.yaw;
        goal.pitch = nextGoal.pitch;
        goal.distance = nextGoal.distance;
        goal.target.copy(nextGoal.target);
        userOrbited = false;
        propsRef.current.onOrbitDirtyChange?.(false);
        if (snap) {
          current.yaw = goal.yaw;
          current.pitch = goal.pitch;
          current.distance = goal.distance;
          current.target.copy(goal.target);
          updateCameraFromOrbit();
          renderer.render(scene, camera);
          projectOverlays();
        }
      },
      setActive: (isActive) => {
        if (isActive && !runningLoop) {
          runningLoop = true;
          lastTime = performance.now();
          rafId = window.requestAnimationFrame(tick);
        } else if (!isActive && runningLoop) {
          runningLoop = false;
          window.cancelAnimationFrame(rafId);
        }
      },
    };

    return () => {
      runningLoop = false;
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      renderer.domElement.removeEventListener("pointercancel", onPointerUp);
      renderer.domElement.removeEventListener("pointerleave", onPointerLeave);
      renderer.domElement.removeEventListener("wheel", onWheel);
      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Points) {
          obj.geometry.dispose();
          if (Array.isArray(obj.material)) {
            for (const m of obj.material) m.dispose();
          } else {
            obj.material.dispose();
          }
        }
      });
      renderer.dispose();
      renderer.domElement.remove();
      sceneApiRef.current = null;
    };
  }, []);

  useEffect(() => {
    sceneApiRef.current?.applyLighting(backdropId);
  }, [backdropId]);

  useEffect(() => {
    sceneApiRef.current?.syncUnits(config, units, selectedUnitId);
  }, [config, units, selectedUnitId]);

  useEffect(() => {
    const selected = propsRef.current.units.find((u) => u.id === selectedUnitId);
    const snap = cameraResetSeq < 0;
    sceneApiRef.current?.setGoal(defaultCameraGoal(viewMode, selected), snap);
  }, [viewMode, selectedUnitId, cameraResetSeq]);

  useEffect(() => {
    sceneApiRef.current?.setActive(active);
  }, [active]);

  return (
    <div
      data-testid="hpbar-3d-viewport"
      className={`hpbar-3d-viewport ${hoveredUnitId ? "cursor-pointer" : "cursor-grab active:cursor-grabbing"}`}
    >
      <div ref={hostRef} className="hpbar-3d-canvas-host" aria-hidden="true" />

      <div className="hpbar-3d-overlay-layer">
        {units.map((unit) => {
          const isSelected = unit.id === selectedUnitId;
          const isCloseupFocused = viewMode === "closeup" && isSelected;
          return (
            <div
              key={unit.id}
              ref={(node) => {
                if (node) overlayRefs.current.set(unit.id, node);
                else overlayRefs.current.delete(unit.id);
              }}
              className="hpbar-3d-anchor"
            >
              <button
                type="button"
                data-testid={isCloseupFocused ? "hpbar-closeup-target" : `hpbar-target-${unit.id}`}
                onClick={() => onSelectAndHit(unit.id)}
                title={`Click to deal damage to ${unit.heroName}`}
                aria-label={`Deal damage to ${unit.team} ${unit.heroName} (${unit.hp} of ${hpPool} HP)`}
                className={`hpbar-3d-hit ${isSelected ? "hpbar-3d-hit-selected" : ""}`}
              >
                <HpBarVisual
                  config={config}
                  team={unit.team}
                  hp={unit.hp}
                  trailHp={unit.trailHp}
                  maxHp={hpPool}
                  shield={unit.shield}
                  healAmt={unit.healAmt}
                  wiggling={unit.wiggling}
                  wiggleEpoch={unit.wiggleEpoch}
                  recentlyHit={unit.recentlyHit}
                  playerName={unit.playerName}
                  heroName={unit.heroName}
                />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
