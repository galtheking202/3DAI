"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { boundsOf, createStage, type Stage } from "./stage";
import {
  bindMeasureClicks,
  createMeasureOverlay,
  pickMesh,
  pointerNdc,
  type MeasureOverlay,
} from "./measure";
import type { Vec3 } from "@/lib/scale";

/**
 * glTF/GLB renderer. Lit with a generated room environment rather than an HDR
 * file so there is no second asset to fetch, and PBR materials (the sample
 * captures use sheen/clearcoat) still read correctly.
 */
export default function MeshCanvas({
  url,
  sizeBytes,
  onProgress,
  onReady,
  onError,
  resetSignal,
  interactive = true,
  navigation = "orbit",
  measureMode = false,
  measurePoints = null,
  measureLabel = null,
  onMeasurePick,
  onBounds,
}: {
  url: string;
  sizeBytes: number | null;
  onProgress: (fraction: number) => void;
  onReady: () => void;
  onError: (message: string) => void;
  resetSignal: number;
  interactive?: boolean;
  navigation?: "orbit" | "walk";
  measureMode?: boolean;
  measurePoints?: { p1: Vec3 | null; p2: Vec3 | null } | null;
  measureLabel?: string | null;
  onMeasurePick?: (point: Vec3 | null) => void;
  onBounds?: (size: Vec3) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Stage | null>(null);
  const overlayRef = useRef<MeasureOverlay | null>(null);
  const rootRef = useRef<THREE.Object3D | null>(null);
  const measureModeRef = useRef(measureMode);
  const onPickRef = useRef(onMeasurePick);
  measureModeRef.current = measureMode;
  onPickRef.current = onMeasurePick;
  const [badge, setBadge] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;
    const stage = createStage(container, { interactive, navigation });
    stageRef.current = stage;
    const overlay = createMeasureOverlay(stage);
    overlayRef.current = overlay;

    const pmrem = new THREE.PMREMGenerator(stage.renderer);
    const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    stage.scene.environment = envRT.texture;

    const unbind = bindMeasureClicks(
      stage.canvas,
      () => measureModeRef.current,
      (x, y) => {
        const root = rootRef.current;
        if (!root) return;
        const hit = pickMesh(stage, pointerNdc(stage.canvas, x, y), root);
        onPickRef.current?.(
          hit ? [hit.point.x, hit.point.y, hit.point.z] : null,
        );
      },
    );

    const loader = new GLTFLoader();
    loader.load(
      url,
      (gltf) => {
        if (cancelled) return;
        rootRef.current = gltf.scene;
        stage.scene.add(gltf.scene);
        const box = boundsOf(gltf.scene);
        stage.frame(box);
        const size = box.getSize(new THREE.Vector3());
        onBounds?.([size.x, size.y, size.z]);
        onReady();
      },
      (event) => {
        if (cancelled) return;
        const total = event.total || sizeBytes || 0;
        if (total > 0) onProgress(Math.min(event.loaded / total, 1));
      },
      (err) => {
        if (cancelled) return;
        onError(err instanceof Error ? err.message : "Could not load the model");
      },
    );

    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      setBadge(overlay.midpointScreen());
    };
    tick();

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      unbind();
      overlay.dispose();
      envRT.dispose();
      pmrem.dispose();
      stage.dispose();
      stageRef.current = null;
      overlayRef.current = null;
      rootRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, navigation]);

  useEffect(() => {
    if (resetSignal > 0) stageRef.current?.reset();
  }, [resetSignal]);

  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    const p1 = measurePoints?.p1
      ? new THREE.Vector3(...measurePoints.p1)
      : null;
    const p2 = measurePoints?.p2
      ? new THREE.Vector3(...measurePoints.p2)
      : null;
    overlay.setPoints(p1, p2);
  }, [measurePoints]);

  return (
    <div className="relative h-full w-full">
      <div ref={containerRef} className="h-full w-full" />
      {measureLabel && badge ? (
        <div
          className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2 rounded bg-neutral-900 px-1.5 py-0.5 text-[10px] font-medium text-white"
          style={{ left: badge.x, top: badge.y }}
        >
          {measureLabel}
        </div>
      ) : null}
    </div>
  );
}
