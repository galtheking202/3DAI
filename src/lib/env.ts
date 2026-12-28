import { z } from "zod";

/**
 * Server-only environment. Do NOT import this from middleware or client code.
 */
const schema = z.object({
  DATABASE_URL: z.string().min(1),
  APP_URL: z.string().url().default("http://localhost:3000"),
  SESSION_COOKIE: z.string().default("sid"),

  EMAIL_TRANSPORT: z.enum(["console", "smtp", "resend"]).default("console"),
  EMAIL_FROM: z.string().default("3DAI <no-reply@localhost>"),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),

  // Object storage. Defaults target the local MinIO in docker-compose; set the
  // R2 equivalents in production. Required from milestone 2 onward.
  S3_ENDPOINT: z.string().url().default("http://localhost:9000"),
  S3_REGION: z.string().default("auto"),
  S3_ACCESS_KEY_ID: z.string().min(1).default("minio"),
  S3_SECRET_ACCESS_KEY: z.string().min(1).default("minio12345"),
  S3_BUCKET: z.string().min(1).default("3dai-media"),
  S3_FORCE_PATH_STYLE: z.stringbool().default(true),

  GENERATOR: z
    .enum(["mock", "atlas", "meshy", "kiri", "fal", "tripo", "splat"])
    .default("mock"),

  // Meshy multi-image-to-3D engine (GENERATOR=meshy). The key is only required
  // when that engine is selected; the others ignore these. See
  // src/lib/generator/meshy.ts.
  MESHY_API_KEY: z.string().optional(),
  MESHY_AI_MODEL: z.string().default("meshy-5"),
  MESHY_TEXTURE_RESOLUTION: z.enum(["2k", "4k", "8k"]).default("2k"),

  // KIRI Engine photogrammetry (GENERATOR=kiri). Takes a walkthrough video or
  // >=20 photos and returns a measured GLB. See src/lib/generator/kiri.ts.
  KIRI_API_KEY: z.string().optional(),
  KIRI_MODEL_QUALITY: z.enum(["0", "1", "2", "3"]).default("1"), // 0 High 1 Med 2 Low 3 Ultra
  KIRI_TEXTURE_QUALITY: z.enum(["0", "1", "2", "3"]).default("1"), // 0 4K 1 2K 2 1K 3 8K
  KIRI_MASK: z.stringbool().default(true), // auto background/object masking
  // photo = textured GLB mesh (legacy default path); 3dgs = Gaussian splat
  // (+ optional mesh). Vehicles look better as splats.
  KIRI_SCAN: z.enum(["photo", "3dgs"]).default("3dgs"),
  KIRI_MESH: z.stringbool().default(true), // 3dgs: also export a GLB mesh

  // fal.ai TRELLIS.2 — single-photo generative GLB. Flagged as an AI preview.
  FAL_KEY: z.string().optional(),
  FAL_TRELLIS_RESOLUTION: z.enum(["512", "1024", "1536"]).default("1024"),

  // Tripo H3.5 — 1-to-multi-view generative GLB. Flagged as an AI preview.
  TRIPO_API_KEY: z.string().optional(),
  TRIPO_MODEL: z.string().default("v3.5-20261108"),

  // World Labs Atlas API v2 — indoor apartment / house pipeline.
  ATLAS_API_KEY: z.string().optional(),
  ATLAS_API_BASE: z
    .string()
    .url()
    .default("https://api.atlas.worldlabs.ai/api/v2"),
  ATLAS_REFINE: z.stringbool().default(true), // refined splat run ($5) vs draft ($0.50)
  ATLAS_MESH: z.stringbool().default(false), // optional splats2Mesh GLB

  // Self-hosted COLMAP + gsplat worker (workers/splat-worker).
  SPLAT_WORKER_URL: z.preprocess(
    (v) => (v === "" || v === undefined ? undefined : v),
    z.string().url().optional(),
  ),
  SPLAT_WORKER_SECRET: z.string().optional(),

  // Ads. A single Google AdSense banner under the model on public /s/<slug>
  // pages. Shown only when ADS_ENABLED is true AND both IDs are set; owners
  // never see it on their own dashboard. See src/lib/ads.ts.
  ADS_ENABLED: z.stringbool().default(false),
  ADS_CLIENT: z.string().optional(), // AdSense publisher ID, e.g. ca-pub-…
  ADS_SLOT: z.string().optional(), // Ad unit ID for the share-page banner

  // Generation pipeline / worker.
  WORKER_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(2000),
  WORKER_MAX_ATTEMPTS: z.coerce.number().int().positive().default(3),
  MOCK_GENERATOR_MIN_MS: z.coerce.number().int().nonnegative().default(2500),
  MOCK_GENERATOR_MAX_MS: z.coerce.number().int().nonnegative().default(6000),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment variables:", z.treeifyError(parsed.error));
  throw new Error("Invalid environment variables");
}

export const env = parsed.data;
