# 3DAI Capture (iOS)

Native iOS 17+ capture app for objects and vehicles. Uses ARKit world tracking,
optional LiDAR scene depth, and AVFoundation HEVC recording. Platform-independent
logic lives in the `ThreeDAICore` Swift package so it can be unit-tested without
a device.

The Xcode project is committed at `mobile/ios/ThreeDAICapture.xcodeproj`, with a
shared `ThreeDAICapture` scheme, so Xcode Cloud can archive and upload to
TestFlight without running XcodeGen first. `project.yml` stays in the tree if
you want to regenerate locally.

## Requirements

- Apple Developer Program membership (for device signing and TestFlight)
- Xcode 15.2 or later for local runs
- A physical iPhone (ARKit does not run in Simulator). LiDAR depth needs a Pro
  model; other iPhones fall back to VIO-only (`tracking: "arkit-vio"`).

## Open and run locally

```bash
cd mobile/ios
open ThreeDAICapture.xcodeproj
```

In Xcode:

1. Select the **ThreeDAICapture** target → Signing & Capabilities → pick your team.
2. Confirm the bundle identifier `com.objectviewer.threedai.capture` (change it
   if that ID is already taken in your developer account).
3. Plug in an iPhone, trust the computer, and choose that device as the run destination.
4. Run. Allow camera access when prompted.
5. In **Settings**, set the server URL (default `https://object-viewer.com`) and
   sign in. The current 3DAI API uses the `sid` session cookie: request a magic
   link, open it in the in-app browser, and the cookie is stored in the Keychain.
   You can also paste a session token.

Optional: regenerate the project from `project.yml` with
[XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen && xcodegen generate`).
Do not commit a regenerated project unless the shared scheme and package
reference still match this README.

## Xcode Cloud → TestFlight

Use Xcode Cloud only. No GitHub Actions workflow is required.

1. In [App Store Connect](https://appstoreconnect.apple.com), create an app
   record whose bundle ID matches the Xcode target
   (`com.objectviewer.threedai.capture` unless you changed it). Enable TestFlight.
2. In Xcode, open `mobile/ios/ThreeDAICapture.xcodeproj`, sign in with the Apple
   ID that belongs to the Developer Program team, and choose
   **Product → Xcode Cloud → Create Workflow**. You can also start from
   App Store Connect → the app → Xcode Cloud.
3. Grant Xcode Cloud access to GitHub and select **`galtheking202/3DAI`**.
4. When asked for the project, pick **`mobile/ios/ThreeDAICapture.xcodeproj`**
   (not the repo root). Select the shared scheme **`ThreeDAICapture`**.
5. Set the team to your Apple Developer Program team. Leave signing on
   **Automatically manage signing**. Xcode Cloud will create the distribution
   certificate and App Store profile.
6. Add a workflow (for example `TestFlight`) with:
   - Start condition: branch changes on `main`, or a manual start
   - Action: **Archive** with configuration **Release**
   - Post-action: **TestFlight Internal Testing** (or External Testing once
     the build is approved)
7. Save the workflow and start a build. Xcode Cloud clones the repo, runs
   `mobile/ios/ci_scripts/ci_post_clone.sh`, resolves the local
   `Packages/ThreeDAICore` package, archives with the shared scheme, and
   uploads the IPA to TestFlight.

`Info.plist` sets `ITSAppUsesNonExemptEncryption` to `NO`, so TestFlight does
not stall on the export-compliance questionnaire for this HTTPS-only client.

`CURRENT_PROJECT_VERSION` is `1` and `MARKETING_VERSION` is `0.1.0`. Bump the
build number before each TestFlight upload if App Store Connect rejects a
duplicate `CFBundleVersion`.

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
