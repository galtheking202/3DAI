# 3DAI

Upload video + photos of an object, apartment, or vehicle → get a shareable,
access-controlled 3D space.

**The idea:** when you're selling something — a piece of furniture, a car, an
apartment, a one-off collectible — flat photos never quite convey the real thing.
3DAI turns a short walkthrough into a 3D environment the other person can move
around in, so a buyer can actually grasp the item's size, condition, and shape
before they commit. You capture once, then hand out links: unlisted, password-
protected, time-limited, or revocable, so the right people get in and no one else
does.

3D generation sits behind a `Generator3D` registry so engines can be compared
on the same capture. With no provider keys set, the **mock** engine stays the
safe default and existing deploys keep working. Vehicles and objects should
prefer a measured reconstruction (self-hosted gsplat worker or KIRI); Atlas is
the indoor-space pipeline; TRELLIS.2 / Tripo / Meshy are AI-generated previews
and are labelled as such in the viewer.

## Stack

- Next.js (App Router) + TypeScript + Tailwind CSS 4
- PostgreSQL via Prisma
- Object storage: MinIO locally, Cloudflare R2 in production (S3-compatible; one
  `S3Client` behind `src/lib/storage.ts`)
- Auth: passwordless email magic-link, DB-backed sessions
- Viewer: three.js for glTF meshes, [Spark](https://sparkjs.dev) for Gaussian
  splats (both MIT, both WebGL2 — no WebGPU gate, so iOS/Android work)
- Deploy target: Railway (`web` + `worker` services + managed Postgres)

## Milestones

1. ~~Scaffold — accounts & schema~~ ✓
2. ~~Upload (presigned direct-to-storage) + scene creation~~ ✓
3. ~~Processing pipeline (queue + worker + `MockGenerator`)~~ ✓
4. ~~Format-aware 3D viewer~~ ✓
5. ~~Share links: password, expiry, revoke, public viewer~~ ✓
6. **Real 3D generation, polish, tests** ← current (engine registry, Spark
   viewer, comparison UI)

See [Known gaps](#known-gaps) for what is still open.

## Local development

Prerequisites: Node 20+, Docker.

```bash
cp .env.example .env
docker compose up -d          # postgres + minio + mailhog
npm install
npm run db:migrate            # creates the schema (first run: prompts for a name, use "init")
npm run dev                   # http://localhost:3000
npm run worker                # generation worker — separate terminal
```

Sign in: go to `/login`, enter any email. With `EMAIL_TRANSPORT=console` the
sign-in link is printed to the `npm run dev` terminal — open it to land on
`/dashboard`. Set `EMAIL_TRANSPORT=smtp` to send through MailHog instead
(inbox at http://localhost:8025).

Create a scene: **New scene** on the dashboard → title + type → on the scene
page, drag in a walkthrough video and photos. Each file is uploaded straight to
storage with a presigned `PUT` (MP4/MOV/WebM video up to 750 MB, JPEG/PNG/WebP/
HEIC images up to 30 MB, 60 files per scene); the server then HEADs the object
and records an `Asset` row.

Generate: **Generate 3D** on the scene page enqueues a `Job` and flips the scene
to `QUEUED`. The worker (`npm run worker`) claims it (`FOR UPDATE SKIP LOCKED`,
so you can run several), runs the configured `Generator3D`, writes `SceneOutput`
rows and sets the scene `READY`. Failures retry up to `WORKER_MAX_ATTEMPTS`, then
land in `FAILED` with a "Try again" button. The scene page polls while a run is
live.

`GENERATOR` sets the **default** engine; each scene can override it from the
generate panel (stored on `Scene.generator`, used by the worker per job). The
picker shows which engines are configured and which still need an env var.
After a scene is `READY` you can **run another engine** on the same files;
previous outputs stay so you can compare them side-by-side.

| Engine | Kind | Needs | Best for |
| --- | --- | --- | --- |
| `mock` (default) | placeholder | nothing | local UI / share-link testing |
| `splat` | reconstruction | `SPLAT_WORKER_URL` | vehicles & objects from video/photos |
| `kiri` | reconstruction | `KIRI_API_KEY` | managed photo / 3DGS scan |
| `atlas` | hybrid | `ATLAS_API_KEY` | apartments / indoor spaces |
| `fal` | AI preview | `FAL_KEY` | one-photo TRELLIS.2 GLB |
| `tripo` | AI preview | `TRIPO_API_KEY` | 1–4 photo Tripo H3.5 GLB |
| `meshy` | AI preview | `MESHY_API_KEY` | up to 4 photos, objects |

- `mock` — `MockGenerator` uploads a bundled sample GLB after a short delay.
- `splat` — submits the capture to the GPU worker in `workers/splat-worker`
  (ffmpeg sharp frames → optional masks → COLMAP → gsplat → `.spz`/`.ply`).
  See [Splat worker](#splat-worker-colmap--gsplat).
- `kiri` — walkthrough video or ≥20 JPEG/PNG photos. Default `KIRI_SCAN=3dgs`
  returns a splat (and a GLB when `KIRI_MESH=true`); `KIRI_SCAN=photo` keeps
  the older textured-mesh path. Video must be MP4/MOV, ≤1080p / ≤3 min.
  Paid tasks are resumed from `scenes/<id>/state/kiri-task.json`.
- `atlas` — extracts ≤64 stills, `images2PosedRGBD` with `refinePoses: true`,
  then `posedImages2Splats`, and copies the SPZ into app storage before Atlas
  URLs expire (24 h). Optional `ATLAS_MESH=true` runs `splats2Mesh`.
- `fal` / `tripo` / `meshy` — generative GLB fallbacks. The viewer marks them
  **AI-generated preview**.

Each output records `generator`, `fidelity`, and `runtimeMs` in
`SceneOutput.meta`. Real engines poll inside `generate()` and honour the
shutdown signal; scale by running more workers.

Processing runs entirely on the `worker` process, independent of any browser
tab — closing the tab mid-run doesn't stop or lose the job. To let a user know
their model is ready without keeping the page open, the worker emails the scene
owner on terminal outcomes: `sendSceneReady` when a job succeeds, `sendSceneFailed`
when it exhausts `WORKER_MAX_ATTEMPTS` (see `src/worker/index.ts`). Both go
through the same `EMAIL_TRANSPORT` as the magic link.

View: once the scene is `READY` the page renders it inline. The viewer picks a
renderer from `SceneOutput.format` — `GLB` through three.js `GLTFLoader`,
`SPLAT`/`SPZ`/`SOG` through Spark. Both are loaded with `next/dynamic`, so the
~500 kB of 3D engine is fetched only when a viewer actually mounts and never
lands in the dashboard bundle.

Seed some realistic scenes instead of generating your own:

```bash
npm run seed                  # 5 scenes: 4 GLB models + 1 SPZ splat, with photos
```

It downloads small permissively licensed models (CC0, except the sofa which is
CC BY 4.0), uploads them to storage, and writes the `Scene` / `Asset` / `Job` /
`SceneOutput` rows a real generation run would have produced. It needs a user,
so sign in once first. Re-running replaces only the seeded scenes.

### Handy URLs

| Service        | URL                     |
| -------------- | ----------------------- |
| App            | http://localhost:3000   |
| MinIO console  | http://localhost:9001   |
| MailHog inbox  | http://localhost:8025   |
| Prisma Studio  | `npm run db:studio`     |

### Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Next dev server |
| `npm run worker` | Generation worker (separate process) |
| `npm run seed` | Seed 5 finished scenes with real models |
| `npm run cors` | Show storage CORS policy (`-- --apply` to write it) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Unit tests for the engine registry and output helpers |
| `npm run db:migrate` | Create + apply a migration |

## Sharing

The core flow: a seller captures an item, then sends a link a buyer can open
without an account.

- **One link per scene.** Create/copy it from the dashboard list or the 🔗
  button next to the 3D viewer's download button on the scene page. The first
  click on an unshared scene mints a link (30 days, no password) and copies it.
- **`/s/<slug>`** is public — no auth, no account. It re-resolves the link on
  every load, so revoke and expiry take effect immediately.
- **Optional password** (`scrypt` from `node:crypto`). The unlock cookie is an
  HMAC keyed on the stored hash, so changing the password invalidates existing
  unlocks and there is no separate app secret to configure.
- **Optional expiry** — 7/30/90 days or never.
- **Revoke** kills the link; the slug is never reused. Changing password or
  expiry keeps the same slug, so people you already sent it to aren't cut off.
  Password, expiry and revoke are `POST`/`DELETE /api/scenes/[id]/share`
  operations only for now — there's no dashboard UI for them since the share
  panel was replaced by the one-click button above.
- **Viewers get no download button.** The model still reaches their browser in
  order to render at all, so this removes the affordance rather than protecting
  the bytes.
- **Link previews**: OG/Twitter tags from the scene, plus `noindex` so unlisted
  links stay out of search. A revoked or expired link unfurls as "Link
  unavailable" rather than leaking what was being sold.

### Why share views presign for 15 minutes

Two different clocks, easily confused:

| | Lifetime | Set by |
| --- | --- | --- |
| The share link (`/s/<slug>`) | weeks, or never expires | `ShareLink.expiresAt` |
| The storage URL behind it | 15 minutes | `SHARE_URL_TTL_SECONDS` |

A presigned URL is a bearer token — it keeps working for its full lifetime no
matter what happens to the `ShareLink`. Minting a fresh short-lived one on every
page load bounds how long a revoked link can still pull bytes, without the app
having to proxy the data. It deliberately isn't shorter: Spark streams splats
progressively, so the URL has to outlive a whole viewing session.

Note that revoke only controls *future* access. Anyone who already viewed a
scene necessarily downloaded the model to render it, and no design can take that
back.

## Environment

See `.env.example` for the full list: `DATABASE_URL`, `APP_URL`, the `EMAIL_*`
group, and the `S3_*` group. The `S3_*` defaults target the local MinIO in
`docker compose`, so no changes are needed for local dev; set the R2 values in
production.

`APP_URL` matters more than it looks: share links are built server-side as
`${APP_URL}/s/<slug>`. If you put a custom domain on the app, update `APP_URL`
at the same time or newly created links will point at the old hostname. Existing
links keep working either way — only the slug is stored.

Engine keys are required on the `worker` service to actually generate. Set the
same keys on `web` as well so the generate panel can mark an engine as
configured; the web service never calls the providers itself. Leave them unset
to keep the mock default.

```bash
railway variables set KIRI_API_KEY=<key> --service worker --skip-deploys
railway variables set FAL_KEY=<key> --service worker --skip-deploys
railway variables set TRIPO_API_KEY=<key> --service worker --skip-deploys
railway variables set ATLAS_API_KEY=<key> --service worker --skip-deploys
railway variables set SPLAT_WORKER_URL=https://your-gpu-host --service worker --skip-deploys
railway variables set SPLAT_WORKER_SECRET=<secret> --service worker --skip-deploys
railway up --service worker
```

`MESHY_AI_MODEL` / `MESHY_TEXTURE_RESOLUTION` tune Meshy. `KIRI_SCAN`
(`3dgs`/`photo`), `KIRI_MESH`, `KIRI_MASK` tune KIRI. `FAL_TRELLIS_RESOLUTION`
is `512`/`1024`/`1536`. `ATLAS_REFINE=false` runs the cheaper draft splat;
`ATLAS_MESH=true` also extracts a GLB. Atlas keys need scopes `tasks.create`,
`operations.read`, `assets.create`, `assets.read`.

### Splat worker (COLMAP + gsplat)

The app worker never trains splats itself. Deploy `workers/splat-worker`
(Docker on RunPod or any NVIDIA host, or `modal deploy`) and point
`SPLAT_WORKER_URL` at it. The GPU host must be able to fetch the scene's
presigned asset URLs. Full steps: `workers/splat-worker/README.md`.

### How to test each engine

1. Create a **Vehicle** scene, upload a slow walk-around video plus photos.
2. Generate with **mock** first to confirm the queue, viewer, and share link.
3. Set one provider key, redeploy the worker, then **Run another engine** on
   the same scene. Repeat for each engine you want to compare.
4. Use **Compare** in the viewer to open two outputs side-by-side. Check the
   fidelity label: reconstruction vs AI-generated preview.
5. Open the share link in a private window: orbit still works, download stays
   hidden, password / expiry / revoke still apply.
6. On a READY mock scene, click **Add photos / video to sharpen**, upload
   another photo, and confirm the viewer reloads with the sharpened model and
   Before / After toggles.

`ADS_ENABLED` is the master switch for Google AdSense. With `ADS_ENABLED` +
`ADS_CLIENT` (your `ca-pub-…` publisher ID) the `adsbygoogle.js` loader is
rendered in the root layout `<head>` on every page — that is what Google's
site review checks for, so the site can be verified before any ad unit
exists. Add `ADS_SLOT` (a display ad unit ID) and a single banner appears
under the model on public `/s/<slug>` pages — nowhere else, and never on an
owner's own dashboard (`src/lib/ads.ts`, `src/components/AdBanner.tsx`).
Setting the vars needs a `railway up` rebuild, not just `railway redeploy`.
There is no consent/CMP layer yet, so check your obligations before serving
EU traffic at scale.

## Deployment (Railway)

Two services plus managed Postgres. The repo has a GitHub remote
(`galtheking202/3DAI`), but nothing auto-deploys from it — deploys go through
the CLI:

```bash
railway up --service web        # runs `prisma migrate deploy` on boot
railway up --service worker
```

`railway run --service web -- <cmd>` runs a local command with production
variables — useful for one-off scripts.

### Service config lives in Railway, not in this repo

`railway.web.json` / `railway.worker.json` are **not read by Railway** — Railway
deprecated `railway.json`/`railway.toml` config-as-code in favor of
`.railway/railway.ts`, and silently ignores the old files rather than erroring.
Each service's build/start command is instead set directly on the service
(Settings → Deploy in the dashboard, or `serviceInstanceUpdate` over the GraphQL
API). If a service ever needs relinking or was created from a template, set these
by hand — copying them from the JSON files above, which are kept only as
human-readable reference:

| Service  | Build command         | Start command       | Restart policy |
| -------- | ---------------------- | -------------------- | --------------- |
| `web`    | `npm run build`         | `npm run start:web`  | on failure       |
| `worker` | `npm run db:generate`   | `npm run worker`     | always           |

Symptom if this is ever wrong: `web` runs plain `next start` instead of
`start:web`, which logs `"next start" does not work with "output: standalone"`
and skips `prisma migrate deploy` — the app then 500s on any query against a
table from an unapplied migration.

Likewise, `railway redeploy` restarts the **previous build's** snapshot,
config included — it will not pick up a build/start command change you just
made. Use `railway up --service <name>` for a fresh build when service config
or source has changed; `redeploy` is only for restarting the current one as-is.

### Object storage needs a CORS policy

**This is the one thing that will silently break production.** The browser talks
to storage directly — presigned `PUT`s when uploading, presigned `GET`s when the
viewer streams a model. MinIO allows cross-origin by default, so local dev works
unconfigured and the problem only appears in production, where R2 refuses and
the browser blocks the response before any JS sees it. The upload or viewer just
fails with no useful error.

```bash
railway run --service web -- npm run cors            # show current policy
railway run --service web -- npm run cors -- --apply # write it (needs an admin token)
```

The app's own R2 token usually has object read/write but not bucket admin, in
which case `--apply` returns `Access Denied` and you set the policy in the
Cloudflare dashboard instead (R2 → bucket → Settings → CORS Policy):

```json
[
  {
    "AllowedOrigins": ["https://your-app-domain", "http://localhost:3000"],
    "AllowedMethods": ["GET", "HEAD", "PUT"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["Content-Length", "Content-Range", "Content-Type", "ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

`PUT` matters as much as `GET` — uploads break without it. `Content-Length`
drives the viewer's progress bar and `Content-Range` is needed for Spark's
ranged splat streaming. Add any custom domain here too.

### Email deliverability needs its own subdomain

`EMAIL_FROM` should not be an address on your bare root domain if that domain
(or any address on it) is also used for bulk/marketing/cold-outreach sending —
Gmail and friends score reputation at the domain level, so a poisoned root
domain drags transactional mail (magic links, scene-ready notices) into spam
right along with it, even though SPF/DKIM verify fine.

Fix: create a subdomain used for **nothing but this app's transactional mail**
(e.g. `mail.<yourdomain>`), verify it as its own domain in Resend, and point
`EMAIL_FROM` at an address on it. Its reputation stays isolated from whatever
else the root domain sends. Steps:

1. Resend → Domains → Add Domain → `mail.<yourdomain>`
2. Add the 3 DNS records Resend returns (one DKIM `TXT`, one SPF `TXT`, one SPF
   `MX`) at your DNS provider, all scoped under `mail.<yourdomain>`
3. Wait for Resend to flip the domain to `verified` — DNS itself resolves
   correctly within seconds, but Resend's own recheck can lag **up to ~30
   minutes** behind that; a `pending` status right after adding records is
   normal, not a misconfiguration
4. Set `EMAIL_FROM="3DAI <onboarding@mail.<yourdomain>>"` on the `web` service
   and redeploy

### Seeding a deployed environment

Railway's Postgres is only reachable from inside its private network, while R2
is reachable from anywhere, so the seed splits into two phases:

```bash
railway run --service web -- node --import tsx scripts/seed-showcase.ts --upload-only manifest.json
# then, from somewhere that can reach the database:
node --import tsx scripts/seed-showcase.ts --db-only manifest.json
```

Scene ids are minted up front so both phases agree on storage keys. For the
database half you need a route to Postgres — enable the TCP proxy on the
Postgres service in the Railway dashboard and swap the host/port of
`DATABASE_URL` for the proxy's.

## Known gaps

- **`Generator3D` is still a single blocking call.** Paid engines persist a
  provider task id in scene state so a retry can resume, but `Job` has no
  `providerRef`/`progress` columns yet.
- **No stale-job reaper.** A worker crash leaves a job `RUNNING` and the scene
  stuck `PROCESSING` forever.
- **Splat worker needs a GPU** and a reachable URL for presigned asset GETs.
  Local MinIO on localhost is not reachable from a remote GPU host.
- **Atlas / fal / Tripo / KIRI need live keys** to produce a real model; without
  them the picker shows the missing env var and mock remains the default.
- **No share preview image.** Links unfurl with title and description but no
  thumbnail.
- **Session ids are `cuid()`**, used directly as the cookie value.
- **No rate limit on `/api/auth/request`.**
- **Sharpen needs the original engine to support refine** (`mock` locally,
  `splat` with a GPU worker). Other engines keep the previous model if a
  sharpen pass is requested.
- Orphaned storage objects are never collected.
- Unit tests live under `npm test`. `npm run lint` uses Next.js ESLint.
