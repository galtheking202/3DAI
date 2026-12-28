/**
 * Persist real-world scale on a scene. Domain rules live here so the route
 * stays a thin HTTP translator.
 */
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import {
  isScaleUnit,
  metersPerUnitFromCalibration,
  parseCalibration,
  toMeters,
  type ScaleCalibration,
  type ScaleUnit,
  type Vec3,
} from "@/lib/scale";

export type ScaleState = {
  metersPerUnit: number | null;
  scaleCalibration: ScaleCalibration | null;
};

export type ScaleResult =
  | { ok: true; value: ScaleState }
  | { ok: false; code: number; error: string };

export function scaleStateFromScene(scene: {
  metersPerUnit: number | null;
  scaleCalibration: unknown;
}): ScaleState {
  return {
    metersPerUnit: scene.metersPerUnit,
    scaleCalibration: parseCalibration(scene.scaleCalibration),
  };
}

export async function updateSceneScale(
  sceneId: string,
  userId: string,
  input:
    | { clear: true }
    | {
        p1: Vec3;
        p2: Vec3;
        realDistance: number;
        unit: ScaleUnit;
      },
): Promise<ScaleResult> {
  const scene = await db.scene.findFirst({
    where: { id: sceneId, ownerId: userId },
  });
  if (!scene) return { ok: false, code: 404, error: "Scene not found" };
  if (scene.status !== "READY") {
    return { ok: false, code: 409, error: "Generate the 3D model before setting scale" };
  }

  if ("clear" in input) {
    await db.scene.update({
      where: { id: sceneId },
      data: { metersPerUnit: null, scaleCalibration: Prisma.DbNull },
    });
    return { ok: true, value: { metersPerUnit: null, scaleCalibration: null } };
  }

  if (!isScaleUnit(input.unit)) {
    return { ok: false, code: 400, error: "Unknown unit" };
  }

  let metersPerUnit: number;
  try {
    metersPerUnit = metersPerUnitFromCalibration(
      input.p1,
      input.p2,
      input.realDistance,
      input.unit,
    );
  } catch (err) {
    return { ok: false, code: 400, error: (err as Error).message };
  }

  const calibration: ScaleCalibration = {
    p1: input.p1,
    p2: input.p2,
    realMeters: toMeters(input.realDistance, input.unit),
    unit: input.unit,
  };

  await db.scene.update({
    where: { id: sceneId },
    data: {
      metersPerUnit,
      scaleCalibration: calibration as unknown as Prisma.InputJsonValue,
    },
  });

  return { ok: true, value: { metersPerUnit, scaleCalibration: calibration } };
}
