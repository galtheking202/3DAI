import { env } from "@/lib/env";
import { outputKey, putObject } from "@/lib/storage";
import { abortError, fetchBuffer, fetchJson, sleep } from "./http";
import {
  PermanentError,
  type Generator3D,
  type GeneratorContext,
  type GeneratorInput,
  type GeneratorOutput,
} from "./types";

const POLL_INTERVAL_MS = 5_000;
const MAX_WAIT_MS = 60 * 60_000;

type WorkerJob = {
  id: string;
  status: "queued" | "running" | "succeeded" | "failed";
  progress?: string;
  error?: string;
  outputs?: { format: "SPZ" | "PLY" | "GLB"; url: string; bytes?: number }[];
};

/**
 * Self-hosted multi-view Gaussian splatting: the app worker hands the scene's
 * walkthrough video / photos to `SPLAT_WORKER_URL` (COLMAP + gsplat), polls
 * until the worker finishes, then copies the .spz / .ply / optional .glb into
 * app storage. Needs SPLAT_WORKER_URL; SPLAT_WORKER_SECRET is sent as a
 * bearer token when set.
 */
export class SplatGenerator implements Generator3D {
  readonly name = "splat";

  private headers(): Record<string, string> {
    if (!env.SPLAT_WORKER_URL) {
      throw new PermanentError(
        "SPLAT_WORKER_URL is required to run the splat reconstruction engine",
      );
    }
    const h: Record<string, string> = { "Content-Type": "application/json" };
    if (env.SPLAT_WORKER_SECRET) {
      h.Authorization = `Bearer ${env.SPLAT_WORKER_SECRET}`;
    }
    return h;
  }

  private base(): string {
    return env.SPLAT_WORKER_URL!.replace(/\/$/, "");
  }

  async generate(
    input: GeneratorInput,
    ctx: GeneratorContext,
  ): Promise<GeneratorOutput[]> {
    this.headers();
    if (input.assets.length === 0) {
      throw new PermanentError("Splat reconstruction needs a video or photos");
    }

    ctx.log(`splat: submitting ${input.assets.length} asset(s) to worker`);
    const created = await fetchJson<WorkerJob>(
      `${this.base()}/v1/jobs`,
      {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({
          sceneId: input.sceneId,
          kind: input.kind,
          assets: input.assets.map((a) => ({
            type: a.type,
            mimeType: a.mimeType,
            url: a.url,
            sizeBytes: a.sizeBytes,
          })),
        }),
      },
      ctx.signal,
      "splat-worker",
    );
    if (!created.id) throw new Error("splat worker returned no job id");
    ctx.log(`splat: worker job ${created.id}`);

    const done = await this.poll(created.id, ctx);
    if (!done.outputs || done.outputs.length === 0) {
      throw new Error("splat worker succeeded but returned no outputs");
    }

    const outputs: GeneratorOutput[] = [];
    for (const item of done.outputs) {
      if (ctx.signal.aborted) throw abortError();
      ctx.log(`splat: downloading ${item.format}`);
      const buf = await fetchBuffer(
        item.url.startsWith("http") ? item.url : `${this.base()}${item.url}`,
        ctx.signal,
        "splat-worker file",
      );
      const ext = item.format.toLowerCase();
      const key = outputKey(input.sceneId, ext);
      const mime =
        item.format === "GLB" ? "model/gltf-binary" : "application/octet-stream";
      await putObject(key, buf, mime);
      outputs.push({
        format: item.format,
        storageKey: key,
        meta: {
          generator: "splat",
          fidelity: "reconstruction",
          workerJobId: created.id,
          kind: input.kind,
          bytes: buf.length,
        },
      });
    }
    return outputs;
  }

  private async poll(jobId: string, ctx: GeneratorContext): Promise<WorkerJob> {
    const deadline = Date.now() + MAX_WAIT_MS;
    let last = "";
    while (Date.now() <= deadline) {
      if (ctx.signal.aborted) throw abortError();
      const job = await fetchJson<WorkerJob>(
        `${this.base()}/v1/jobs/${jobId}`,
        { headers: this.headers() },
        ctx.signal,
        "splat-worker",
      );
      const stamp = `${job.status} ${job.progress ?? ""}`.trim();
      if (stamp !== last) {
        ctx.log(`splat: ${stamp}`);
        last = stamp;
      }
      if (job.status === "succeeded") return job;
      if (job.status === "failed") {
        throw new PermanentError(
          `Splat worker failed: ${job.error ?? "no detail"}`,
        );
      }
      await sleep(POLL_INTERVAL_MS, ctx.signal);
    }
    throw new Error(
      `Splat worker job ${jobId} did not finish within ${MAX_WAIT_MS / 60_000} min`,
    );
  }
}
