import XCTest
@testable import ThreeDAICore

final class GuidanceEvaluatorTests: XCTestCase {
    let evaluator = GuidanceEvaluator()

    func testSpeedBlurTrackingAndFramingWarnings() {
        let sample = GuidanceSample(
            angularVelocityDegPerSec: 45,
            blurScore: 10,
            trackingState: .limited,
            framing: FramingObservation(fill: 0.1, touchesEdge: true),
            distanceM: 2
        )
        let warnings = evaluator.warnings(for: sample, mode: .orbit, sharpen: nil)
        XCTAssertTrue(warnings.contains(.tooFast))
        XCTAssertTrue(warnings.contains(.blurry))
        XCTAssertTrue(warnings.contains(.trackingLimited))
        XCTAssertTrue(warnings.contains(.clipped))
        XCTAssertTrue(warnings.contains(.tooFar))
    }

    func testTooCloseWhenFillExceedsNinetyPercent() {
        let sample = GuidanceSample(
            angularVelocityDegPerSec: 5,
            blurScore: 200,
            trackingState: .normal,
            framing: FramingObservation(fill: 0.95, touchesEdge: false),
            distanceM: 0.3
        )
        let warnings = evaluator.warnings(for: sample, mode: .orbit, sharpen: nil)
        XCTAssertEqual(warnings, [.tooClose])
    }

    func testCleanSampleHasNoWarnings() {
        let sample = GuidanceSample(
            angularVelocityDegPerSec: 12,
            blurScore: 140,
            trackingState: .normal,
            framing: FramingObservation(fill: 0.5, touchesEdge: false),
            distanceM: 1.2
        )
        XCTAssertTrue(evaluator.warnings(for: sample, mode: .orbit, sharpen: nil).isEmpty)
    }

    func testSharpenStateMachineRequiresMediumThenCloserThenTenSharpFrames() {
        var state = SharpenState(originalDistanceM: 1.5)
        let tooCloseToStart = GuidanceSample(
            angularVelocityDegPerSec: 8,
            blurScore: 150,
            trackingState: .normal,
            framing: FramingObservation(fill: 0.7, touchesEdge: false),
            distanceM: 0.6
        )
        XCTAssertEqual(evaluator.warnings(for: tooCloseToStart, mode: .sharpen, sharpen: state), [.sharpenNeedMedium])

        let medium = GuidanceSample(
            angularVelocityDegPerSec: 8,
            blurScore: 150,
            trackingState: .normal,
            framing: FramingObservation(fill: 0.45, touchesEdge: false),
            distanceM: 1.5
        )
        state = evaluator.advanceSharpen(state, sample: medium)
        XCTAssertEqual(state.phase, .moveCloser)
        XCTAssertTrue(state.startedAtMediumDistance)

        let stillFar = GuidanceSample(
            angularVelocityDegPerSec: 8,
            blurScore: 150,
            trackingState: .normal,
            framing: FramingObservation(fill: 0.45, touchesEdge: false),
            distanceM: 1.4
        )
        XCTAssertEqual(evaluator.warnings(for: stillFar, mode: .sharpen, sharpen: state), [.sharpenNeedCloser])

        let closer = GuidanceSample(
            angularVelocityDegPerSec: 8,
            blurScore: 150,
            trackingState: .normal,
            framing: FramingObservation(fill: 0.7, touchesEdge: false),
            distanceM: 0.9
        )
        state = evaluator.advanceSharpen(state, sample: closer)
        XCTAssertEqual(state.phase, .collectCloseups)
        XCTAssertTrue(state.movedCloser)
        XCTAssertEqual(state.sharpFrameCount, 1)

        for _ in 0..<8 {
            state = evaluator.advanceSharpen(state, sample: closer)
        }
        XCTAssertEqual(state.sharpFrameCount, 9)
        XCTAssertFalse(evaluator.sharpenCanFinish(state))
        XCTAssertEqual(evaluator.warnings(for: closer, mode: .sharpen, sharpen: state), [.sharpenNeedSharpFrames])

        state = evaluator.advanceSharpen(state, sample: closer)
        XCTAssertEqual(state.phase, .ready)
        XCTAssertTrue(evaluator.sharpenCanFinish(state))
        XCTAssertTrue(evaluator.warnings(for: closer, mode: .sharpen, sharpen: state).isEmpty)
    }

    func testBlurryCloseupDoesNotCount() {
        var state = SharpenState(
            phase: .collectCloseups,
            originalDistanceM: 1.5,
            sharpFrameCount: 3,
            startedAtMediumDistance: true,
            movedCloser: true
        )
        let blurry = GuidanceSample(
            angularVelocityDegPerSec: 4,
            blurScore: 10,
            trackingState: .normal,
            framing: FramingObservation(fill: 0.7, touchesEdge: false),
            distanceM: 0.8
        )
        state = evaluator.advanceSharpen(state, sample: blurry)
        XCTAssertEqual(state.sharpFrameCount, 3)
    }
}
