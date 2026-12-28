import { randomBytes } from "node:crypto";
import { env } from "@/lib/env";
import {
  deleteObject,
  getObjectText,
  outputKey,
  putObject,
  sceneStateKey,
} from "@/lib/storage";
import {
  PHOTO_MIME,
  atlasGridFor,
  extractVideoFrames,
  pickEvenly,
} from "./frames";
import { abortError, fetchBuffer, fetchJson, sleep } from "./http";
import {
  PermanentError,
  type Generator3D,
  type GeneratorContext,
  type GeneratorInput,
  type GeneratorOutput,
} from "./types";

const POLL_INTERVAL_MS = 8_000;
const POSE_WAIT_MS = 15 * 60_000;
const SPLAT_WAIT_MS = 45 * 60_000;
const MESH_WAIT_MS = 20 * 60_000;
const MAX_FRAMES = 64;
const MAX_INLINE_BYTES = 9 * 1024 * 1024;

type AtlasAsset = { id: string; state?: string };
type AtlasOp = {
  id: string;
  done: boolean;
  error?: { message?: string; code?: string } | null;
  response?: unknown;
};

type PosedFrame = {
  imageAsset?: { assetId?: string; url?: string };
  camera?: unknown;
  depth?: unknown;
};

type PoseResponse = { frames?: PosedFrame[] };
type SplatResponse = {
  refinedSplats?: Record<string, { assetId?: string; url?: string }>;
  draftSplat?: { assetId?: string; url?: string };
};
type MeshResponse = { mesh?: { assetId?: string; url?: string } };

type Marker = {
  fingerprint: string;
  poseOp?: string;
  splatOp?: string;
  meshOp?: string;
  imageAssetIds?: string[];
};

/**
 * World Labs Atlas API v2 indoor pipeline:
 *   stills (≤64) → images2PosedRGBD (refinePoses) → posedImages2Splats → SPZ
 *   optional splats2Mesh → GLB.
 *
 * Atlas is a reconstruction-plus-generation model: it can invent uncaptured
 * areas, so outputs are tagged `hybrid`. Asset URLs expire after 24 h; the
 * SPZ/GLB is copied into app storage immediately. Operation ids are saved
 * under the scene state prefix so a retry resumes rather than paying twice.
 */
export class AtlasGenerator implements Generator3D {
  readonly name = "atlas";

  private headers(extra?: Record<string, string>): Record<string, string> {
    if (!env.ATLAS_API_KEY) {
      throw new PermanentError("ATLAS_API_KEY is required to run the Atlas engine");
    }
    return {
      "WLT-Api-Key": env.ATLAS_API_KEY,
      "Content-Type": "application/json",
      ...extra,
    };
  }

  async generate(
    input: GeneratorInput,
    ctx: GeneratorContext,
  ): Promise<GeneratorOutput[]> {
    this.headers();
    const frames = await this.collectFrames(input, ctx);
    if (frames.length < 2) {
      throw new PermanentError(
        "Atlas needs at least 2 overlapping photos (or a walkthrough video ffmpeg can read). Extract sharp stills covering the space.",
      );
    }

    const fingerprint = [
      ...frames.map((f) => f.name),
      env.ATLAS_REFINE,
      env.ATLAS_MESH,
    ].join("|");
    const markerKey = sceneStateKey(input.sceneId, "atlas-ops.json");
    let marker = (await readMarker(markerKey)) ?? { fingerprint };
    if (marker.fingerprint !== fingerprint) marker = { fingerprint };

    if (!marker.imageAssetIds || marker.imageAssetIds.length !== frames.length) {
      ctx.log(`atlas: uploading ${frames.length} frame(s)`);
      marker.imageAssetIds = [];
      for (const frame of frames) {
        if (ctx.signal.aborted) throw abortError();
        marker.imageAssetIds.push(await this.uploadImage(frame, ctx));
      }
      await writeMarker(markerKey, marker);
    }

    if (!marker.poseOp) {
      const grid = atlasGridFor(1280, 720);
      ctx.log("atlas: submitting images2PosedRGBD (refinePoses: true)");
      const op = await this.submit(
        "images2PosedRGBD",
        {
          frames: marker.imageAssetIds.map((assetId) => ({
            imageAsset: { assetId },
          })),
          refinePoses: true,
          targetResolution: grid,
        },
        `${input.sceneId}-pose-${fingerprint.slice(0, 24)}`,
        ctx,
      );
      marker.poseOp = op.id;
      await writeMarker(markerKey, marker);
    } else {
      ctx.log(`atlas: resuming pose operation ${marker.poseOp}`);
    }

    const poseOp = await this.wait(marker.poseOp, POSE_WAIT_MS, ctx);
    const posed = (poseOp.response as PoseResponse | undefined)?.frames ?? [];
    if (posed.length < 2) {
      throw new PermanentError("Atlas pose step returned fewer than 2 frames");
    }

    const posedFrames = posed
      .filter((f) => f.imageAsset?.assetId && f.camera && f.depth)
      .map((f) => ({
        imageAsset: { assetId: f.imageAsset!.assetId },
        camera: f.camera,
        depth: f.depth,
      }));
    if (posedFrames.length < 2) {
      throw new PermanentError("Atlas pose step returned incomplete posed frames");
    }

    if (!marker.splatOp) {
      ctx.log(
        `atlas: submitting posedImages2Splats (${env.ATLAS_REFINE ? "refined" : "draft"}, ${posedFrames.length} frames)`,
      );
      const op = await this.submit(
        "posedImages2Splats",
        {
          posedFrames,
          refine: env.ATLAS_REFINE,
          enhancePrompt: false,
        },
        `${input.sceneId}-splat-${fingerprint.slice(0, 24)}`,
        ctx,
      );
      marker.splatOp = op.id;
      await writeMarker(markerKey, marker);
    } else {
      ctx.log(`atlas: resuming splat operation ${marker.splatOp}`);
    }

    const splatOp = await this.wait(marker.splatOp, SPLAT_WAIT_MS, ctx);
    const splatRes = splatOp.response as SplatResponse | undefined;
    const splatAsset = pickSplatAsset(splatRes, env.ATLAS_REFINE);
    if (!splatAsset?.url && !splatAsset?.assetId) {
      throw new Error("Atlas splat run returned no SPZ asset");
    }

    ctx.log("atlas: downloading SPZ into app storage");
    const spz = await this.downloadAsset(splatAsset!, ctx);
    const spzKey = outputKey(input.sceneId, "spz");
    await putObject(spzKey, spz, "application/octet-stream");

    const outputs: GeneratorOutput[] = [
      {
        format: "SPZ",
        storageKey: spzKey,
        meta: {
          generator: "atlas",
          fidelity: "hybrid",
          poseOperation: marker.poseOp,
          splatOperation: marker.splatOp,
          frameCount: posedFrames.length,
          refined: env.ATLAS_REFINE,
          kind: input.kind,
          bytes: spz.length,
          note: "3D visualization, not a measurement — Atlas may fill uncaptured areas",
        },
      },
    ];

    if (env.ATLAS_MESH && splatAsset?.assetId) {
      try {
        if (!marker.meshOp) {
          ctx.log("atlas: submitting splats2Mesh");
          const cameras =
            input.kind === "APARTMENT" ? "auto_anchors" : "exterior_sphere";
          const op = await this.submit(
            "splats2Mesh",
            {
              splatAsset: { assetId: splatAsset.assetId },
              cameras,
              textureMode: "image_texture",
            },
            `${input.sceneId}-mesh-${fingerprint.slice(0, 24)}`,
            ctx,
          );
          marker.meshOp = op.id;
          await writeMarker(markerKey, marker);
        }
        const meshOp = await this.wait(marker.meshOp, MESH_WAIT_MS, ctx);
        const mesh = (meshOp.response as MeshResponse | undefined)?.mesh;
        if (mesh) {
          const glb = await this.downloadAsset(mesh, ctx);
          const glbKey = outputKey(input.sceneId, "glb");
          await putObject(glbKey, glb, "model/gltf-binary");
          outputs.push({
            format: "GLB",
            storageKey: glbKey,
            meta: {
              generator: "atlas",
              fidelity: "hybrid",
              meshOperation: marker.meshOp,
              kind: input.kind,
              bytes: glb.length,
            },
          });
        }
      } catch (err) {
        ctx.log(`atlas: mesh step skipped (${(err as Error).message})`);
      }
    }

    await deleteObject(markerKey);
    return outputs;
  }

  private async collectFrames(
    input: GeneratorInput,
    ctx: GeneratorContext,
  ): Promise<{ name: string; bytes: Buffer; mimeType: string }[]> {
    const photos = input.assets.filter(
      (a) => a.type === "IMAGE" && PHOTO_MIME.has(a.mimeType),
    );
    const frames: { name: string; bytes: Buffer; mimeType: string }[] = [];

    for (const photo of pickEvenly(photos, MAX_FRAMES)) {
      if (ctx.signal.aborted) throw abortError();
      const bytes = await fetchBuffer(photo.url, ctx.signal, "atlas photo fetch");
      frames.push({
        name: photo.storageKey,
        bytes,
        mimeType: photo.mimeType,
      });
    }

    if (frames.length < MAX_FRAMES) {
      const video = input.assets.find((a) => a.type === "VIDEO");
      if (video) {
        ctx.log("atlas: extracting frames from walkthrough video");
        const buf = await fetchBuffer(video.url, ctx.signal, "atlas video fetch");
        const extracted = await extractVideoFrames(buf, {
          fps: 2,
          maxFrames: MAX_FRAMES - frames.length,
          signal: ctx.signal,
        });
        if (extracted.length === 0 && frames.length === 0) {
          ctx.log("atlas: ffmpeg unavailable or produced no frames");
        }
        for (const f of extracted) {
          frames.push({ name: f.name, bytes: f.bytes, mimeType: f.mimeType });
        }
      }
    }

    return pickEvenly(frames, MAX_FRAMES);
  }

  private async uploadImage(
    frame: { name: string; bytes: Buffer; mimeType: string },
    ctx: GeneratorContext,
  ): Promise<string> {
    if (frame.bytes.length < MAX_INLINE_BYTES) {
      const created = await fetchJson<AtlasAsset>(
        `${env.ATLAS_API_BASE}/assets`,
        {
          method: "POST",
          headers: this.headers(),
          body: JSON.stringify({
            asset: {
              displayName: frame.name.slice(-80),
              base64: frame.bytes.toString("base64"),
            },
          }),
        },
        ctx.signal,
        "Atlas",
      );
      if (!created.id) throw new Error("Atlas asset create returned no id");
      return created.id;
    }

    const created = await fetchJson<AtlasAsset>(
      `${env.ATLAS_API_BASE}/assets`,
      {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ asset: { displayName: frame.name.slice(-80) } }),
      },
      ctx.signal,
      "Atlas",
    );
    const upload = await fetchJson<{
      uploadUrl: string;
      method?: string;
      headers?: Record<string, string>;
    }>(
      `${env.ATLAS_API_BASE}/assets/${created.id}:createUploadUrl`,
      {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({
          contentType: frame.mimeType,
          contentLength: frame.bytes.length,
        }),
      },
      ctx.signal,
      "Atlas",
    );
    const put = await fetch(upload.uploadUrl, {
      method: upload.method ?? "PUT",
      headers: upload.headers,
      body: frame.bytes as unknown as BodyInit,
      signal: ctx.signal,
    });
    if (!put.ok) throw new Error(`Atlas upload PUT -> ${put.status}`);
    await fetchJson(
      `${env.ATLAS_API_BASE}/assets/${created.id}:completeUpload`,
      { method: "POST", headers: this.headers(), body: "{}" },
      ctx.signal,
      "Atlas",
    );
    return created.id;
  }

  private async submit(
    task: string,
    body: unknown,
    idempotency: string,
    ctx: GeneratorContext,
  ): Promise<AtlasOp> {
    const key = idempotency.replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 128);
    return fetchJson<AtlasOp>(
      `${env.ATLAS_API_BASE}/tasks:${task}`,
      {
        method: "POST",
        headers: this.headers({
          "Idempotency-Key": key || randomBytes(8).toString("hex"),
        }),
        body: JSON.stringify(body),
      },
      ctx.signal,
      "Atlas",
    );
  }

  private async wait(
    opId: string,
    maxWaitMs: number,
    ctx: GeneratorContext,
  ): Promise<AtlasOp> {
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() <= deadline) {
      if (ctx.signal.aborted) throw abortError();
      let op: AtlasOp;
      try {
        op = await fetchJson<AtlasOp>(
          `${env.ATLAS_API_BASE}/operations/${opId}`,
          { headers: this.headers() },
          ctx.signal,
          "Atlas",
        );
      } catch (err) {
        if (ctx.signal.aborted) throw abortError();
        ctx.log(`atlas: poll error, retrying (${(err as Error).message})`);
        await sleep(POLL_INTERVAL_MS, ctx.signal);
        continue;
      }
      if (op.done && op.error) {
        throw new PermanentError(
          `Atlas operation failed: ${op.error.message ?? op.error.code ?? "no detail"}`,
        );
      }
      if (op.done) return op;
      await sleep(POLL_INTERVAL_MS, ctx.signal);
    }
    throw new Error(`Atlas operation ${opId} did not finish within ${maxWaitMs / 60_000} min`);
  }

  private async downloadAsset(
    asset: { assetId?: string; url?: string },
    ctx: GeneratorContext,
  ): Promise<Buffer> {
    if (asset.url) {
      try {
        return await fetchBuffer(asset.url, ctx.signal, "Atlas asset download");
      } catch (err) {
        if (!asset.assetId) throw err;
        ctx.log("atlas: 24h URL failed, requesting a fresh read URL");
      }
    }
    if (!asset.assetId) throw new Error("Atlas asset has no url or id");
    const read = await fetchJson<{ readUrl: string }>(
      `${env.ATLAS_API_BASE}/assets/${asset.assetId}:createReadUrl`,
      { method: "POST", headers: this.headers(), body: "{}" },
      ctx.signal,
      "Atlas",
    );
    return fetchBuffer(read.readUrl, ctx.signal, "Atlas read URL");
  }
}

function pickSplatAsset(
  res: SplatResponse | undefined,
  refined: boolean,
): { assetId?: string; url?: string } | null {
  if (!res) return null;
  if (!refined && res.draftSplat) return res.draftSplat;
  const counts = Object.keys(res.refinedSplats ?? {});
  if (counts.length > 0) {
    counts.sort((a, b) => Number(b) - Number(a));
    return res.refinedSplats![counts[0]!] ?? null;
  }
  return res.draftSplat ?? null;
}

async function readMarker(key: string): Promise<Marker | null> {
  const text = await getObjectText(key);
  if (!text) return null;
  try {
    return JSON.parse(text) as Marker;
  } catch {
    return null;
  }
}

async function writeMarker(key: string, marker: Marker): Promise<void> {
  await putObject(key, Buffer.from(JSON.stringify(marker)), "application/json");
}
