/**
 * Two-point picking and overlay for the mesh / splat viewer.
 * Mesh hits use THREE.Raycaster; splats use Spark's SplatMesh.raycast, with a
 * nearest-splat fallback when the ray glances past a thin surface.
 */
import * as THREE from "three";
import type { Stage } from "./stage";

export type PickHit = {
  point: THREE.Vector3;
  object: THREE.Object3D;
};

const MARKER_NAME = "measure-overlay";

export function pointerNdc(
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number,
): THREE.Vector2 {
  const rect = canvas.getBoundingClientRect();
  return new THREE.Vector2(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1,
  );
}

export function pickMesh(
  stage: Stage,
  ndc: THREE.Vector2,
  root: THREE.Object3D,
): PickHit | null {
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(ndc, stage.camera);
  const hits = raycaster.intersectObject(root, true).filter((h) => h.object.visible);
  const hit = hits[0];
  return hit ? { point: hit.point.clone(), object: hit.object } : null;
}

export function pickSplat(
  stage: Stage,
  ndc: THREE.Vector2,
  mesh: THREE.Object3D,
): PickHit | null {
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(ndc, stage.camera);
  const intersects: { distance: number; point: THREE.Vector3; object: THREE.Object3D }[] =
    [];
  const splat = mesh as THREE.Object3D & {
    raycast?: (
      raycaster: THREE.Raycaster,
      intersects: { distance: number; point: THREE.Vector3; object: THREE.Object3D }[],
    ) => void;
    forEachSplat?: (
      cb: (index: number, center: THREE.Vector3) => void,
    ) => void;
  };
  splat.raycast?.(raycaster, intersects);
  if (intersects.length > 0) {
    intersects.sort((a, b) => a.distance - b.distance);
    return { point: intersects[0]!.point.clone(), object: mesh };
  }

  // Fallback: nearest splat centre to the camera ray, if it is close enough.
  if (!splat.forEachSplat) return null;
  let bestDist = Infinity;
  let bestPoint: THREE.Vector3 | null = null;
  const ray = raycaster.ray;
  splat.forEachSplat((_i, center) => {
    const world = center.clone();
    mesh.localToWorld(world);
    const dist = ray.distanceToPoint(world);
    if (dist < bestDist) {
      bestDist = dist;
      bestPoint = world;
    }
  });
  if (!bestPoint || bestDist > 0.08) return null;
  return { point: bestPoint, object: mesh };
}

export type MeasureOverlay = {
  setPoints: (p1: THREE.Vector3 | null, p2: THREE.Vector3 | null) => void;
  midpointScreen: () => { x: number; y: number } | null;
  dispose: () => void;
};

export function createMeasureOverlay(stage: Stage): MeasureOverlay {
  const group = new THREE.Group();
  group.name = MARKER_NAME;
  stage.scene.add(group);

  const pinMat = new THREE.MeshBasicMaterial({
    color: 0xdc2626,
    depthTest: false,
  });
  const pinGeo = new THREE.SphereGeometry(1, 16, 12);
  const pinA = new THREE.Mesh(pinGeo, pinMat);
  const pinB = new THREE.Mesh(pinGeo, pinMat.clone());
  pinA.visible = false;
  pinB.visible = false;
  pinA.renderOrder = 10;
  pinB.renderOrder = 10;
  group.add(pinA, pinB);

  const lineGeo = new THREE.BufferGeometry();
  const line = new THREE.Line(
    lineGeo,
    new THREE.LineBasicMaterial({ color: 0xdc2626, depthTest: false }),
  );
  line.visible = false;
  line.renderOrder = 9;
  group.add(line);

  let p1: THREE.Vector3 | null = null;
  let p2: THREE.Vector3 | null = null;

  const pinScale = () => {
    const dist = stage.camera.position.distanceTo(stage.controls.target);
    return Math.max(dist * 0.022, 0.014);
  };

  const setPoints = (a: THREE.Vector3 | null, b: THREE.Vector3 | null) => {
    p1 = a;
    p2 = b;
    const s = pinScale();
    pinA.visible = Boolean(a);
    pinB.visible = Boolean(b);
    if (a) {
      pinA.position.copy(a);
      pinA.scale.setScalar(s);
    }
    if (b) {
      pinB.position.copy(b);
      pinB.scale.setScalar(s);
    }
    if (a && b) {
      lineGeo.setFromPoints([a, b]);
      line.visible = true;
    } else {
      line.visible = false;
    }
  };

  const midpointScreen = () => {
    if (!p1 || !p2) return null;
    const mid = p1.clone().add(p2).multiplyScalar(0.5);
    mid.project(stage.camera);
    const canvas = stage.canvas;
    return {
      x: (mid.x * 0.5 + 0.5) * canvas.clientWidth,
      y: (-mid.y * 0.5 + 0.5) * canvas.clientHeight,
    };
  };

  const dispose = () => {
    stage.scene.remove(group);
    pinGeo.dispose();
    pinMat.dispose();
    (pinB.material as THREE.Material).dispose();
    lineGeo.dispose();
    (line.material as THREE.Material).dispose();
  };

  return { setPoints, midpointScreen, dispose };
}

/** Click-without-drag helper so orbiting does not drop a pin. */
export function bindMeasureClicks(
  canvas: HTMLCanvasElement,
  enabled: () => boolean,
  onClick: (clientX: number, clientY: number) => void,
): () => void {
  let down: { x: number; y: number } | null = null;
  const onDown = (e: PointerEvent) => {
    if (!enabled()) return;
    down = { x: e.clientX, y: e.clientY };
  };
  const onUp = (e: PointerEvent) => {
    if (!enabled() || !down) return;
    const dx = e.clientX - down.x;
    const dy = e.clientY - down.y;
    down = null;
    if (dx * dx + dy * dy > 25) return;
    onClick(e.clientX, e.clientY);
  };
  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointerup", onUp);
  return () => {
    canvas.removeEventListener("pointerdown", onDown);
    canvas.removeEventListener("pointerup", onUp);
  };
}
