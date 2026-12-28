import Foundation

public struct ElevationBandConfig: Codable, Sendable, Equatable {
    public var minDeg: Double
    public var maxDeg: Double
    public var label: String
}

public struct FinishReadinessConfig: Codable, Sendable, Equatable {
    public var mid: Double
    public var low: Double
    public var high: Double
}

public struct BlurConfig: Codable, Sendable, Equatable {
    public var laplacianVarianceMin: Double
    public var downsampleWidth: Int
    public var downsampleHeight: Int
}

public struct FramingConfig: Codable, Sendable, Equatable {
    public var minFill: Double
    public var maxFill: Double
    public var edgeTouchMargin: Double
}

public struct TrackingConfig: Codable, Sendable, Equatable {
    public var allowLimited: Bool
}

public struct SharpenConfig: Codable, Sendable, Equatable {
    public var minSharpFrames: Int
    public var mediumDistanceTolerance: Double
    public var closerRatio: Double
    public var lightingMatchHint: Bool
}

public struct GuidanceConfig: Codable, Sendable, Equatable {
    public var schema: String
    public var version: Int
    public var elevationBands: [String: ElevationBandConfig]
    public var azimuthBins: Int
    public var azimuthBinDeg: Double
    public var finishReadiness: FinishReadinessConfig
    public var angularVelocityDegPerSec: Double
    public var blur: BlurConfig
    public var framing: FramingConfig
    public var tracking: TrackingConfig
    public var depthSampleHz: Double
    public var sharpen: SharpenConfig

    public static let `default` = GuidanceConfig(
        schema: "3dai-guidance",
        version: 1,
        elevationBands: [
            "low": ElevationBandConfig(minDeg: -20, maxDeg: 10, label: "low"),
            "mid": ElevationBandConfig(minDeg: 10, maxDeg: 35, label: "mid"),
            "high": ElevationBandConfig(minDeg: 35, maxDeg: 70, label: "high"),
        ],
        azimuthBins: 36,
        azimuthBinDeg: 10,
        finishReadiness: FinishReadinessConfig(mid: 0.9, low: 0.75, high: 0.6),
        angularVelocityDegPerSec: 30,
        blur: BlurConfig(laplacianVarianceMin: 80, downsampleWidth: 320, downsampleHeight: 240),
        framing: FramingConfig(minFill: 0.25, maxFill: 0.9, edgeTouchMargin: 0.02),
        tracking: TrackingConfig(allowLimited: false),
        depthSampleHz: 8,
        sharpen: SharpenConfig(
            minSharpFrames: 10,
            mediumDistanceTolerance: 0.25,
            closerRatio: 0.7,
            lightingMatchHint: true
        )
    )

    public static func load(from data: Data) throws -> GuidanceConfig {
        try JSONCoding.decoder.decode(GuidanceConfig.self, from: data)
    }

    public func band(forElevation elevationDeg: Double) -> String? {
        let order = ["low", "mid", "high"]
        for name in order {
            guard let band = elevationBands[name] else { continue }
            if elevationDeg >= band.minDeg && elevationDeg < band.maxDeg {
                return name
            }
            if name == "high" && elevationDeg >= band.minDeg && elevationDeg <= band.maxDeg {
                return name
            }
        }
        return nil
    }
}
