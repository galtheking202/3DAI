import ARKit
import AVFoundation
import CoreImage
import CoreMotion
import Foundation
import ThreeDAICore
import UIKit
import simd

struct LiveCaptureState {
    var warnings: [GuidanceWarning] = []
    var coverage: CoverageSnapshot
    var framing: FramingEstimate?
    var tracking: TrackingKind
    var isRecording: Bool = false
    var elapsed: TimeInterval = 0
    var sharpen: SharpenState?
    var blurScore: Double = 0
    var angularVelocity: Double = 0
}

/// Single ARWorldTrackingConfiguration session: 1080p HEVC with upright
/// orientation baking, 6DoF poses, and optional native LiDAR depth.
final class ARKitCaptureSession: NSObject, ARSessionDelegate {
    let session = ARSession()
    let coverage = CoverageTracker()
    let evaluator = GuidanceEvaluator()
    let analyzer = BlurAndFramingAnalyzer()

    private(set) var tracking: TrackingKind = .arkitVio
    private(set) var lidarEnabled = false
    private var mode: CaptureMode = .orbit
    private var sceneKind: SceneKind = .object
    private var parentSceneId: String?
    private var originalDistanceM: Double = 1.5
    private var objectCentre = Vec3(0, 0, 0)
    private var hasAnchor = false

    private var writer: AVAssetWriter?
    private var writerInput: AVAssetWriterInput?
    private var adaptor: AVAssetWriterInputPixelBufferAdaptor?
    private var videoURL: URL?
    private var startedAt: TimeInterval?
    private var lastPoseTime: TimeInterval?
    private var lastAzimuth: Double?
    private var lastDepthSample: TimeInterval = 0
    private var frameIndex = 0
    private var poses: [FramePose] = []
    private var depthFrames: [DepthFrame] = []
    private var imu: [IMUSample] = []
    private var recordedFrames = 0
    private var uprightSize = (w: 1080, h: 1920)
    private var lastIntrinsics = Intrinsics(fx: 1400, fy: 1400, cx: 540, cy: 960, width: 1080, height: 1920)
    private var sharpenState: SharpenState?
    private var exposureLocked = false
    private let motion = CMMotionManager()
    private let workQueue = DispatchQueue(label: "threedai.capture.session")
    private var lastLive = LiveCaptureState(coverage: CoverageTracker().snapshot(), tracking: .arkitVio)

    var onUpdate: ((LiveCaptureState) -> Void)?

    override init() {
        super.init()
        session.delegate = self
        session.delegateQueue = workQueue
    }

    func startPreview() {
        let config = ARWorldTrackingConfiguration()
        config.worldAlignment = .gravity
        if let format = preferredFormat() {
            config.videoFormat = format
        }
        if ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth) {
            config.frameSemantics.insert(.sceneDepth)
            lidarEnabled = true
            tracking = .arkitLidar
        } else {
            lidarEnabled = false
            tracking = .arkitVio
        }
        session.run(config, options: [.resetTracking, .removeExistingAnchors])
        startIMU()
    }

    func pause() {
        session.pause()
        motion.stopDeviceMotionUpdates()
    }

    func setExposureLocked(_ locked: Bool) {
        exposureLocked = locked
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) else { return }
        do {
            try device.lockForConfiguration()
            if locked {
                if device.isExposureModeSupported(.locked) { device.exposureMode = .locked }
                if device.isWhiteBalanceModeSupported(.locked) { device.whiteBalanceMode = .locked }
            } else {
                if device.isExposureModeSupported(.continuousAutoExposure) {
                    device.exposureMode = .continuousAutoExposure
                }
                if device.isWhiteBalanceModeSupported(.continuousAutoWhiteBalance) {
                    device.whiteBalanceMode = .continuousAutoWhiteBalance
                }
            }
            device.unlockForConfiguration()
        } catch {
            // Preview still works if the capture device is busy with ARKit.
        }
    }

    func anchorCentre(from frame: ARFrame? = nil) {
        let current = frame ?? session.currentFrame
        guard let current else { return }
        let t = current.camera.transform
        // Point ~1.2 m in front of the camera, OpenGL -Z forward.
        let forward = SIMD3<Float>(-t.columns.2.x, -t.columns.2.y, -t.columns.2.z)
        let origin = SIMD3<Float>(t.columns.3.x, t.columns.3.y, t.columns.3.z)
        var distance: Float = 1.2
        if let d = medianDepth(current) { distance = Float(d) }
        let p = origin + simd_normalize(forward) * distance
        objectCentre = Vec3(Double(p.x), Double(p.y), Double(p.z))
        hasAnchor = true
        originalDistanceM = Double(distance)
    }

    func startRecording(
        mode: CaptureMode,
        sceneKind: SceneKind,
        parentSceneId: String?,
        originalDistanceM: Double?,
        lockExposure: Bool
    ) throws {
        self.mode = mode
        self.sceneKind = sceneKind
        self.parentSceneId = parentSceneId
        if let originalDistanceM { self.originalDistanceM = originalDistanceM }
        coverage.reset()
        poses.removeAll()
        depthFrames.removeAll()
        imu.removeAll()
        frameIndex = 0
        recordedFrames = 0
        startedAt = nil
        lastPoseTime = nil
        lastAzimuth = nil
        sharpenState = mode == .sharpen ? SharpenState(originalDistanceM: self.originalDistanceM) : nil
        if !hasAnchor { anchorCentre() }
        setExposureLocked(lockExposure)

        let url = FileManager.default.temporaryDirectory.appendingPathComponent("capture-\(UUID().uuidString).mov")
        videoURL = url
        let writer = try AVAssetWriter(outputURL: url, fileType: .mov)
        let settings: [String: Any] = [
            AVVideoCodecKey: AVVideoCodecType.hevc,
            AVVideoWidthKey: uprightSize.w,
            AVVideoHeightKey: uprightSize.h,
        ]
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
        input.expectsMediaDataInRealTime = true
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(
            assetWriterInput: input,
            sourcePixelBufferAttributes: [
                kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
                kCVPixelBufferWidthKey as String: uprightSize.w,
                kCVPixelBufferHeightKey as String: uprightSize.h,
            ]
        )
        guard writer.canAdd(input) else {
            throw NSError(domain: "ThreeDAICapture", code: 1, userInfo: [NSLocalizedDescriptionKey: "Cannot add video input"])
        }
        writer.add(input)
        writer.startWriting()
        writer.startSession(atSourceTime: .zero)
        self.writer = writer
        self.writerInput = input
        self.adaptor = adaptor
        lastLive.isRecording = true
    }

    func stopRecording() async throws -> FinishedCapture {
        lastLive.isRecording = false
        writerInput?.markAsFinished()
        await writer?.finishWriting()
        guard let videoURL else {
            throw NSError(domain: "ThreeDAICapture", code: 2, userInfo: [NSLocalizedDescriptionKey: "No video"])
        }

        let captureId = UUID().uuidString.lowercased()
        let duration = poses.last?.videoTime ?? 0
        let depthCount = depthFrames.count
        let depthW = depthFrames.first?.width
        let depthH = depthFrames.first?.height
        let coverageSnap = coverage.snapshot()
        var sharpenMeta: SharpenMetadata?
        if mode == .sharpen, let parentSceneId {
            sharpenMeta = SharpenMetadata(
                parentSceneId: parentSceneId,
                originalDistanceM: originalDistanceM,
                minSharpFrames: evaluator.config.sharpen.minSharpFrames,
                sharpFrameCount: sharpenState?.sharpFrameCount ?? 0,
                startedAtMediumDistance: sharpenState?.startedAtMediumDistance ?? false,
                movedCloser: sharpenState?.movedCloser ?? false
            )
        }

        let transforms = TransformsFile(
            cameraModel: .pinhole,
            w: uprightSize.w,
            h: uprightSize.h,
            depthW: depthW,
            depthH: depthH,
            flX: lastIntrinsics.fx,
            flY: lastIntrinsics.fy,
            cx: lastIntrinsics.cx,
            cy: lastIntrinsics.cy,
            frames: poses
        )
        let manifest = CaptureManifest(
            captureId: captureId,
            mode: mode,
            parentSceneId: parentSceneId,
            sceneKind: sceneKind,
            platform: .ios,
            device: DeviceInfo(
                model: deviceModel(),
                osVersion: UIDevice.current.systemVersion,
                name: UIDevice.current.name,
                lidar: lidarEnabled
            ),
            tracking: tracking,
            createdAt: ISO8601DateFormatter().string(from: Date()),
            rgb: RGBInfo(
                filename: videoURL.lastPathComponent,
                codec: "hevc",
                width: uprightSize.w,
                height: uprightSize.h,
                fps: 30,
                durationS: duration,
                orientationBaked: true,
                container: "mov"
            ),
            poses: PosesRef(frameCount: poses.count),
            depth: (depthW != nil && depthH != nil) ? DepthRef(width: depthW!, height: depthH!, frameCount: depthCount) : nil,
            confidence: (depthW != nil && depthH != nil) ? ConfidenceRef(width: depthW!, height: depthH!, frameCount: depthCount) : nil,
            imu: imu.isEmpty ? nil : IMURef(sampleCount: imu.count),
            coverage: coverageSnap,
            sharpen: sharpenMeta
        )

        let bundleDir = FileManager.default.temporaryDirectory.appendingPathComponent("bundle-\(captureId)")
        let writerCore = CaptureBundleWriter()
        try writerCore.write(manifest: manifest, transforms: transforms, depthFrames: depthFrames, imu: imu, to: bundleDir)
        let zipURL = try writerCore.packageZip(
            bundleDirectory: bundleDir,
            captureId: captureId,
            destinationDirectory: FileManager.default.temporaryDirectory
        )
        return FinishedCapture(
            captureId: captureId,
            mode: mode,
            sceneKind: sceneKind,
            parentSceneId: parentSceneId,
            videoURL: videoURL,
            bundleURL: zipURL,
            coverage: coverageSnap,
            originalDistanceM: originalDistanceM
        )
    }

    func session(_ session: ARSession, didUpdate frame: ARFrame) {
        let recording = writer != nil && lastLive.isRecording
        let blur = analyzer.blurScore(pixelBuffer: frame.capturedImage)
        let camera = matrixRows(frame.camera.transform)
        let position = Coordinates.cameraPosition(fromCameraToWorld: camera)
        if !hasAnchor { anchorCentre(from: frame) }
        let angles = Coordinates.orbitAngles(camera: position, centre: objectCentre)

        var angular = 0.0
        if let lastAzimuth, let lastPoseTime {
            let dt = max(1e-3, frame.timestamp - lastPoseTime)
            angular = Coordinates.angularDeltaDeg(angles.azimuthDeg, lastAzimuth) / dt
        }

        let trackingState: TrackingState = {
            if case .normal = frame.camera.trackingState { return .normal }
            return .limited
        }()

        Task {
            let framing = await analyzer.framing(frame: frame, viewport: CGSize(width: uprightSize.w, height: uprightSize.h))
            let distance = framing.distanceM ?? angles.distanceM
            let sample = GuidanceSample(
                angularVelocityDegPerSec: angular,
                blurScore: blur,
                trackingState: trackingState,
                framing: FramingObservation(fill: framing.fill, touchesEdge: framing.touchesEdge),
                distanceM: distance
            )
            if recording {
                coverage.observe(elevationDeg: angles.elevationDeg, azimuthDeg: angles.azimuthDeg)
                if var sharpenState {
                    sharpenState = evaluator.advanceSharpen(sharpenState, sample: sample)
                    self.sharpenState = sharpenState
                }
                appendFrame(
                    frame: frame,
                    camera: camera,
                    blur: blur,
                    trackingState: trackingState,
                    angles: angles,
                    distance: distance
                )
                appendVideo(frame: frame)
            }
            let warnings = evaluator.warnings(for: sample, mode: mode, sharpen: sharpenState)
            let live = LiveCaptureState(
                warnings: warnings,
                coverage: coverage.snapshot(),
                framing: framing,
                tracking: tracking,
                isRecording: recording,
                elapsed: startedAt.map { frame.timestamp - $0 } ?? 0,
                sharpen: sharpenState,
                blurScore: blur,
                angularVelocity: angular
            )
            lastLive = live
            lastAzimuth = angles.azimuthDeg
            lastPoseTime = frame.timestamp
            DispatchQueue.main.async { self.onUpdate?(live) }
        }
    }

    private func appendFrame(
        frame: ARFrame,
        camera: [[Double]],
        blur: Double,
        trackingState: TrackingState,
        angles: (elevationDeg: Double, azimuthDeg: Double, distanceM: Double),
        distance: Double
    ) {
        if startedAt == nil { startedAt = frame.timestamp }
        let videoTime = frame.timestamp - (startedAt ?? frame.timestamp)
        let sensor = sensorIntrinsics(frame)
        let upright = Coordinates.uprightIntrinsics(sensor, rotation: .clockwise90)
        lastIntrinsics = upright
        uprightSize = (upright.width == 1080 || upright.height == 1920) ? (upright.width, upright.height) : (1080, 1920)

        var depthPath: String?
        var confidencePath: String?
        var depthW: Int?
        var depthH: Int?
        let minInterval = 1.0 / evaluator.config.depthSampleHz
        if lidarEnabled, frame.timestamp - lastDepthSample >= minInterval, let depth = frame.sceneDepth {
            lastDepthSample = frame.timestamp
            if let packed = packDepth(depth, index: frameIndex) {
                depthFrames.append(packed)
                depthPath = "depth/\(frameIndex).png"
                confidencePath = packed.confidence == nil ? nil : "confidence/\(frameIndex).png"
                depthW = packed.width
                depthH = packed.height
            }
        }

        let exposure = currentExposure()
        poses.append(
            FramePose(
                frameIndex: frameIndex,
                timestamp: frame.timestamp,
                videoTime: videoTime,
                transformMatrix: camera,
                flX: upright.fx,
                flY: upright.fy,
                cx: upright.cx,
                cy: upright.cy,
                w: upright.width,
                h: upright.height,
                trackingState: trackingState,
                depthPath: depthPath,
                confidencePath: confidencePath,
                depthW: depthW,
                depthH: depthH,
                exposureDurationS: exposure.duration,
                iso: exposure.iso,
                blurScore: blur,
                elevationDeg: angles.elevationDeg,
                azimuthDeg: angles.azimuthDeg,
                distanceM: distance
            )
        )
        frameIndex += 1
    }

    private func appendVideo(frame: ARFrame) {
        guard let adaptor, let writerInput, writerInput.isReadyForMoreMediaData else { return }
        guard let pool = adaptor.pixelBufferPool else { return }
        var out: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, pool, &out)
        guard let out else { return }
        renderUpright(from: frame.capturedImage, to: out)
        let time = CMTime(seconds: frame.timestamp - (startedAt ?? frame.timestamp), preferredTimescale: 600)
        adaptor.append(out, withPresentationTime: time)
        recordedFrames += 1
    }

    private func renderUpright(from src: CVPixelBuffer, to dst: CVPixelBuffer) {
        // Bake portrait upright: rotate sensor landscape 90° clockwise and scale to 1080x1920.
        let ci = CIImage(cvPixelBuffer: src).oriented(.right)
        let context = CIContext(options: [.useSoftwareRenderer: false])
        let target = CGRect(x: 0, y: 0, width: uprightSize.w, height: uprightSize.h)
        let scaled = ci.transformed(by: CGAffineTransform(
            scaleX: target.width / ci.extent.width,
            y: target.height / ci.extent.height
        ))
        context.render(scaled, to: dst)
    }

    private func packDepth(_ depth: ARDepthData, index: Int) -> DepthFrame? {
        let map = depth.depthMap
        CVPixelBufferLockBaseAddress(map, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(map, .readOnly) }
        let w = CVPixelBufferGetWidth(map)
        let h = CVPixelBufferGetHeight(map)
        guard let base = CVPixelBufferGetBaseAddress(map) else { return nil }
        let ptr = base.assumingMemoryBound(to: Float32.self)
        let stride = CVPixelBufferGetBytesPerRow(map) / MemoryLayout<Float32>.size
        var metres = [Float](repeating: 0, count: w * h)
        for y in 0..<h {
            for x in 0..<w {
                metres[y * w + x] = ptr[y * stride + x]
            }
        }
        var confidence: [UInt8]?
        if let cmap = depth.confidenceMap {
            CVPixelBufferLockBaseAddress(cmap, .readOnly)
            defer { CVPixelBufferUnlockBaseAddress(cmap, .readOnly) }
            if let cbase = CVPixelBufferGetBaseAddress(cmap) {
                let cptr = cbase.assumingMemoryBound(to: UInt8.self)
                let cstride = CVPixelBufferGetBytesPerRow(cmap)
                var values = [UInt8](repeating: 0, count: w * h)
                for y in 0..<h {
                    for x in 0..<w {
                        values[y * w + x] = min(2, cptr[y * cstride + x])
                    }
                }
                confidence = values
            }
        }
        return DepthFrame(
            index: index,
            width: w,
            height: h,
            millimetres: PNGEncoder.millimetres(fromMetres: metres),
            confidence: confidence
        )
    }

    private func sensorIntrinsics(_ frame: ARFrame) -> Intrinsics {
        let k = frame.camera.intrinsics
        let res = frame.camera.imageResolution
        return Intrinsics(
            fx: Double(k[0, 0]),
            fy: Double(k[1, 1]),
            cx: Double(k[2, 0]),
            cy: Double(k[2, 1]),
            width: Int(res.width),
            height: Int(res.height)
        )
    }

    private func matrixRows(_ m: simd_float4x4) -> [[Double]] {
        // simd is column-major; JSON stores row-major camera-to-world.
        (0..<4).map { row in
            (0..<4).map { col in Double(m[col][row]) }
        }
    }

    private func preferredFormat() -> ARConfiguration.VideoFormat? {
        let formats = ARWorldTrackingConfiguration.supportedVideoFormats
        let hd = formats.filter { Int($0.imageResolution.width) == 1920 || Int($0.imageResolution.height) == 1920 }
        return hd.max(by: { $0.framesPerSecond < $1.framesPerSecond }) ?? formats.first
    }

    private func medianDepth(_ frame: ARFrame) -> Double? {
        guard let depth = frame.sceneDepth?.depthMap else { return nil }
        CVPixelBufferLockBaseAddress(depth, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(depth, .readOnly) }
        let w = CVPixelBufferGetWidth(depth)
        let h = CVPixelBufferGetHeight(depth)
        guard let base = CVPixelBufferGetBaseAddress(depth) else { return nil }
        let ptr = base.assumingMemoryBound(to: Float32.self)
        let stride = CVPixelBufferGetBytesPerRow(depth) / MemoryLayout<Float32>.size
        let z = ptr[(h / 2) * stride + (w / 2)]
        return z.isFinite && z > 0 ? Double(z) : nil
    }

    private func currentExposure() -> (duration: Double, iso: Double) {
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) else {
            return (0, 0)
        }
        return (device.exposureDuration.seconds, Double(device.iso))
    }

    private func startIMU() {
        guard motion.isDeviceMotionAvailable else { return }
        motion.deviceMotionUpdateInterval = 1.0 / 100.0
        motion.startDeviceMotionUpdates(to: OperationQueue()) { [weak self] motion, _ in
            guard let self, let motion, self.lastLive.isRecording else { return }
            self.imu.append(
                IMUSample(
                    t: motion.timestamp,
                    gx: motion.rotationRate.x,
                    gy: motion.rotationRate.y,
                    gz: motion.rotationRate.z,
                    ax: motion.userAcceleration.x,
                    ay: motion.userAcceleration.y,
                    az: motion.userAcceleration.z
                )
            )
        }
    }

    private func deviceModel() -> String {
        var info = utsname()
        uname(&info)
        return withUnsafePointer(to: &info.machine) {
            $0.withMemoryRebound(to: CChar.self, capacity: 1) { String(cString: $0) }
        }
    }
}
