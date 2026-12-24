# Splat worker (COLMAP + gsplat)

GPU service that turns a walkthrough video and photos into a Gaussian splat
(`.spz` / `.ply`) the 3DAI Spark viewer can render. Tailored for vehicles and
objects: sharp-frame extraction, optional background masks, COLMAP poses,
gsplat training.

Licences: COLMAP (BSD), gsplat (Apache-2.0). Do not substitute Inria 3DGS or
FastGS — those are non-commercial.

## HTTP API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Liveness |
| `POST` | `/v1/jobs` | `{ sceneId, kind, assets: [{ type, mimeType, url }] }` |
| `GET` | `/v1/jobs/{id}` | `{ status, progress, error, outputs }` |
| `GET` | `/v1/jobs/{id}/files/{name}` | Download `.spz` / `.ply` |

Send `Authorization: Bearer $SPLAT_WORKER_SECRET` when the secret is set.

The 3DAI app worker (`GENERATOR=splat` or the scene engine picker) submits a
job, polls, then copies the files into app storage.

## Docker (RunPod / any NVIDIA host)

```bash
docker build -t 3dai-splat-worker workers/splat-worker
docker run --gpus all -p 8080:8080 \
  -e SPLAT_WORKER_SECRET=choose-a-long-secret \
  3dai-splat-worker
```

Point the app worker at it:

```bash
railway variables set SPLAT_WORKER_URL=https://your-gpu-host:8080 --service worker --skip-deploys
railway variables set SPLAT_WORKER_SECRET=choose-a-long-secret --service worker --skip-deploys
railway up --service worker
```

The GPU host must be able to `GET` the app's presigned asset URLs (R2 in
production). Local MinIO on `localhost` is not reachable from a remote GPU.

## Modal

```bash
modal secret create 3dai-splat-worker SPLAT_WORKER_SECRET=choose-a-long-secret
modal deploy workers/splat-worker/modal_app.py
```

Use the printed `*.modal.run` URL as `SPLAT_WORKER_URL`.

## Capture tips (vehicles)

Walk a slow full circle at two heights, keep the vehicle centred, avoid
motion blur, and add 20+ still photos if you have them. Glossy paint is why
the deliverable is a splat rather than a mesh.
