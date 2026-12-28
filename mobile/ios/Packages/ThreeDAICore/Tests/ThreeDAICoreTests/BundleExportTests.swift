import XCTest
@testable import ThreeDAICore

final class BundleExportTests: XCTestCase {
    func testManifestAndTransformsRoundTrip() throws {
        let coverage = CoverageTracker()
        for az in stride(from: 0.0, to: 360.0, by: 10) {
            coverage.observe(elevationDeg: 20, azimuthDeg: az)
            coverage.observe(elevationDeg: 0, azimuthDeg: az)
            coverage.observe(elevationDeg: 45, azimuthDeg: az)
        }

        let captureId = "11111111-2222-3333-4444-555555555555"
        let frame = FramePose(
            frameIndex: 0,
            timestamp: 1.5,
            videoTime: 0.0,
            transformMatrix: Coordinates.identityMatrix(),
            flX: 1400,
            flY: 1400,
            cx: 540,
            cy: 960,
            w: 1080,
            h: 1920,
            trackingState: .normal,
            depthPath: "depth/0.png",
            confidencePath: "confidence/0.png",
            depthW: 256,
            depthH: 192,
            exposureDurationS: 0.008,
            iso: 64,
            blurScore: 120,
            elevationDeg: 20,
            azimuthDeg: 0,
            distanceM: 1.4
        )
        let transforms = TransformsFile(
            w: 1080,
            h: 1920,
            depthW: 256,
            depthH: 192,
            flX: 1400,
            flY: 1400,
            cx: 540,
            cy: 960,
            frames: [frame]
        )
        let manifest = CaptureManifest(
            captureId: captureId,
            mode: .orbit,
            parentSceneId: nil,
            sceneKind: .object,
            platform: .ios,
            device: DeviceInfo(model: "iPhone16,1", osVersion: "17.0", lidar: true),
            tracking: .arkitLidar,
            createdAt: "2026-12-28T18:00:00Z",
            rgb: RGBInfo(
                filename: "capture.mov",
                codec: "hevc",
                width: 1080,
                height: 1920,
                fps: 30,
                durationS: 12,
                orientationBaked: true,
                container: "mov"
            ),
            poses: PosesRef(frameCount: 1),
            depth: DepthRef(width: 256, height: 192, frameCount: 1),
            confidence: ConfidenceRef(width: 256, height: 192, frameCount: 1),
            coverage: coverage.snapshot()
        )

        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let writer = CaptureBundleWriter()
        let depth = DepthFrame(
            index: 0,
            width: 256,
            height: 192,
            millimetres: Array(repeating: 1200, count: 256 * 192),
            confidence: Array(repeating: 2, count: 256 * 192)
        )
        try writer.write(
            manifest: manifest,
            transforms: transforms,
            depthFrames: [depth],
            imu: [IMUSample(t: 0, gx: 0, gy: 0, gz: 0, ax: 0, ay: -9.8, az: 0)],
            to: dir
        )

        let decodedManifest = try JSONCoding.decoder.decode(
            CaptureManifest.self,
            from: Data(contentsOf: dir.appendingPathComponent("manifest.json"))
        )
        XCTAssertEqual(decodedManifest.schema, "3dai-capture")
        XCTAssertEqual(decodedManifest.version, 1)
        XCTAssertEqual(decodedManifest.depth?.width, 256)
        XCTAssertEqual(decodedManifest.depth?.height, 192)
        XCTAssertEqual(decodedManifest.conventions.depthUpsampled, false)
        XCTAssertTrue(decodedManifest.coverage.ready)

        let decodedTransforms = try JSONCoding.decoder.decode(
            TransformsFile.self,
            from: Data(contentsOf: dir.appendingPathComponent("poses/transforms.json"))
        )
        XCTAssertEqual(decodedTransforms.cameraModel, .pinhole)
        XCTAssertEqual(decodedTransforms.w, 1080)
        XCTAssertEqual(decodedTransforms.h, 1920)
        XCTAssertEqual(decodedTransforms.depthW, 256)
        XCTAssertEqual(decodedTransforms.depthH, 192)
        XCTAssertEqual(decodedTransforms.frames[0].depthScale, 0.001)
        XCTAssertEqual(decodedTransforms.frames[0].transformMatrix.count, 4)

        let zipURL = try writer.packageZip(
            bundleDirectory: dir,
            captureId: captureId,
            destinationDirectory: FileManager.default.temporaryDirectory
        )
        XCTAssertEqual(zipURL.lastPathComponent, "capture-\(captureId).3dai.zip")
        let zipData = try Data(contentsOf: zipURL)
        XCTAssertGreaterThan(zipData.count, 100)
        XCTAssertEqual(Array(zipData.prefix(2)), [0x50, 0x4b])

        let depthPNG = try Data(contentsOf: dir.appendingPathComponent("depth/0.png"))
        XCTAssertEqual(Array(depthPNG.prefix(8)), [137, 80, 78, 71, 13, 10, 26, 10])
        try? FileManager.default.removeItem(at: dir)
        try? FileManager.default.removeItem(at: zipURL)
    }

    func testDepthMillimetreConversionKeepsInvalidZero() {
        let mm = PNGEncoder.millimetres(fromMetres: [0, -1, .nan, 1.234, 0.0004])
        XCTAssertEqual(mm[0], 0)
        XCTAssertEqual(mm[1], 0)
        XCTAssertEqual(mm[2], 0)
        XCTAssertEqual(mm[3], 1234)
        XCTAssertEqual(mm[4], 0)
    }
}
