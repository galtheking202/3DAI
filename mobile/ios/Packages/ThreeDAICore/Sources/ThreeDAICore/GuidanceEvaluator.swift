import Foundation

public enum GuidanceWarning: String, Sendable, Equatable, CaseIterable {
    case tooFast
    case blurry
    case clipped
    case tooFar
    case tooClose
    case trackingLimited
    case sharpenNeedMedium
    case sharpenNeedCloser
    case sharpenNeedSharpFrames
}

public struct FramingObservation: Sendable, Equatable {
    public var fill: Double
    public var touchesEdge: Bool

    public init(fill: Double, touchesEdge: Bool) {
        self.fill = fill
        self.touchesEdge = touchesEdge
    }
}

public struct GuidanceSample: Sendable, Equatable {
    public var angularVelocityDegPerSec: Double
    public var blurScore: Double
    public var trackingState: TrackingState
    public var framing: FramingObservation
    public var distanceM: Double

    public init(
        angularVelocityDegPerSec: Double,
        blurScore: Double,
        trackingState: TrackingState,
        framing: FramingObservation,
        distanceM: Double
    ) {
        self.angularVelocityDegPerSec = angularVelocityDegPerSec
        self.blurScore = blurScore
        self.trackingState = trackingState
        self.framing = framing
        self.distanceM = distanceM
    }
}

public enum SharpenPhase: String, Sendable, Equatable {
    case matchMedium
    case moveCloser
    case collectCloseups
    case ready
}

public struct SharpenState: Sendable, Equatable {
    public var phase: SharpenPhase
    public var originalDistanceM: Double
    public var sharpFrameCount: Int
    public var startedAtMediumDistance: Bool
    public var movedCloser: Bool

    public init(
        phase: SharpenPhase = .matchMedium,
        originalDistanceM: Double,
        sharpFrameCount: Int = 0,
        startedAtMediumDistance: Bool = false,
        movedCloser: Bool = false
    ) {
        self.phase = phase
        self.originalDistanceM = originalDistanceM
        self.sharpFrameCount = sharpFrameCount
        self.startedAtMediumDistance = startedAtMediumDistance
        self.movedCloser = movedCloser
    }
}

public struct GuidanceEvaluator: Sendable {
    public var config: GuidanceConfig

    public init(config: GuidanceConfig = .default) {
        self.config = config
    }

    public func warnings(for sample: GuidanceSample, mode: CaptureMode, sharpen: SharpenState?) -> [GuidanceWarning] {
        var out: [GuidanceWarning] = []
        if sample.angularVelocityDegPerSec > config.angularVelocityDegPerSec {
            out.append(.tooFast)
        }
        if sample.blurScore < config.blur.laplacianVarianceMin {
            out.append(.blurry)
        }
        if sample.trackingState == .limited && !config.tracking.allowLimited {
            out.append(.trackingLimited)
        }
        if sample.framing.touchesEdge {
            out.append(.clipped)
        }
        if sample.framing.fill < config.framing.minFill {
            out.append(.tooFar)
        }
        if sample.framing.fill > config.framing.maxFill {
            out.append(.tooClose)
        }
        if mode == .sharpen, let sharpen {
            out.append(contentsOf: sharpenWarnings(sample: sample, state: sharpen))
        }
        return out
    }

    public func isSharp(_ blurScore: Double) -> Bool {
        blurScore >= config.blur.laplacianVarianceMin
    }

    public func isMediumDistance(_ distanceM: Double, original: Double) -> Bool {
        guard original > 0 else { return false }
        let delta = abs(distanceM - original) / original
        return delta <= config.sharpen.mediumDistanceTolerance
    }

    public func isCloser(_ distanceM: Double, original: Double) -> Bool {
        distanceM <= original * config.sharpen.closerRatio
    }

    public func advanceSharpen(_ state: SharpenState, sample: GuidanceSample) -> SharpenState {
        var next = state
        let sharp = isSharp(sample.blurScore) && sample.trackingState == .normal
        switch state.phase {
        case .matchMedium:
            if isMediumDistance(sample.distanceM, original: state.originalDistanceM) {
                next.startedAtMediumDistance = true
                next.phase = .moveCloser
            }
        case .moveCloser:
            if isCloser(sample.distanceM, original: state.originalDistanceM) {
                next.movedCloser = true
                next.phase = .collectCloseups
                if sharp { next.sharpFrameCount += 1 }
            }
        case .collectCloseups:
            if sharp { next.sharpFrameCount += 1 }
            if next.sharpFrameCount >= config.sharpen.minSharpFrames {
                next.phase = .ready
            }
        case .ready:
            if sharp { next.sharpFrameCount += 1 }
        }
        return next
    }

    public func sharpenCanFinish(_ state: SharpenState) -> Bool {
        state.startedAtMediumDistance
            && state.movedCloser
            && state.sharpFrameCount >= config.sharpen.minSharpFrames
    }

    private func sharpenWarnings(sample: GuidanceSample, state: SharpenState) -> [GuidanceWarning] {
        switch state.phase {
        case .matchMedium:
            return isMediumDistance(sample.distanceM, original: state.originalDistanceM) ? [] : [.sharpenNeedMedium]
        case .moveCloser:
            return isCloser(sample.distanceM, original: state.originalDistanceM) ? [] : [.sharpenNeedCloser]
        case .collectCloseups:
            return state.sharpFrameCount >= config.sharpen.minSharpFrames ? [] : [.sharpenNeedSharpFrames]
        case .ready:
            return []
        }
    }
}

extension GuidanceWarning {
    public var pillText: String {
        switch self {
        case .tooFast: return "Too fast"
        case .blurry: return "Blurry"
        case .clipped: return "Clipped"
        case .tooFar: return "Too far"
        case .tooClose: return "Too close"
        case .trackingLimited: return "Tracking limited"
        case .sharpenNeedMedium: return "Match original distance"
        case .sharpenNeedCloser: return "Move closer"
        case .sharpenNeedSharpFrames: return "Need more sharp frames"
        }
    }
}
