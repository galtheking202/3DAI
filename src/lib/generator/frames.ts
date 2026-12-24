/**
 * Frame selection helpers shared by Atlas and the splat-worker adapter.
 * Kept free of env / storage so unit tests can import them directly.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** JPEG / PNG only — generative APIs and Atlas both reject HEIC/WebP. */
export const PHOTO_MIME = new Set(["image/jpeg", "image/png"]);

/** Pick up to `max` items, spaced as evenly as possible through the list. */
export function pickEvenly<T>(items: T[], max: number): T[] {
  if (max <= 0) return [];
  if (items.length <= max) return items.slice();
  if (max === 1) return [items[0]!];
  const out: T[] = [];
  const last = items.length - 1;
  for (let i = 0; i < max; i++) {
    const idx = Math.round((i * last) / (max - 1));
    const item = items[idx]!;
    if (out[out.length - 1] !== item) out.push(item);
  }
  return out;
}

/**
 * Atlas working grids. Multi-view posed RGBD is returned on one of these;
 * posedImages2Splats requires every camera to share one of them.
 */
export const ATLAS_GRIDS = [
  [1280, 720],
  [720, 1280],
  [960, 720],
  [528, 704],
] as const;

export type AtlasGrid = (typeof ATLAS_GRIDS)[number];

/** Closest Atlas grid for a capture's aspect ratio. */
export function atlasGridFor(width: number, height: number): AtlasGrid {
  if (width <= 0 || height <= 0) return [1280, 720];
  const aspect = width / height;
  let best: AtlasGrid = ATLAS_GRIDS[0];
  let bestDelta = Infinity;
  for (const grid of ATLAS_GRIDS) {
    const delta = Math.abs(grid[0] / grid[1] - aspect);
    if (delta < bestDelta) {
      best = grid;
      bestDelta = delta;
    }
  }
  return best;
}

export type ExtractedFrame = {
  bytes: Buffer;
  mimeType: "image/jpeg";
  name: string;
};

function run(
  cmd: string,
  args: string[],
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("aborted"));
    const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (chunk: Buffer) => {
      err += chunk.toString("utf8");
      if (err.length > 4000) err = err.slice(-4000);
    });
    const onAbort = () => {
      child.kill("SIGKILL");
      reject(new Error("aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    child.on("error", (e) => {
      signal.removeEventListener("abort", onAbort);
      reject(e);
    });
    child.on("close", (code) => {
      signal.removeEventListener("abort", onAbort);
      if (code === 0) resolve();
      else reject(new Error(`${cmd} exited ${code}: ${err.slice(-400)}`));
    });
  });
}

/**
 * Extract JPEG frames from a video with ffmpeg. Returns an empty list when
 * ffmpeg is missing so the caller can fall back to uploaded photos.
 */
export async function extractVideoFrames(
  video: Buffer,
  opts: { fps?: number; maxFrames?: number; signal: AbortSignal },
): Promise<ExtractedFrame[]> {
  const fps = opts.fps ?? 2;
  const maxFrames = opts.maxFrames ?? 64;
  const dir = await mkdtemp(join(tmpdir(), "3dai-frames-"));
  const input = join(dir, "input.bin");
  const pattern = join(dir, "frame-%04d.jpg");
  try {
    const { writeFile } = await import("node:fs/promises");
    await writeFile(input, video);
    await run(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        input,
        "-vf",
        `fps=${fps},scale='min(1280,iw)':-2`,
        "-q:v",
        "3",
        pattern,
      ],
      opts.signal,
    );
    const names = (await readdir(dir))
      .filter((n) => n.endsWith(".jpg"))
      .sort();
    const picked = pickEvenly(names, maxFrames);
    const frames: ExtractedFrame[] = [];
    for (const name of picked) {
      frames.push({
        bytes: await readFile(join(dir, name)),
        mimeType: "image/jpeg",
        name,
      });
    }
    return frames;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
