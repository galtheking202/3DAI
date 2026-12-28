import XCTest
@testable import ThreeDAICore

final class CoordinatesTests: XCTestCase {
    func testOpenCVToOpenGLFlipsYZColumns() {
        let cv: [[Double]] = [
            [1, 0, 0, 0.5],
            [0, 1, 0, 1.5],
            [0, 0, 1, 2.5],
            [0, 0, 0, 1],
        ]
        let gl = Coordinates.openCVCameraToOpenGL(cv)
        XCTAssertEqual(gl[0][0], 1)
        XCTAssertEqual(gl[1][1], -1)
        XCTAssertEqual(gl[2][2], -1)
        XCTAssertEqual(gl[0][3], 0.5)
        XCTAssertEqual(gl[1][3], 1.5)
        XCTAssertEqual(gl[2][3], 2.5)
    }

    func testARKitMatrixIsUnchanged() {
        let m = Coordinates.identityMatrix()
        XCTAssertEqual(Coordinates.arkitCameraToWorld(m), m)
    }

    func testUprightClockwise90() {
        let sensor = Intrinsics(fx: 1400, fy: 1410, cx: 960, cy: 540, width: 1920, height: 1080)
        let upright = Coordinates.uprightIntrinsics(sensor, rotation: .clockwise90)
        XCTAssertEqual(upright.width, 1080)
        XCTAssertEqual(upright.height, 1920)
        XCTAssertEqual(upright.fx, 1410)
        XCTAssertEqual(upright.fy, 1400)
        XCTAssertEqual(upright.cx, 1080 - 540)
        XCTAssertEqual(upright.cy, 960)
    }

    func testUprightCounterClockwise90() {
        let sensor = Intrinsics(fx: 1400, fy: 1410, cx: 960, cy: 540, width: 1920, height: 1080)
        let upright = Coordinates.uprightIntrinsics(sensor, rotation: .counterClockwise90)
        XCTAssertEqual(upright.cx, 540)
        XCTAssertEqual(upright.cy, 1920 - 960)
    }

    func testUpright180() {
        let sensor = Intrinsics(fx: 1400, fy: 1410, cx: 960, cy: 540, width: 1920, height: 1080)
        let upright = Coordinates.uprightIntrinsics(sensor, rotation: .rotate180)
        XCTAssertEqual(upright.cx, 1920 - 960)
        XCTAssertEqual(upright.cy, 1080 - 540)
        XCTAssertEqual(upright.width, 1920)
        XCTAssertEqual(upright.height, 1080)
    }

    func testOrbitAnglesAboveAndInFront() {
        let angles = Coordinates.orbitAngles(camera: Vec3(0, 1, 1), centre: Vec3(0, 0, 0))
        XCTAssertEqual(angles.distanceM, 2.0.squareRoot(), accuracy: 1e-9)
        XCTAssertEqual(angles.elevationDeg, 45, accuracy: 1e-6)
        XCTAssertEqual(angles.azimuthDeg, 0, accuracy: 1e-6)
    }

    func testAzimuthWrapsNegative() {
        XCTAssertEqual(Coordinates.wrapAzimuth(-10), 350, accuracy: 1e-9)
        XCTAssertEqual(Coordinates.angularDeltaDeg(10, 350), 20, accuracy: 1e-9)
    }
}
