"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { SparkRenderer, SplatMesh } from "@sparkjsdev/spark";
import { createStage, type Stage } from "./stage";
import {
  bindMeasureClicks,
  createMeasureOverlay,
  pickSplat,
  pointerNdc,
  type MeasureOverlay,
} from "./measure";
import type { Vec3 } from "@/lib/scale";

/**
 * Gaussian-splat renderer (Spark, WebGL2 — so it runs on iOS/Android without a
 * WebGPU gate). Splats are display-referred and sort-bound, so the stage runs
 * with tone mapping and MSAA off; see StageOptions.
 */
export default function SplatCanvas({
  url,
  fileType,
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
  fileType?: string;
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
  const meshRef = useRef<SplatMesh | null>(null);
  const measureModeRef = useRef(measureMode);
  const onPickRef = useRef(onMeasurePick);
  measureModeRef.current = measureMode;
  onPickRef.current = onMeasurePick;
  const [badge, setBadge] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;
    const stage = createStage(container, {
      antialias: false,
      toneMapping: false,
      interactive,
      navigation,
    });
    stageRef.current = stage;
    const overlay = createMeasureOverlay(stage);
    overlayRef.current = overlay;

    const spark = new SparkRenderer({ renderer: stage.renderer });
    stage.scene.add(spark);

    const mesh = new SplatMesh({
      url,
      fileType: fileType as never,
      raycastable: true,
      onProgress: (event: ProgressEvent) => {
        if (cancelled) return;
        const total = event.total || sizeBytes || 0;
        if (total > 0) onProgress(Math.min(event.loaded / total, 1));
      },
    });
    meshRef.current = mesh;

    const unbind = bindMeasureClicks(
      stage.canvas,
      () => measureModeRef.current,
      (x, y) => {
        const current = meshRef.current;
        if (!current) return;
        const hit = pickSplat(stage, pointerNdc(stage.canvas, x, y), current);
        onPickRef.current?.(
          hit ? [hit.point.x, hit.point.y, hit.point.z] : null,
        );
      },
    );

    mesh.initialized
      .then(() => {
        if (cancelled) return;
        stage.scene.add(mesh);
        const box = mesh.getBoundingBox(true);
        stage.frame(box);
        const size = box.getSize(new THREE.Vector3());
        onBounds?.([size.x, size.y, size.z]);
        onReady();
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        onError(err instanceof Error ? err.message : "Could not load the splat");
      });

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
      mesh.dispose();
      stage.dispose();
      stageRef.current = null;
      overlayRef.current = null;
      meshRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, fileType, navigation]);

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
