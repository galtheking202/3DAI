/**
 * Scene asset upload rules. No "server-only" marker: the generation worker
 * never uploads, but route handlers stay thin by calling these helpers.
 */
import type { Scene, SceneStatus } from "@prisma/client";
import { db } from "@/lib/db";
import {
  deleteObject,
  headObject,
  keyBelongsToScene,
} from "@/lib/storage";
import {
  assetTypeForMime,
  maxBytesForType,
  MAX_ASSETS_PER_SCENE,
} from "@/lib/upload";
import { serializeAsset } from "@/lib/scenes";

export type AssetResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: number; error: string };

/** DRAFT scenes accept the original capture; READY scenes accept sharpen extras. */
export function canUploadAssets(status: SceneStatus): boolean {
  return status === "DRAFT" || status === "READY";
}

export async function confirmSceneAsset(
  scene: Scene,
  input: { key: string; contentType: string },
): Promise<AssetResult<ReturnType<typeof serializeAsset>>> {
  if (!canUploadAssets(scene.status)) {
    return { ok: false, code: 409, error: "Scene is no longer editable" };
  }
  if (!keyBelongsToScene(input.key, scene.id)) {
    return { ok: false, code: 400, error: "Key does not belong to this scene" };
  }

  const existing = await db.asset.findFirst({
    where: { sceneId: scene.id, storageKey: input.key },
  });
  if (existing) return { ok: true, value: serializeAsset(existing) };

  const head = await headObject(input.key);
  if (!head) {
    return { ok: false, code: 409, error: "Upload not found in storage" };
  }

  const mimeType = head.contentType ?? input.contentType;
  const type = assetTypeForMime(mimeType);
  if (!type) {
    await deleteObject(input.key);
    return { ok: false, code: 415, error: "Unsupported file type" };
  }
  if (head.sizeBytes <= 0 || head.sizeBytes > maxBytesForType(type)) {
    await deleteObject(input.key);
    return { ok: false, code: 413, error: "File is empty or too large" };
  }

  const count = await db.asset.count({ where: { sceneId: scene.id } });
  if (count >= MAX_ASSETS_PER_SCENE) {
    await deleteObject(input.key);
    return {
      ok: false,
      code: 409,
      error: `A scene can hold at most ${MAX_ASSETS_PER_SCENE} files`,
    };
  }

  const asset = await db.asset.create({
    data: {
      sceneId: scene.id,
      type,
      storageKey: input.key,
      mimeType,
      sizeBytes: BigInt(head.sizeBytes),
      position: count,
    },
  });
  return { ok: true, value: serializeAsset(asset) };
}
