import { env } from "@/lib/env";
import { outputKey, putObject } from "@/lib/storage";
import { PHOTO_MIME } from "./frames";
import { abortError, fetchBuffer, fetchJson, sleep } from "./http";
import {
  PermanentError,
  type Generator3D,
  type GeneratorContext,
  type GeneratorInput,
  type GeneratorOutput,
} from "./types";

const API_BASE = "https://openapi.tripo3d.ai/v3";
const POLL_INTERVAL_MS = 3_000;
const MAX_WAIT_MS = 15 * 60_000;
const VIEW_KEYS = ["front", "left", "back", "right"] as const;

type Envelope<T> = { code: number; data: T; status?: string };
type CreateData = { task_id: string };
type TaskData = {
  task_id: string;
  status: string;
  progress?: number;
  output?: { model_url?: string };
  error_message?: string;
};

/**
 * Tripo H3.5: one photo (image-to-model) or 2–4 labelled views
 * (multiview-to-model) in, a textured GLB out. Generative, so the output is
 * flagged as an AI preview. Needs TRIPO_API_KEY.
 */
export class TripoGenerator implements Generator3D {
  readonly name = "tripo";

  private headers(): Record<string, string> {
    if (!env.TRIPO_API_KEY) {
      throw new PermanentError("TRIPO_API_KEY is required to run the Tripo engine");
    }
    return {
      Authorization: `Bearer ${env.TRIPO_API_KEY}`,
      "Content-Type": "application/json",
    };
  }

  async generate(
    input: GeneratorInput,
    ctx: GeneratorContext,
  ): Promise<GeneratorOutput[]> {
    this.headers();
    const images = input.assets.filter(
      (a) => a.type === "IMAGE" && (PHOTO_MIME.has(a.mimeType) || a.mimeType === "image/webp"),
    );
    if (images.length === 0) {
      throw new PermanentError(
        "Tripo needs 1–4 JPEG, PNG or WebP photos; this scene has none",
      );
    }

    const taskId =
      images.length === 1
        ? await this.createImage(images[0]!.url, ctx)
        : await this.createMultiview(
            images.slice(0, 4).map((a) => a.url),
            ctx,
          );
    ctx.log(`tripo: task ${taskId} queued`);

    const task = await this.poll(taskId, ctx);
    const modelUrl = task.output?.model_url;
    if (!modelUrl) throw new Error("Tripo task succeeded but returned no model_url");

    ctx.log("tripo: downloading GLB");
    const glb = await fetchBuffer(modelUrl, ctx.signal, "Tripo GLB download");
    const key = outputKey(input.sceneId, "glb");
    await putObject(key, glb, "model/gltf-binary");
    ctx.log(`tripo: wrote ${glb.length} bytes to ${key}`);

    return [
      {
        format: "GLB",
        storageKey: key,
        meta: {
          generator: "tripo",
          fidelity: "generative",
          preview: true,
          tripoTaskId: taskId,
          model: env.TRIPO_MODEL,
          sourceImageCount: Math.min(images.length, 4),
          kind: input.kind,
          bytes: glb.length,
          note: "AI-generated preview — may differ from the actual item",
        },
      },
    ];
  }

  private async createImage(url: string, ctx: GeneratorContext): Promise<string> {
    ctx.log("tripo: creating image-to-model task");
    const body = await fetchJson<Envelope<CreateData>>(
      `${API_BASE}/generation/image-to-model`,
      {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({
          input: url,
          model: env.TRIPO_MODEL,
          texture: true,
          pbr: true,
          texture_quality: "standard",
        }),
      },
      ctx.signal,
      "Tripo",
    );
    if (!body.data?.task_id) throw new PermanentError("Tripo create returned no task_id");
    return body.data.task_id;
  }

  private async createMultiview(
    urls: string[],
    ctx: GeneratorContext,
  ): Promise<string> {
    ctx.log(`tripo: creating multiview-to-model task (${urls.length} views)`);
    const inputs = urls.map((url, i) => ({ [VIEW_KEYS[i]!]: url }));
    const body = await fetchJson<Envelope<CreateData>>(
      `${API_BASE}/generation/multiview-to-model`,
      {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({
          inputs,
          model: env.TRIPO_MODEL,
          texture: true,
          pbr: true,
          texture_quality: "standard",
        }),
      },
      ctx.signal,
      "Tripo",
    );
    if (!body.data?.task_id) throw new PermanentError("Tripo create returned no task_id");
    return body.data.task_id;
  }

  private async poll(taskId: string, ctx: GeneratorContext): Promise<TaskData> {
    const deadline = Date.now() + MAX_WAIT_MS;
    let last = "";
    while (Date.now() <= deadline) {
      if (ctx.signal.aborted) throw abortError();
      const body = await fetchJson<Envelope<TaskData>>(
        `${API_BASE}/tasks/${taskId}`,
        { headers: this.headers() },
        ctx.signal,
        "Tripo",
      );
      const task = body.data;
      const stamp = `${task.status} ${task.progress ?? ""}`.trim();
      if (stamp !== last) {
        ctx.log(`tripo: ${stamp}`);
        last = stamp;
      }
      if (task.status === "success") return task;
      if (task.status === "failed" || task.status === "cancelled") {
        throw new PermanentError(
          `Tripo task ${task.status}: ${task.error_message ?? "no detail"}`,
        );
      }
      await sleep(POLL_INTERVAL_MS, ctx.signal);
    }
    throw new Error(`Tripo task ${taskId} did not finish within ${MAX_WAIT_MS / 60_000} min`);
  }
}
