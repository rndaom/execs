import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { Held, headCovered, solveLeg } from "./cast";

const hip = new THREE.Vector3(0, 1, 0);
const knee = new THREE.Vector3(0, 0.55, 0.08);
const ankle = new THREE.Vector3(0, 0.1, 0);

/** Where the knee and ankle end up after the two turns. */
function bend(target: THREE.Vector3) {
  const hipTurn = new THREE.Quaternion();
  const kneeTurn = new THREE.Quaternion();
  solveLeg(hip, knee, ankle, target, hipTurn, kneeTurn);
  const shin = ankle.clone().sub(knee).applyQuaternion(kneeTurn);
  const newKnee = knee.clone().sub(hip).applyQuaternion(hipTurn).add(hip);
  return { knee: newKnee, ankle: shin.applyQuaternion(hipTurn).add(newKnee) };
}

describe("Held", () => {
  it("lets a weapon go without the picture its body still wears", () => {
    const gone: string[] = [];
    const picture = (name: string) => {
      const texture = new THREE.Texture();
      texture.addEventListener("dispose", () => gone.push(name));
      return texture;
    };
    const [shared, own] = [picture("shared"), picture("own")];
    const body = new Held();
    const weapon = new Held(body);
    body.add(shared);
    expect(weapon.add(shared)).toBe(shared);
    weapon.add(own);
    expect([...weapon.pictures()]).toEqual([own]);
    weapon.dispose();
    expect(gone).toEqual(["own"]);
    body.dispose();
    expect(gone).toEqual(["own", "shared"]);
  });
});

describe("headCovered", () => {
  /** A tube along the way a figure faces, held `x` to its left and `y` high. */
  const tube = (x: number, y: number) => {
    const shape = new THREE.BoxGeometry(0.3, 0.4, 1.2).translate(x, y, 0.3);
    const count = shape.getAttribute("position").count;
    const joints = new THREE.Uint16BufferAttribute(new Uint16Array(count * 4), 4);
    const weights = Array.from({ length: count * 4 }, (_, i) => Number(i % 4 === 0));
    shape.setAttribute("skinIndex", joints);
    shape.setAttribute("skinWeight", new THREE.Float32BufferAttribute(weights, 4));
    const bone = new THREE.Bone();
    const mesh = new THREE.SkinnedMesh(shape);
    mesh.add(bone);
    mesh.bind(new THREE.Skeleton([bone]));
    mesh.updateMatrixWorld(true);
    return mesh;
  };
  const head = new THREE.Vector3(0, 1.6, 0.1);
  const same = new THREE.Matrix4();

  it("sees a tube on the shoulder hide the head from one side only", () => {
    const shoulder = [tube(-0.35, 1.68)];
    expect(headCovered(head, shoulder, same, 1.1)).toBeGreaterThan(0.9);
    expect(headCovered(head, shoulder, same, -0.7)).toBe(0);
  });

  it("leaves the head clear of a weapon held at the hip", () => {
    expect(headCovered(head, [tube(-0.35, 1)], same, 1.1)).toBe(0);
    expect(headCovered(head, [], same, 1.1)).toBe(0);
  });
});

describe("solveLeg", () => {
  it.each([
    [0, 0.2, 0],
    [0.1, 0.25, 0.05],
    [0, 0.45, -0.1],
    [-0.12, 0.13, 0.1],
  ])("puts the ankle on %s, %s, %s", (x, y, z) => {
    const target = new THREE.Vector3(x, y, z);
    expect(bend(target).ankle.distanceTo(target)).toBeLessThan(1e-4);
  });

  it("changes nothing when the ankle is already there", () => {
    const bent = bend(ankle.clone());
    expect(bent.knee.distanceTo(knee)).toBeLessThan(1e-6);
    expect(bent.ankle.distanceTo(ankle)).toBeLessThan(1e-6);
  });

  it("keeps the knee pointing the way it did", () => {
    for (let y = 0.1; y < 0.6; y += 0.05) {
      expect(bend(new THREE.Vector3(0, y, 0)).knee.z).toBeGreaterThan(0);
    }
  });

  it("moves the knee smoothly while the leg stretches out of reach", () => {
    let last = bend(new THREE.Vector3(0, 0.3, 0)).knee;
    for (let y = 0.299; y > -0.4; y -= 0.001) {
      const next = bend(new THREE.Vector3(0, y, 0));
      expect(next.knee.distanceTo(last)).toBeLessThan(0.02);
      expect(next.ankle.distanceTo(hip)).toBeLessThan(0.92);
      last = next.knee;
    }
  });
});
