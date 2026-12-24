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

const MODEL = "fal-ai/trellis-2";
const QUEUE = "https://queue.fal.run";
const POLL_INTERVAL_MS = 3_000;
const MAX_WAIT_MS = 10 * 60_000;

type SubmitResponse = {
  request_id: string;
  status_url?: string;
  response_url?: string;
};

type StatusResponse = {
  status: string; // IN_QUEUE | IN_PROGRESS | COMPLETED
};

type ResultResponse = {
  model_glb?: { url?: string };
};

/**
 * fal.ai TRELLIS.2: one photo in, a textured GLB out. Generative — unseen
 * sides are invented — so the output is flagged as an AI preview. Needs
 * FAL_KEY. The first JPEG/PNG on the scene is used.
 */
export class FalGenerator implements Generator3D {
  readonly name = "fal";

  private headers(): Record<string, string> {
    if (!env.FAL_KEY) {
      throw new PermanentError("FAL_KEY is required to run the TRELLIS.2 engine");
    }
    return {
      Authorization: `Key ${env.FAL_KEY}`,
      "Content-Type": "application/json",
    };
  }

  async generate(
    input: GeneratorInput,
    ctx: GeneratorContext,
  ): Promise<GeneratorOutput[]> {
    this.headers();
    const image = input.assets.find(
      (a) => a.type === "IMAGE" && PHOTO_MIME.has(a.mimeType),
    );
    if (!image) {
      throw new PermanentError(
        "TRELLIS.2 needs one JPEG or PNG photo; this scene has none (WebP and HEIC are not accepted)",
      );
    }

    ctx.log(`fal: submitting TRELLIS.2 (${env.FAL_TRELLIS_RESOLUTION}p)`);
    const submitted = await fetchJson<SubmitResponse>(
      `${QUEUE}/${MODEL}`,
      {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({
          image_url: image.url,
          resolution: Number(env.FAL_TRELLIS_RESOLUTION),
        }),
      },
      ctx.signal,
      "fal",
    );
    const requestId = submitted.request_id;
    if (!requestId) throw new PermanentError("fal submit returned no request_id");
    ctx.log(`fal: request ${requestId} queued`);

    // Status/result URLs drop the model variant; prefer the ones fal returned.
    const statusUrl =
      submitted.status_url ??
      `${QUEUE}/fal-ai/trellis-2/requests/${requestId}/status`;
    const resultUrl =
      submitted.response_url ??
      `${QUEUE}/fal-ai/trellis-2/requests/${requestId}`;

    await this.poll(statusUrl, ctx);

    const result = await fetchJson<ResultResponse>(
      resultUrl,
      { headers: this.headers() },
      ctx.signal,
      "fal",
    );
    const glbUrl = result.model_glb?.url;
    if (!glbUrl) throw new Error("TRELLIS.2 succeeded but returned no GLB URL");

    ctx.log("fal: downloading GLB");
    const glb = await fetchBuffer(glbUrl, ctx.signal, "fal GLB download");
    const key = outputKey(input.sceneId, "glb");
    await putObject(key, glb, "model/gltf-binary");
    ctx.log(`fal: wrote ${glb.length} bytes to ${key}`);

    return [
      {
        format: "GLB",
        storageKey: key,
        meta: {
          generator: "fal",
          fidelity: "generative",
          preview: true,
          falRequestId: requestId,
          resolution: env.FAL_TRELLIS_RESOLUTION,
          kind: input.kind,
          bytes: glb.length,
          note: "AI-generated preview — may differ from the actual item",
        },
      },
    ];
  }

  private async poll(statusUrl: string, ctx: GeneratorContext): Promise<void> {
    const deadline = Date.now() + MAX_WAIT_MS;
    let last = "";
    while (Date.now() <= deadline) {
      if (ctx.signal.aborted) throw abortError();
      const status = await fetchJson<StatusResponse>(
        statusUrl,
        { headers: this.headers() },
        ctx.signal,
        "fal",
      );
      if (status.status !== last) {
        ctx.log(`fal: ${status.status}`);
        last = status.status;
      }
      if (status.status === "COMPLETED") return;
      if (status.status !== "IN_QUEUE" && status.status !== "IN_PROGRESS") {
        throw new PermanentError(`fal request ${status.status}`);
      }
      await sleep(POLL_INTERVAL_MS, ctx.signal);
    }
    throw new Error(`fal request did not finish within ${MAX_WAIT_MS / 60_000} min`);
  }
}
