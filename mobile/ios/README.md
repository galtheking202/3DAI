# 3DAI Capture (iOS)

Native iOS 17+ capture app for objects and vehicles. Uses ARKit world tracking,
optional LiDAR scene depth, and AVFoundation HEVC recording. Platform-independent
logic lives in the `ThreeDAICore` Swift package so it can be unit-tested without
a device.

## Requirements

- macOS with Xcode 15.2 or later
- [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`)
- A physical iPhone (ARKit does not run in Simulator). LiDAR depth needs a Pro
  model; other iPhones fall back to VIO-only (`tracking: "arkit-vio"`).

## Generate and run

```bash
cd mobile/ios
xcodegen generate
open ThreeDAICapture.xcodeproj
```

In Xcode:

1. Select the **ThreeDAICapture** target → Signing & Capabilities → pick your team.
2. Plug in an iPhone, trust the computer, and choose that device as the run destination.
3. Run. Allow camera access when prompted.
4. In **Settings**, set the server URL (default `https://object-viewer.com`) and
   sign in. The current 3DAI API uses the `sid` session cookie: request a magic
   link, open it in the in-app browser, and the cookie is stored in the Keychain.
   You can also paste a session token.

## Unit tests (core package)

On a Mac:

```bash
cd mobile/ios/Packages/ThreeDAICore
swift test
```

On Linux with a Swift toolchain the same `swift test` command runs the
platform-independent tests (bundle export, coordinates, coverage, guidance,
API client mocks).

## What the app records

- Upright 1080p HEVC `.mov` (orientation baked)
- `capture-<uuid>.3dai.zip` with `manifest.json`, `poses/transforms.json`,
  optional native-resolution depth/confidence PNGs, optional IMU jsonl

The RGB video is uploaded as a normal scene asset. The zip is uploaded when the
API accepts `application/zip`; otherwise the video alone still feeds KIRI and
the splat worker.

## Capture HUD

- Three coverage rings: low (−20°…+10°), mid (+10°…+35°), high (+35°…+70°)
- Warning pills: too fast, blurry, clipped, tracking limited
- Exposure / white-balance lock
- Orbit vs Sharpen
- Tap to anchor the object centre
- Finish review lists missing arcs before upload

## Physical-device notes

- Walk a slow circle (~30°/s or slower). Keep the subject inside the frame
  without touching the edges.
- For vehicles, cover two heights as well as a full orbit.
- Sharpen: start at the original medium distance so COLMAP can register the
  new frames, then move closer. The splat worker rejects a refine pass with
  fewer than 3 aligned frames and asks for that medium-then-close path.
- Exposure lock helps glossy paint and indoor lighting stay consistent.
