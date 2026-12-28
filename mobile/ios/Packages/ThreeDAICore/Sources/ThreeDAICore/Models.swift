import Foundation

public enum CaptureMode: String, Codable, Sendable {
    case orbit
    case sharpen
}

public enum SceneKind: String, Codable, Sendable {
    case object = "OBJECT"
    case vehicle = "VEHICLE"
}

public enum CapturePlatform: String, Codable, Sendable {
    case ios
    case android
}

public enum TrackingKind: String, Codable, Sendable {
    case arkitLidar = "arkit-lidar"
    case arkitVio = "arkit-vio"
    case arcore
    case arcoreDepth = "arcore-depth"
    case none
}

public enum TrackingState: String, Codable, Sendable {
    case normal
    case limited
}

public enum CameraModel: String, Codable, Sendable {
    case pinhole = "PINHOLE"
    case opencv = "OPENCV"
}

public struct DeviceInfo: Codable, Sendable, Equatable {
    public var model: String
    public var osVersion: String
    public var name: String?
    public var lidar: Bool?

    public init(model: String, osVersion: String, name: String? = nil, lidar: Bool? = nil) {
        self.model = model
        self.osVersion = osVersion
        self.name = name
        self.lidar = lidar
    }
}

public struct RGBInfo: Codable, Sendable, Equatable {
    public var filename: String
    public var codec: String
    public var width: Int
    public var height: Int
    public var fps: Double
    public var durationS: Double?
    public var orientationBaked: Bool
    public var container: String?

    public init(
        filename: String,
        codec: String,
        width: Int,
        height: Int,
        fps: Double,
        durationS: Double? = nil,
        orientationBaked: Bool,
        container: String? = nil
    ) {
        self.filename = filename
        self.codec = codec
        self.width = width
        self.height = height
        self.fps = fps
        self.durationS = durationS
        self.orientationBaked = orientationBaked
        self.container = container
    }
}

public struct PosesRef: Codable, Sendable, Equatable {
    public var path: String
    public var frameCount: Int

    public init(path: String = "poses/transforms.json", frameCount: Int) {
        self.path = path
        self.frameCount = frameCount
    }
}

public struct DepthRef: Codable, Sendable, Equatable {
    public var pathPattern: String
    public var width: Int
    public var height: Int
    public var format: String
    public var unit: String
    public var scale: Double
    public var invalidValue: Int
    public var frameCount: Int
    public var alignedToRgb: Bool

    public init(width: Int, height: Int, frameCount: Int) {
        self.pathPattern = "depth/<index>.png"
        self.width = width
        self.height = height
        self.format = "png16-mm"
        self.unit = "millimetre"
        self.scale = 0.001
        self.invalidValue = 0
        self.frameCount = frameCount
        self.alignedToRgb = true
    }
}

public struct ConfidenceRef: Codable, Sendable, Equatable {
    public var pathPattern: String
    public var width: Int
    public var height: Int
    public var format: String
    public var levels: [String: String]
    public var frameCount: Int

    public init(width: Int, height: Int, frameCount: Int) {
        self.pathPattern = "confidence/<index>.png"
        self.width = width
        self.height = height
        self.format = "png8-levels"
        self.levels = ["0": "low", "1": "medium", "2": "high"]
        self.frameCount = frameCount
    }
}

public struct IMURef: Codable, Sendable, Equatable {
    public var path: String
    public var sampleCount: Int

    public init(path: String = "imu/imu.jsonl", sampleCount: Int) {
        self.path = path
        self.sampleCount = sampleCount
    }
}

public struct Conventions: Codable, Sendable, Equatable {
    public var cameraAxes: String
    public var cameraAxesDetail: String
    public var world: String
    public var worldDetail: String
    public var units: String
    public var transform: String
    public var rgbOrientation: String
    public var depthResolution: String
    public var depthUpsampled: Bool

    public static let v1 = Conventions(
        cameraAxes: "opengl",
        cameraAxesDetail: "+X right, +Y up, -Z forward",
        world: "gravity-aligned",
        worldDetail: "+Y up",
        units: "metre",
        transform: "camera-to-world",
        rgbOrientation: "upright-baked",
        depthResolution: "native",
        depthUpsampled: false
    )

    public init(
        cameraAxes: String,
        cameraAxesDetail: String,
        world: String,
        worldDetail: String,
        units: String,
        transform: String,
        rgbOrientation: String,
        depthResolution: String,
        depthUpsampled: Bool
    ) {
        self.cameraAxes = cameraAxes
        self.cameraAxesDetail = cameraAxesDetail
        self.world = world
        self.worldDetail = worldDetail
        self.units = units
        self.transform = transform
        self.rgbOrientation = rgbOrientation
        self.depthResolution = depthResolution
        self.depthUpsampled = depthUpsampled
    }
}

public struct BandCoverage: Codable, Sendable, Equatable {
    public var filledBins: Int
    public var totalBins: Int
    public var fraction: Double
    public var filled: [Bool]

    public init(filledBins: Int, totalBins: Int = 36, fraction: Double, filled: [Bool]) {
        self.filledBins = filledBins
        self.totalBins = totalBins
        self.fraction = fraction
        self.filled = filled
    }
}

public struct CoverageSnapshot: Codable, Sendable, Equatable {
    public var azimuthBins: Int
    public var ready: Bool
    public var bands: [String: BandCoverage]
    public var missingArcs: [String]

    public init(azimuthBins: Int = 36, ready: Bool, bands: [String: BandCoverage], missingArcs: [String]) {
        self.azimuthBins = azimuthBins
        self.ready = ready
        self.bands = bands
        self.missingArcs = missingArcs
    }
}

public struct SharpenMetadata: Codable, Sendable, Equatable {
    public var parentSceneId: String
    public var parentCaptureId: String?
    public var originalDistanceM: Double?
    public var minSharpFrames: Int
    public var sharpFrameCount: Int
    public var startedAtMediumDistance: Bool
    public var movedCloser: Bool

    public init(
        parentSceneId: String,
        parentCaptureId: String? = nil,
        originalDistanceM: Double? = nil,
        minSharpFrames: Int = 10,
        sharpFrameCount: Int = 0,
        startedAtMediumDistance: Bool = false,
        movedCloser: Bool = false
    ) {
        self.parentSceneId = parentSceneId
        self.parentCaptureId = parentCaptureId
        self.originalDistanceM = originalDistanceM
        self.minSharpFrames = minSharpFrames
        self.sharpFrameCount = sharpFrameCount
        self.startedAtMediumDistance = startedAtMediumDistance
        self.movedCloser = movedCloser
    }
}

public struct CaptureManifest: Codable, Sendable, Equatable {
    public var schema: String
    public var version: Int
    public var captureId: String
    public var mode: CaptureMode
    public var parentSceneId: String?
    public var sceneKind: SceneKind
    public var platform: CapturePlatform
    public var device: DeviceInfo
    public var tracking: TrackingKind
    public var createdAt: String
    public var rgb: RGBInfo
    public var poses: PosesRef
    public var depth: DepthRef?
    public var confidence: ConfidenceRef?
    public var imu: IMURef?
    public var conventions: Conventions
    public var coverage: CoverageSnapshot
    public var sharpen: SharpenMetadata?

    public init(
        captureId: String,
        mode: CaptureMode,
        parentSceneId: String?,
        sceneKind: SceneKind,
        platform: CapturePlatform,
        device: DeviceInfo,
        tracking: TrackingKind,
        createdAt: String,
        rgb: RGBInfo,
        poses: PosesRef,
        depth: DepthRef?,
        confidence: ConfidenceRef?,
        imu: IMURef? = nil,
        conventions: Conventions = .v1,
        coverage: CoverageSnapshot,
        sharpen: SharpenMetadata? = nil
    ) {
        self.schema = "3dai-capture"
        self.version = 1
        self.captureId = captureId
        self.mode = mode
        self.parentSceneId = parentSceneId
        self.sceneKind = sceneKind
        self.platform = platform
        self.device = device
        self.tracking = tracking
        self.createdAt = createdAt
        self.rgb = rgb
        self.poses = poses
        self.depth = depth
        self.confidence = confidence
        self.imu = imu
        self.conventions = conventions
        self.coverage = coverage
        self.sharpen = sharpen
    }
}

public struct FramePose: Codable, Sendable, Equatable {
    public var frameIndex: Int
    public var timestamp: Double
    public var videoTime: Double
    public var filePath: String?
    public var transformMatrix: [[Double]]
    public var flX: Double
    public var flY: Double
    public var cx: Double
    public var cy: Double
    public var w: Int
    public var h: Int
    public var k1: Double?
    public var k2: Double?
    public var trackingState: TrackingState
    public var depthPath: String?
    public var confidencePath: String?
    public var depthW: Int?
    public var depthH: Int?
    public var depthScale: Double
    public var exposureDurationS: Double
    public var iso: Double
    public var blurScore: Double
    public var elevationDeg: Double
    public var azimuthDeg: Double
    public var distanceM: Double

    enum CodingKeys: String, CodingKey {
        case frameIndex, timestamp, videoTime
        case filePath = "file_path"
        case transformMatrix = "transform_matrix"
        case flX = "fl_x"
        case flY = "fl_y"
        case cx, cy, w, h, k1, k2
        case trackingState
        case depthPath = "depth_path"
        case confidencePath = "confidence_path"
        case depthW = "depth_w"
        case depthH = "depth_h"
        case depthScale
        case exposureDurationS, iso, blurScore, elevationDeg, azimuthDeg, distanceM
    }

    public init(
        frameIndex: Int,
        timestamp: Double,
        videoTime: Double,
        filePath: String? = nil,
        transformMatrix: [[Double]],
        flX: Double,
        flY: Double,
        cx: Double,
        cy: Double,
        w: Int,
        h: Int,
        k1: Double? = nil,
        k2: Double? = nil,
        trackingState: TrackingState,
        depthPath: String? = nil,
        confidencePath: String? = nil,
        depthW: Int? = nil,
        depthH: Int? = nil,
        depthScale: Double = 0.001,
        exposureDurationS: Double,
        iso: Double,
        blurScore: Double,
        elevationDeg: Double,
        azimuthDeg: Double,
        distanceM: Double
    ) {
        self.frameIndex = frameIndex
        self.timestamp = timestamp
        self.videoTime = videoTime
        self.filePath = filePath
        self.transformMatrix = transformMatrix
        self.flX = flX
        self.flY = flY
        self.cx = cx
        self.cy = cy
        self.w = w
        self.h = h
        self.k1 = k1
        self.k2 = k2
        self.trackingState = trackingState
        self.depthPath = depthPath
        self.confidencePath = confidencePath
        self.depthW = depthW
        self.depthH = depthH
        self.depthScale = depthScale
        self.exposureDurationS = exposureDurationS
        self.iso = iso
        self.blurScore = blurScore
        self.elevationDeg = elevationDeg
        self.azimuthDeg = azimuthDeg
        self.distanceM = distanceM
    }
}

public struct TransformsFile: Codable, Sendable, Equatable {
    public var cameraModel: CameraModel
    public var w: Int
    public var h: Int
    public var depthW: Int?
    public var depthH: Int?
    public var flX: Double
    public var flY: Double
    public var cx: Double
    public var cy: Double
    public var k1: Double?
    public var k2: Double?
    public var depthScale: Double
    public var frames: [FramePose]

    enum CodingKeys: String, CodingKey {
        case cameraModel = "camera_model"
        case w, h
        case depthW = "depth_w"
        case depthH = "depth_h"
        case flX = "fl_x"
        case flY = "fl_y"
        case cx, cy, k1, k2
        case depthScale
        case frames
    }

    public init(
        cameraModel: CameraModel = .pinhole,
        w: Int,
        h: Int,
        depthW: Int? = nil,
        depthH: Int? = nil,
        flX: Double,
        flY: Double,
        cx: Double,
        cy: Double,
        k1: Double? = nil,
        k2: Double? = nil,
        depthScale: Double = 0.001,
        frames: [FramePose]
    ) {
        self.cameraModel = cameraModel
        self.w = w
        self.h = h
        self.depthW = depthW
        self.depthH = depthH
        self.flX = flX
        self.flY = flY
        self.cx = cx
        self.cy = cy
        self.k1 = k1
        self.k2 = k2
        self.depthScale = depthScale
        self.frames = frames
    }
}

public struct Intrinsics: Sendable, Equatable {
    public var fx: Double
    public var fy: Double
    public var cx: Double
    public var cy: Double
    public var width: Int
    public var height: Int

    public init(fx: Double, fy: Double, cx: Double, cy: Double, width: Int, height: Int) {
        self.fx = fx
        self.fy = fy
        self.cx = cx
        self.cy = cy
        self.width = width
        self.height = height
    }
}

public struct Vec3: Sendable, Equatable {
    public var x: Double
    public var y: Double
    public var z: Double

    public init(_ x: Double, _ y: Double, _ z: Double) {
        self.x = x
        self.y = y
        self.z = z
    }

    public var length: Double { (x * x + y * y + z * z).squareRoot() }
}

public enum JSONCoding {
    public static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return encoder
    }()

    public static let decoder = JSONDecoder()
}
