import { env } from "@/lib/env";
import { extractKiriOutputs } from "./kiri-zip";
import {
  deleteObject,
  getObjectText,
  outputKey,
  putObject,
  sceneStateKey,
} from "@/lib/storage";
import { readVideoInfo } from "./mp4";
import {
  PermanentError,
  isPermanentError,
  type Generator3D,
  type GeneratorAsset,
  type GeneratorContext,
  type GeneratorInput,
  type GeneratorOutput,
} from "./types";

const API_BASE = "https://api.kiriengine.app/api/v1/open";
const POLL_INTERVAL_MS = 10_000;
const MAX_WAIT_MS = 45 * 60_000; // photogrammetry is slow; fail a hung task here
const MAX_CONSECUTIVE_POLL_ERRORS = 5;

// KIRI's video scan wants <=1920x1080 and <=3 min. We can't check resolution or
// duration here, but a byte cap keeps a huge upload out of the worker's memory.
const MAX_VIDEO_BYTES = 300 * 1024 * 1024;
const MAX_VIDEO_SEC = 180;
const MIN_IMAGES = 20;
const MAX_IMAGES = 300;

/** KIRI's photogrammetry decodes by file extension and only handles JPEG/PNG.
 *  The uploader also takes WebP and HEIC — neither is sent to KIRI. */
const IMAGE_EXT: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
};

/** Upload filename extension per video type — sent with its real container. */
const VIDEO_EXT: Record<string, string> = {
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
};

/** Saved after a task is created, so a retry resumes it rather than paying again. */
type TaskMarker = { serialize: string; source: string; fingerprint: string; createdAt: string };

async function readMarker(key: string): Promise<TaskMarker | null> {
  const text = await getObjectText(key);
  if (!text) return null;
  try {
    const m = JSON.parse(text) as TaskMarker;
    return typeof m.serialize === "string" ? m : null;
  } catch {
    return null;
  }
}

// getStatus: -1 uploading, 0 processing, 1 failed, 2 successful, 3 queuing, 4 expired
const STATUS_OK = 2;
const STATUS_FAILED = 1;
const STATUS_EXPIRED = 4;

type KiriEnvelope<T> = { code: number; msg: string; data: T; ok: boolean };
type CreateData = { serialize: string };
type StatusData = { serialize: string; status: number };
type ZipData = { serialize: string; modelUrl: string };

/** The worker maps an error message of exactly "aborted" to a clean requeue. */
function abortError(): Error {
  return new Error("aborted");
}

function mb(n: number): string {
  return `${Math.round(n / 1024 / 1024)} MB`;
}

/** A Node Buffer is a valid Blob part at runtime; the DOM lib types disagree
 *  (ArrayBufferLike vs ArrayBuffer), so bridge it here without a copy. */
function part(buf: Buffer): BlobPart {
  return buf as unknown as BlobPart;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(abortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * KIRI Engine photogrammetry: a walkthrough video (or >=20 photos) of the real
 * object in, a *measured* textured GLB out. Unlike MeshyGenerator this is real
 * reconstruction rather than generation, so proportions are trustworthy and it
 * handles spaces and vehicles, not just single objects. `KIRI_MASK` strips the
 * background so the model is the object alone.
 *
 * Flow: upload the source file(s) as multipart -> poll getStatus -> getModelZip
 * -> download the zip, pull the .glb out of it, re-upload that under the scene's
 * outputs prefix (same contract as the other generators).
 *
 * The upload and poll run inside this single blocking call, so one worker is
 * tied up for the (often long) duration of a run — scale with more workers.
 *
 * Every created task costs a KIRI credit, so: input KIRI would reject fails
 * here first (PermanentError, no retries); a create is never auto-retried;
 * and the created task's id is saved under the scene's state prefix so a
 * retry after a timeout or crash resumes polling it instead of paying again.
 */
export class KiriGenerator implements Generator3D {
  readonly name = "kiri";

  private auth(): Record<string, string> {
    if (!env.KIRI_API_KEY) {
      throw new PermanentError("KIRI_API_KEY is required when GENERATOR=kiri");
    }
    return { Authorization: `Bearer ${env.KIRI_API_KEY}` };
  }

  async generate(
    input: GeneratorInput,
    ctx: GeneratorContext,
  ): Promise<GeneratorOutput[]> {
    this.auth(); // fail before any work if the key is missing

    const video = input.assets.find((a) => a.type === "VIDEO");
    const allImages = input.assets.filter((a) => a.type === "IMAGE").length;
    const images = input.assets.filter(
      (a) => a.type === "IMAGE" && a.mimeType in IMAGE_EXT,
    );
    const useImages = images.length >= MIN_IMAGES;
    if (!useImages && !video) {
      const skipped = allImages - images.length;
      throw new PermanentError(
        `KIRI needs a walkthrough video or at least ${MIN_IMAGES} JPEG/PNG photos; ` +
          `this scene has no video and ${images.length} usable photo(s)` +
          (skipped > 0
            ? ` (${skipped} skipped — HEIC/WebP aren't sent to KIRI; set the camera to "Most Compatible" or export as JPEG)`
            : ""),
      );
    }

    // Photos win over video when there are enough: they're sharper than video
    // frames, and they dodge KIRI's 1080p / 3-minute video limits.
    const chosen = useImages ? images.slice(0, MAX_IMAGES) : [video!];
    const markerKey = sceneStateKey(input.sceneId, "kiri-task.json");
    const fingerprint = [
      ...chosen.map((a) => a.storageKey),
      env.KIRI_MODEL_QUALITY,
      env.KIRI_TEXTURE_QUALITY,
      env.KIRI_MASK,
      env.KIRI_SCAN,
      env.KIRI_MESH,
    ].join("|");

    // A KIRI task costs a credit. If an earlier attempt already created one for
    // exactly this input, resume it instead of paying again.
    let serialize: string;
    let source: string;
    const marker = await readMarker(markerKey);
    if (marker && marker.fingerprint === fingerprint) {
      serialize = marker.serialize;
      source = marker.source;
      ctx.log(`kiri: resuming task ${serialize} from an earlier attempt`);
    } else {
      ({ serialize, source } = useImages
        ? await this.createFromImages(chosen, ctx)
        : await this.createFromVideo(video!, ctx));
      const m: TaskMarker = { serialize, source, fingerprint, createdAt: new Date().toISOString() };
      await putObject(markerKey, Buffer.from(JSON.stringify(m)), "application/json");
      ctx.log(`kiri: task ${serialize} created`);
    }

    try {
      await this.poll(serialize, ctx);
    } catch (err) {
      // KIRI gave up on this task: forget it, so a manual "Try again" starts a
      // fresh one. Timeouts and network errors keep the marker and resume.
      if (isPermanentError(err)) await deleteObject(markerKey);
      throw err;
    }

    const modelUrl = await this.modelZipUrl(serialize, ctx.signal);
    ctx.log("kiri: downloading model zip");
    const zip = await this.fetchBuffer(modelUrl, ctx.signal);
    const extracted = extractKiriOutputs(zip);
    if (extracted.length === 0) {
      throw new Error("KIRI zip contained no .glb, .ply, .spz or .splat");
    }

    const outputs: GeneratorOutput[] = [];
    for (const item of extracted) {
      const key = outputKey(input.sceneId, item.ext);
      const mime =
        item.format === "GLB" ? "model/gltf-binary" : "application/octet-stream";
      await putObject(key, item.bytes, mime);
      ctx.log(`kiri: wrote ${item.bytes.length} bytes to ${key}`);
      outputs.push({
        format: item.format,
        storageKey: key,
        meta: {
          generator: "kiri",
          fidelity: "reconstruction",
          kiriSerialize: serialize,
          scan: env.KIRI_SCAN,
          modelQuality: env.KIRI_MODEL_QUALITY,
          textureQuality: env.KIRI_TEXTURE_QUALITY,
          masked: env.KIRI_MASK,
          kind: input.kind,
          source,
          bytes: item.bytes.length,
        },
      });
    }
    await deleteObject(markerKey);
    return outputs;
  }

  private async createFromImages(
    images: GeneratorAsset[],
    ctx: GeneratorContext,
  ): Promise<{ serialize: string; source: string }> {
    ctx.log(`kiri: uploading ${images.length} image(s)`);
    const form = this.baseForm();
    let i = 0;
    for (const img of images) {
      if (ctx.signal.aborted) throw abortError();
      const buf = await this.fetchBuffer(img.url, ctx.signal);
      const name = `img-${String(i++).padStart(3, "0")}${IMAGE_EXT[img.mimeType]}`;
      form.append("imagesFiles", new Blob([part(buf)], { type: img.mimeType }), name);
    }
    const path = env.KIRI_SCAN === "3dgs" ? "/3dgs/image" : "/photo/image";
    const serialize = await this.create(`${API_BASE}${path}`, form, ctx.signal);
    return { serialize, source: `${images.length} images` };
  }

  private async createFromVideo(
    video: GeneratorAsset,
    ctx: GeneratorContext,
  ): Promise<{ serialize: string; source: string }> {
    const ext = VIDEO_EXT[video.mimeType];
    if (!ext) {
      throw new PermanentError(
        `KIRI takes MP4 or MOV video, not ${video.mimeType || "this format"} — or upload ${MIN_IMAGES}+ JPEG photos instead`,
      );
    }
    if (video.sizeBytes > MAX_VIDEO_BYTES) {
      throw new PermanentError(
        `KIRI video is ${mb(video.sizeBytes)}; keep it under ${mb(MAX_VIDEO_BYTES)} (and <=1080p, <=3 min)`,
      );
    }
    const buf = await this.fetchBuffer(video.url, ctx.signal);

    // KIRI rejects >1080p or >3 min only after taking the upload, so check
    // here, where a rejection is free.
    const info = readVideoInfo(buf);
    if (!info) {
      throw new PermanentError(
        "Couldn't read the video's resolution/length; re-export it as MP4, or upload JPEG photos instead",
      );
    }
    const long = Math.max(info.width, info.height);
    const short = Math.min(info.width, info.height);
    const problems: string[] = [];
    if (long > 1920 || short > 1080) {
      problems.push(`it's ${info.width}x${info.height} (max 1920x1080 — record at 1080p, not 4K)`);
    }
    if (info.durationSec > MAX_VIDEO_SEC) {
      problems.push(`it's ${Math.round(info.durationSec)} s long (max ${MAX_VIDEO_SEC} s)`);
    }
    if (problems.length > 0) {
      throw new PermanentError(`KIRI won't accept this video: ${problems.join("; ")}`);
    }

    ctx.log(
      `kiri: uploading video (${mb(video.sizeBytes)}, ${info.width}x${info.height}, ${Math.round(info.durationSec)} s)`,
    );
    const form = this.baseForm();
    form.append("videoFile", new Blob([part(buf)], { type: video.mimeType }), `walkthrough${ext}`);
    const path = env.KIRI_SCAN === "3dgs" ? "/3dgs/video" : "/photo/video";
    const serialize = await this.create(`${API_BASE}${path}`, form, ctx.signal);
    return { serialize, source: "video" };
  }

  private baseForm(): FormData {
    const f = new FormData();
    f.append("isMask", env.KIRI_MASK ? "1" : "0");
    if (env.KIRI_SCAN === "3dgs") {
      f.append("isMesh", env.KIRI_MESH ? "1" : "0");
      if (env.KIRI_MESH) f.append("fileFormat", "glb");
    } else {
      f.append("modelQuality", env.KIRI_MODEL_QUALITY);
      f.append("textureQuality", env.KIRI_TEXTURE_QUALITY);
      f.append("fileFormat", "GLB"); // KIRI's docs show the value uppercase
      f.append("textureSmoothing", "0");
    }
    return f;
  }

  private async create(
    url: string,
    form: FormData,
    signal: AbortSignal,
  ): Promise<string> {
    // Never auto-retry a create: if the request reached KIRI, a retry could
    // start (and bill) a second task. A clean shutdown still requeues.
    let data: CreateData;
    try {
      data = await this.request<CreateData>(
        url,
        { method: "POST", headers: this.auth(), body: form },
        signal,
      );
    } catch (err) {
      if (signal.aborted) throw abortError();
      throw new PermanentError(`KIRI upload failed: ${(err as Error).message}`);
    }
    if (!data.serialize) throw new PermanentError("KIRI create returned no serialize id");
    return data.serialize;
  }

  private async poll(serialize: string, ctx: GeneratorContext): Promise<void> {
    const url = `${API_BASE}/model/getStatus?serialize=${encodeURIComponent(serialize)}`;
    const deadline = Date.now() + MAX_WAIT_MS;
    let pollErrors = 0;
    let last = -99;

    while (Date.now() <= deadline) {
      if (ctx.signal.aborted) throw abortError();

      let data: StatusData;
      try {
        data = await this.request<StatusData>(url, { headers: this.auth() }, ctx.signal);
        pollErrors = 0;
      } catch (err) {
        if (ctx.signal.aborted) throw abortError();
        if (++pollErrors > MAX_CONSECUTIVE_POLL_ERRORS) throw err;
        ctx.log(
          `kiri: poll error ${pollErrors}/${MAX_CONSECUTIVE_POLL_ERRORS}, retrying`,
        );
        await sleep(POLL_INTERVAL_MS, ctx.signal);
        continue;
      }

      if (data.status !== last) {
        ctx.log(`kiri: status ${data.status}`);
        last = data.status;
      }
      if (data.status === STATUS_OK) return;
      if (data.status === STATUS_FAILED) {
        throw new PermanentError(
          "KIRI reconstruction failed — usually too little overlap, blur, or a plain/reflective subject",
        );
      }
      if (data.status === STATUS_EXPIRED) {
        throw new PermanentError("KIRI task expired before it was collected");
      }

      await sleep(POLL_INTERVAL_MS, ctx.signal);
    }
    throw new Error(
      `KIRI task ${serialize} did not finish within ${MAX_WAIT_MS / 60_000} min`,
    );
  }

  private async modelZipUrl(serialize: string, signal: AbortSignal): Promise<string> {
    const data = await this.request<ZipData>(
      `${API_BASE}/model/getModelZip?serialize=${encodeURIComponent(serialize)}`,
      { headers: this.auth() },
      signal,
    );
    if (!data.modelUrl) throw new Error("KIRI getModelZip returned no modelUrl");
    return data.modelUrl;
  }

  private async request<T>(
    url: string,
    init: RequestInit,
    signal: AbortSignal,
  ): Promise<T> {
    let res: Response;
    try {
      res = await fetch(url, { ...init, signal });
    } catch (err) {
      if (signal.aborted) throw abortError();
      throw err;
    }
    const text = await res.text();
    if (!res.ok) {
      throw new Error(
        `KIRI ${init.method ?? "GET"} ${url} -> ${res.status}: ${text.slice(0, 300)}`,
      );
    }
    let body: KiriEnvelope<T>;
    try {
      body = JSON.parse(text) as KiriEnvelope<T>;
    } catch {
      throw new Error(`KIRI ${url} returned non-JSON: ${text.slice(0, 200)}`);
    }
    // KIRI is inconsistent about `code`: the docs show 0 on success, but the
    // photo endpoints return 200. Trust the `ok` flag; only fall back to `code`
    // (0 or 200 = fine) when `ok` is absent.
    const success =
      body.ok === true ||
      (body.ok === undefined && (body.code === 0 || body.code === 200));
    if (!success) {
      throw new Error(`KIRI error (${body.code}): ${body.msg || "no message"}`);
    }
    return body.data;
  }

  private async fetchBuffer(url: string, signal: AbortSignal): Promise<Buffer> {
    let res: Response;
    try {
      res = await fetch(url, { signal });
    } catch (err) {
      if (signal.aborted) throw abortError();
      throw err;
    }
    if (!res.ok) {
      throw new Error(`KIRI file fetch -> ${res.status}`);
    }
    return Buffer.from(await res.arrayBuffer());
  }
}

