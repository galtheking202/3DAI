# 3DAI mobile capture

Native capture clients for [object-viewer.com](https://object-viewer.com)
(`galtheking202/3DAI`). The phone records a guided walk-around of an object or
vehicle, writes a locked `3dai-capture` v1 bundle, and uploads it next to a
standard 1080p RGB video so the existing web pipeline and KIRI keep working.

This folder is independent of the Next.js app. Backend ingest of the zip is a
follow-up; until that lands, reconstruction still runs from the RGB video
(COLMAP + gsplat on the `splat` engine from the reconstruction PR, or KIRI).

## Layout

| Path | Role |
| --- | --- |
| `spec/capture-bundle-v1.schema.json` | JSON Schema for `manifest.json` and `poses/transforms.json` |
| `spec/guidance-config.json` | Default HUD / finish thresholds |
| `ios/` | Swift / SwiftUI iOS 17+ app (ARKit + optional LiDAR) |
| `ios/Packages/ThreeDAICore` | Platform-independent models, coverage, guidance, bundle writer, API client |

Android is not in this change. A future `mobile/android/` client should emit
the same bundle (`platform: "android"`, `tracking: "arcore"` or
`"arcore-depth"`).

## Capture flow

1. Sign in (magic link on the website, then paste the `sid` session cookie, or
   complete the link in the in-app browser so the cookie can be stored).
2. Orbit an object or vehicle. The HUD tracks three elevation bands and warns
   on speed, blur, clipping, and limited tracking.
3. Finish writes `capture-<uuid>.3dai.zip` plus the upright 1080p HEVC video.
4. The app creates a scene, uploads both files, and starts generation with
   engine `splat`.
5. When the scene is `READY`, the app mints a `/s/<slug>` share link.
6. **Sharpen a part** starts a second capture (`mode: "sharpen"`) against that
   scene: medium distance first, then closer, at least 10 sharp frames. Upload
   goes to the READY scene and `POST /api/scenes/[id]/refine` queues the
   splat-worker refine pass.

## `3dai-capture` v1 bundle

Archive name: `capture-<uuid>.3dai.zip`.

```
manifest.json
poses/transforms.json
depth/<index>.png          optional, native LiDAR resolution
confidence/<index>.png     optional, native LiDAR resolution
imu/imu.jsonl              optional
```

The RGB video is **not** inside the zip. It is uploaded as a normal scene
asset (`video/mp4` or `video/quicktime`) so KIRI and the current splat worker
can ingest it without knowing about the bundle.

### `manifest.json`

| Field | Values |
| --- | --- |
| `schema` | `"3dai-capture"` |
| `version` | `1` |
| `captureId` | UUID |
| `mode` | `"orbit"` \| `"sharpen"` |
| `parentSceneId` | Scene id when sharpening; otherwise `null` |
| `sceneKind` | `"OBJECT"` \| `"VEHICLE"` |
| `platform` | `"ios"` \| `"android"` |
| `device` | `{ model, osVersion, name?, lidar? }` |
| `tracking` | `"arkit-lidar"` \| `"arkit-vio"` \| `"arcore"` \| `"arcore-depth"` \| `"none"` |
| `createdAt` | ISO-8601 UTC |
| `rgb` | Video sidecar metadata (`width`/`height` after upright bake) |
| `poses` | `{ path: "poses/transforms.json", frameCount }` |
| `depth` | Native map size, `png16-mm`, `scale: 0.001`, or `null` |
| `confidence` | Native map size, `png8-levels` (`0`/`1`/`2`), or `null` |
| `conventions` | OpenGL camera, gravity-aligned world, metres |
| `coverage` | Per-band filled bins and finish readiness |
| `sharpen` | Optional; required when `mode` is `"sharpen"` |

### `poses/transforms.json`

nerfstudio-style cameras:

- `camera_model`: `"PINHOLE"`, or `"OPENCV"` when radial `k1`/`k2` are present
- `w`, `h`: RGB pixel size **after** upright orientation baking
- `depth_w`, `depth_h`: native depth size (typically `256×192` on iPhone LiDAR).
  Depth PNGs are **not** upsampled to 1080p on device
- Top-level and per-frame `fl_x`, `fl_y`, `cx`, `cy`
- Per-frame `transform_matrix`: 4×4 camera-to-world
- `frameIndex`, `timestamp`, `videoTime`
- `trackingState`: `"normal"` \| `"limited"`
- `depth_path`, `confidence_path`
- `depthScale`: `0.001` (PNG millimetres → metres)
- `exposureDurationS`, `iso`, `blurScore`
- `elevationDeg`, `azimuthDeg`, `distanceM`

### Depth and confidence

- Depth: 16-bit unsigned grayscale PNG, millimetres, `0` = invalid, native
  resolution, aligned to the RGB frame (same optical axis; different pixel
  grid).
- Confidence: 8-bit grayscale PNG, `0` low, `1` medium, `2` high.

## Coordinate conversion

World is gravity-aligned, `+Y` up, units metres.

OpenGL / nerfstudio camera axes (what the bundle stores):

- `+X` right
- `+Y` up
- `-Z` forward (camera looks down `-Z`)

`transform_matrix` is **camera-to-world**.

### ARKit

`ARCamera.transform` is already camera-to-world in OpenGL axes, and ARKit
world is gravity-aligned. Store the matrix as-is (column-major `simd_float4x4`
written as row-major JSON rows).

### OpenCV / ARCore camera to OpenGL

OpenCV and ARCore camera axes are `+X` right, `+Y` down, `+Z` forward. Convert
a camera-to-world matrix `T_cv` with

```
S = diag(1, -1, -1, 1)
T_gl = T_cv * S
```

That flips the camera Y and Z axes and leaves the world unchanged.

### Upright orientation baking

ARKit `capturedImage` is in sensor orientation (landscape). The iOS app bakes
the video upright (portrait 1080×1920 on a phone held vertically) and rewrites
intrinsics so `w`/`h`/`cx`/`cy` match the baked pixels.

Sensor size `(Ws, Hs)`, principal point `(cx, cy)`, focals `(fx, fy)`.

**90° clockwise** (typical portrait from landscape-right sensor):

```
w'  = Hs
h'  = Ws
fx' = fy
fy' = fx
cx' = Hs - cy
cy' = cx
```

**90° counter-clockwise**:

```
w'  = Hs
h'  = Ws
fx' = fy
fy' = fx
cx' = cy
cy' = Ws - cx
```

**180°**:

```
w'  = Ws
h'  = Hs
cx' = Ws - cx
cy' = Hs - cy
```

Depth maps stay in native sensor orientation and native resolution. Consumers
that need RGB-aligned depth should rotate the depth grid with the same
upright transform, without changing `depth_w`/`depth_h` stored in the bundle
(those remain the PNG dimensions).

### Elevation and azimuth

Object centre `C`, camera position `P` (from the translation column of
`transform_matrix`):

```
V = P - C
distanceM    = |V|
elevationDeg = atan2(V.y, hypot(V.x, V.z)) * 180/π
azimuthDeg   = atan2(V.x, V.z) * 180/π     # wrapped to [0, 360)
```

Coverage uses 36 azimuth bins of 10° and three elevation bands:

| Band | Elevation |
| --- | --- |
| low | −20° … +10° |
| mid | +10° … +35° |
| high | +35° … +70° |

Finish readiness: mid ≥ 90%, low ≥ 75%, high ≥ 60%. Thresholds live in
`spec/guidance-config.json`.

## How clients talk to object-viewer.com

The iOS client targets the existing 3DAI HTTP API (cookie session today;
`Authorization: Bearer` is sent as well so a future token issuer works
without an app change):

| Step | Request |
| --- | --- |
| Magic link | `POST /api/auth/request` form `email` |
| Create scene | `POST /api/scenes` form `title`, `kind` (`OBJECT`/`VEHICLE`) |
| Presign | `POST /api/scenes/[id]/assets/presign` JSON `{ filename, contentType, sizeBytes }` |
| Upload | `PUT` the presigned URL |
| Confirm | `POST /api/scenes/[id]/assets` JSON `{ key, filename, contentType, sizeBytes }` |
| Generate | `POST /api/scenes/[id]/generate` JSON `{ engine: "splat" }` |
| Poll | `GET /api/scenes/[id]/status` → `QUEUED` / `PROCESSING` / `READY` / `FAILED` |
| Share | `POST /api/scenes/[id]/share` → `{ share: { slug, url } }` (`/s/<slug>`) |
| Sharpen | Upload extras on a `READY` scene, then `POST /api/scenes/[id]/refine` JSON `{ assetIds }` |

The splat worker (`POST /v1/jobs`, `POST /v1/jobs/{id}/refine`) is called by
the 3DAI worker, not by the phone. Refine needs the new frames to share
context with the original orbit: start at medium distance, then move closer.

Current upload rules accept video and image MIME types only. The iOS app
always uploads the RGB video; the `.3dai.zip` upload is attempted as
`application/zip` and treated as optional until the API accepts capture
bundles.

## iOS

See [`ios/README.md`](ios/README.md) for XcodeGen and device testing.
