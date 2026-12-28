import Foundation

public struct DepthFrame: Sendable {
    public var index: Int
    public var width: Int
    public var height: Int
    public var millimetres: [UInt16]
    public var confidence: [UInt8]?

    public init(index: Int, width: Int, height: Int, millimetres: [UInt16], confidence: [UInt8]? = nil) {
        self.index = index
        self.width = width
        self.height = height
        self.millimetres = millimetres
        self.confidence = confidence
    }
}

public struct IMUSample: Codable, Sendable, Equatable {
    public var t: Double
    public var gx: Double
    public var gy: Double
    public var gz: Double
    public var ax: Double
    public var ay: Double
    public var az: Double

    public init(t: Double, gx: Double, gy: Double, gz: Double, ax: Double, ay: Double, az: Double) {
        self.t = t
        self.gx = gx
        self.gy = gy
        self.gz = gz
        self.ax = ax
        self.ay = ay
        self.az = az
    }
}

public struct CaptureBundleWriter: Sendable {
    public init() {}

    public static func archiveName(captureId: String) -> String {
        "capture-\(captureId).3dai.zip"
    }

    public func write(
        manifest: CaptureManifest,
        transforms: TransformsFile,
        depthFrames: [DepthFrame],
        imu: [IMUSample],
        to directory: URL
    ) throws {
        let fm = FileManager.default
        try fm.createDirectory(at: directory, withIntermediateDirectories: true)
        try fm.createDirectory(at: directory.appendingPathComponent("poses"), withIntermediateDirectories: true)

        let manifestData = try JSONCoding.encoder.encode(manifest)
        try manifestData.write(to: directory.appendingPathComponent("manifest.json"))

        let transformsData = try JSONCoding.encoder.encode(transforms)
        try transformsData.write(to: directory.appendingPathComponent("poses/transforms.json"))

        if !depthFrames.isEmpty {
            let depthDir = directory.appendingPathComponent("depth")
            try fm.createDirectory(at: depthDir, withIntermediateDirectories: true)
            let hasConfidence = depthFrames.contains { $0.confidence != nil }
            var confidenceDir: URL?
            if hasConfidence {
                let dir = directory.appendingPathComponent("confidence")
                try fm.createDirectory(at: dir, withIntermediateDirectories: true)
                confidenceDir = dir
            }
            for frame in depthFrames {
                let name = String(format: "%d.png", frame.index)
                let png = PNGEncoder.encodeGray16(width: frame.width, height: frame.height, pixels: frame.millimetres)
                try png.write(to: depthDir.appendingPathComponent(name))
                if let confidence = frame.confidence, let confidenceDir {
                    let cpng = PNGEncoder.encodeGray8(width: frame.width, height: frame.height, pixels: confidence)
                    try cpng.write(to: confidenceDir.appendingPathComponent(name))
                }
            }
        }

        if !imu.isEmpty {
            let imuDir = directory.appendingPathComponent("imu")
            try fm.createDirectory(at: imuDir, withIntermediateDirectories: true)
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys]
            var lines = ""
            for sample in imu {
                let data = try encoder.encode(sample)
                lines += String(decoding: data, as: UTF8.self) + "\n"
            }
            try lines.write(to: imuDir.appendingPathComponent("imu.jsonl"), atomically: true, encoding: .utf8)
        }
    }

    public func packageZip(bundleDirectory: URL, captureId: String, destinationDirectory: URL) throws -> URL {
        try FileManager.default.createDirectory(at: destinationDirectory, withIntermediateDirectories: true)
        let zipURL = destinationDirectory.appendingPathComponent(Self.archiveName(captureId: captureId))
        try ZipWriter.zipDirectory(bundleDirectory, to: zipURL)
        return zipURL
    }
}
