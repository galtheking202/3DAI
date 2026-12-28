import Foundation

public enum UprightRotation: Int, Sendable {
    case none = 0
    case clockwise90 = 90
    case rotate180 = 180
    case counterClockwise90 = 270
}

public enum Coordinates {
    /// Convert an OpenCV / ARCore camera-to-world matrix to OpenGL axes.
    /// `T_gl = T_cv * diag(1, -1, -1, 1)`.
    public static func openCVCameraToOpenGL(_ matrix: [[Double]]) -> [[Double]] {
        precondition(matrix.count == 4 && matrix.allSatisfy { $0.count == 4 })
        var out = matrix
        for row in 0..<4 {
            out[row][1] = -matrix[row][1]
            out[row][2] = -matrix[row][2]
        }
        return out
    }

    /// ARKit `camera.transform` is already OpenGL camera-to-world.
    public static func arkitCameraToWorld(_ matrix: [[Double]]) -> [[Double]] {
        matrix
    }

    public static func identityMatrix() -> [[Double]] {
        [
            [1, 0, 0, 0],
            [0, 1, 0, 0],
            [0, 0, 1, 0],
            [0, 0, 0, 1],
        ]
    }

    public static func cameraPosition(fromCameraToWorld matrix: [[Double]]) -> Vec3 {
        Vec3(matrix[0][3], matrix[1][3], matrix[2][3])
    }

    /// Rewrite pinhole intrinsics after baking sensor pixels upright.
    public static func uprightIntrinsics(_ sensor: Intrinsics, rotation: UprightRotation) -> Intrinsics {
        switch rotation {
        case .none:
            return sensor
        case .clockwise90:
            return Intrinsics(
                fx: sensor.fy,
                fy: sensor.fx,
                cx: Double(sensor.height) - sensor.cy,
                cy: sensor.cx,
                width: sensor.height,
                height: sensor.width
            )
        case .counterClockwise90:
            return Intrinsics(
                fx: sensor.fy,
                fy: sensor.fx,
                cx: sensor.cy,
                cy: Double(sensor.width) - sensor.cx,
                width: sensor.height,
                height: sensor.width
            )
        case .rotate180:
            return Intrinsics(
                fx: sensor.fx,
                fy: sensor.fy,
                cx: Double(sensor.width) - sensor.cx,
                cy: Double(sensor.height) - sensor.cy,
                width: sensor.width,
                height: sensor.height
            )
        }
    }

    public static func orbitAngles(camera: Vec3, centre: Vec3) -> (elevationDeg: Double, azimuthDeg: Double, distanceM: Double) {
        let vx = camera.x - centre.x
        let vy = camera.y - centre.y
        let vz = camera.z - centre.z
        let distance = (vx * vx + vy * vy + vz * vz).squareRoot()
        let elevation = atan2(vy, hypot(vx, vz)) * 180 / .pi
        var azimuth = atan2(vx, vz) * 180 / .pi
        if azimuth < 0 { azimuth += 360 }
        return (elevation, azimuth, distance)
    }

    public static func wrapAzimuth(_ degrees: Double) -> Double {
        var value = degrees.truncatingRemainder(dividingBy: 360)
        if value < 0 { value += 360 }
        return value
    }

    public static func angularDeltaDeg(_ a: Double, _ b: Double) -> Double {
        let d = abs(wrapAzimuth(a) - wrapAzimuth(b))
        return min(d, 360 - d)
    }
}
