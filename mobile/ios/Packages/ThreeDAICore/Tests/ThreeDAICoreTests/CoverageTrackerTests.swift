import XCTest
@testable import ThreeDAICore

final class CoverageTrackerTests: XCTestCase {
    func testAzimuthBinsAreTenDegrees() {
        let tracker = CoverageTracker()
        XCTAssertEqual(tracker.azimuthBin(0), 0)
        XCTAssertEqual(tracker.azimuthBin(9.9), 0)
        XCTAssertEqual(tracker.azimuthBin(10), 1)
        XCTAssertEqual(tracker.azimuthBin(359), 35)
        XCTAssertEqual(tracker.azimuthBin(-1), 35)
    }

    func testElevationBands() {
        let config = GuidanceConfig.default
        XCTAssertEqual(config.band(forElevation: -20), "low")
        XCTAssertEqual(config.band(forElevation: 9.9), "low")
        XCTAssertEqual(config.band(forElevation: 10), "mid")
        XCTAssertEqual(config.band(forElevation: 34.9), "mid")
        XCTAssertEqual(config.band(forElevation: 35), "high")
        XCTAssertEqual(config.band(forElevation: 70), "high")
        XCTAssertNil(config.band(forElevation: -21))
        XCTAssertNil(config.band(forElevation: 71))
    }

    func testFinishReadinessThresholds() {
        let tracker = CoverageTracker()
        // Fill 90% mid (33/36), 75% low (27/36), 60% high (22/36).
        fill(tracker, bandElevation: 20, bins: 33)
        fill(tracker, bandElevation: 0, bins: 27)
        fill(tracker, bandElevation: 45, bins: 22)
        XCTAssertEqual(tracker.fraction(for: "mid"), 33.0 / 36.0, accuracy: 1e-9)
        XCTAssertEqual(tracker.fraction(for: "low"), 27.0 / 36.0, accuracy: 1e-9)
        XCTAssertEqual(tracker.fraction(for: "high"), 22.0 / 36.0, accuracy: 1e-9)
        XCTAssertTrue(tracker.isReady())

        let short = CoverageTracker()
        fill(short, bandElevation: 20, bins: 32)
        fill(short, bandElevation: 0, bins: 36)
        fill(short, bandElevation: 45, bins: 36)
        XCTAssertFalse(short.isReady())
    }

    func testMissingArcDetection() {
        let tracker = CoverageTracker()
        for bin in 0..<36 where bin < 10 || bin > 14 {
            tracker.observe(elevationDeg: 20, azimuthDeg: Double(bin) * 10 + 1)
        }
        let arcs = tracker.missingArcs().filter { $0.band == "mid" }
        XCTAssertEqual(arcs.count, 1)
        XCTAssertEqual(arcs[0].startDeg, 100)
        XCTAssertEqual(arcs[0].endDeg, 150)
        XCTAssertTrue(arcs[0].prompt.contains("mid"))
        XCTAssertFalse(tracker.missingArcPrompts().isEmpty)
    }

    func testWrapAroundMissingArc() {
        let tracker = CoverageTracker()
        for bin in 2..<34 {
            tracker.observe(elevationDeg: 0, azimuthDeg: Double(bin) * 10 + 1)
        }
        let arcs = tracker.missingArcs().filter { $0.band == "low" }
        XCTAssertEqual(arcs.count, 1)
        XCTAssertEqual(arcs[0].startDeg, 340)
        XCTAssertEqual(arcs[0].endDeg, 20)
    }

    private func fill(_ tracker: CoverageTracker, bandElevation: Double, bins: Int) {
        for bin in 0..<bins {
            tracker.observe(elevationDeg: bandElevation, azimuthDeg: Double(bin) * 10 + 1)
        }
    }
}
