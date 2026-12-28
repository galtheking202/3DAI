import Accelerate
import ARKit
import CoreVideo
import Foundation
import ThreeDAICore
import Vision

struct FramingEstimate {
    var fill: Double
    var touchesEdge: Bool
    var box: CGRect?
    var distanceM: Double?
}

/// Real-time Laplacian blur on downscaled luma, plus Vision foreground
/// segmentation combined with LiDAR depth when available.
final class BlurAndFramingAnalyzer {
    private let config: GuidanceConfig
    private let request = VNGenerateForegroundInstanceMaskRequest()

    init(config: GuidanceConfig = .default) {
        self.config = config
    }

    func blurScore(pixelBuffer: CVPixelBuffer) -> Double {
        CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }

        let srcW = CVPixelBufferGetWidth(pixelBuffer)
        let srcH = CVPixelBufferGetHeight(pixelBuffer)
        let dstW = config.blur.downsampleWidth
        let dstH = config.blur.downsampleHeight

        var gray = [UInt8](repeating: 0, count: dstW * dstH)
        if CVPixelBufferGetPlaneCount(pixelBuffer) > 0,
           let base = CVPixelBufferGetBaseAddressOfPlane(pixelBuffer, 0) {
            let stride = CVPixelBufferGetBytesPerRowOfPlane(pixelBuffer, 0)
            downsampleLuma(
                src: base.assumingMemoryBound(to: UInt8.self),
                srcW: CVPixelBufferGetWidthOfPlane(pixelBuffer, 0),
                srcH: CVPixelBufferGetHeightOfPlane(pixelBuffer, 0),
                srcStride: stride,
                dst: &gray,
                dstW: dstW,
                dstH: dstH
            )
        } else if let base = CVPixelBufferGetBaseAddress(pixelBuffer) {
            let stride = CVPixelBufferGetBytesPerRow(pixelBuffer)
            downsampleBGRA(
                src: base.assumingMemoryBound(to: UInt8.self),
                srcW: srcW,
                srcH: srcH,
                srcStride: stride,
                dst: &gray,
                dstW: dstW,
                dstH: dstH
            )
        } else {
            return 0
        }
        return laplacianVariance(gray, width: dstW, height: dstH)
    }

    func framing(frame: ARFrame, viewport: CGSize) async -> FramingEstimate {
        let handler = VNImageRequestHandler(cvPixelBuffer: frame.capturedImage, orientation: .right, options: [:])
        var box: CGRect?
        do {
            try handler.perform([request])
            if let observation = request.results?.first {
                box = boundingBox(from: observation, handler: handler)
            }
        } catch {
            box = nil
        }

        if box == nil {
            box = depthForegroundBox(frame: frame)
        }

        guard let box else {
            return FramingEstimate(fill: 0.5, touchesEdge: false, box: nil, distanceM: medianDepth(frame))
        }

        let fill = Double(box.width * box.height)
        let margin = config.framing.edgeTouchMargin
        let touches = box.minX <= margin || box.minY <= margin || box.maxX >= 1 - margin || box.maxY >= 1 - margin
        return FramingEstimate(fill: fill, touchesEdge: touches, box: box, distanceM: medianDepth(frame, in: box))
    }

    private func boundingBox(from observation: VNInstanceMaskObservation, handler: VNImageRequestHandler) -> CGRect? {
        do {
            let mask = try observation.generateScaledMaskForImage(forInstances: observation.allInstances, from: handler)
            return maskBoundingBox(mask)
        } catch {
            return nil
        }
    }

    private func maskBoundingBox(_ buffer: CVPixelBuffer) -> CGRect? {
        CVPixelBufferLockBaseAddress(buffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        let w = CVPixelBufferGetWidth(buffer)
        let h = CVPixelBufferGetHeight(buffer)
        guard let base = CVPixelBufferGetBaseAddress(buffer) else { return nil }
        let stride = CVPixelBufferGetBytesPerRow(buffer)
        let ptr = base.assumingMemoryBound(to: UInt8.self)
        var minX = w, minY = h, maxX = 0, maxY = 0
        var found = false
        for y in 0..<h {
            for x in 0..<w {
                if ptr[y * stride + x] > 127 {
                    found = true
                    minX = min(minX, x)
                    minY = min(minY, y)
                    maxX = max(maxX, x)
                    maxY = max(maxY, y)
                }
            }
        }
        guard found, w > 0, h > 0 else { return nil }
        return CGRect(
            x: CGFloat(minX) / CGFloat(w),
            y: CGFloat(minY) / CGFloat(h),
            width: CGFloat(maxX - minX + 1) / CGFloat(w),
            height: CGFloat(maxY - minY + 1) / CGFloat(h)
        )
    }

    private func depthForegroundBox(frame: ARFrame) -> CGRect? {
        guard let depth = frame.smoothedSceneDepth?.depthMap ?? frame.sceneDepth?.depthMap else { return nil }
        CVPixelBufferLockBaseAddress(depth, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(depth, .readOnly) }
        let w = CVPixelBufferGetWidth(depth)
        let h = CVPixelBufferGetHeight(depth)
        guard let base = CVPixelBufferGetBaseAddress(depth) else { return nil }
        let ptr = base.assumingMemoryBound(to: Float32.self)
        let stride = CVPixelBufferGetBytesPerRow(depth) / MemoryLayout<Float32>.size
        var samples: [Float] = []
        samples.reserveCapacity(w * h / 4)
        for y in strideStep(h) {
            for x in strideStep(w) {
                let z = ptr[y * stride + x]
                if z.isFinite, z > 0.15, z < 8 { samples.append(z) }
            }
        }
        guard samples.count > 20 else { return nil }
        samples.sort()
        let median = samples[samples.count / 2]
        var minX = w, minY = h, maxX = 0, maxY = 0
        var found = false
        for y in 0..<h {
            for x in 0..<w {
                let z = ptr[y * stride + x]
                if z.isFinite, abs(z - median) < 0.35 {
                    found = true
                    minX = min(minX, x)
                    minY = min(minY, y)
                    maxX = max(maxX, x)
                    maxY = max(maxY, y)
                }
            }
        }
        guard found else { return nil }
        return CGRect(
            x: CGFloat(minX) / CGFloat(w),
            y: CGFloat(minY) / CGFloat(h),
            width: CGFloat(max(1, maxX - minX)) / CGFloat(w),
            height: CGFloat(max(1, maxY - minY)) / CGFloat(h)
        )
    }

    private func medianDepth(_ frame: ARFrame, in box: CGRect? = nil) -> Double? {
        guard let depth = frame.smoothedSceneDepth?.depthMap ?? frame.sceneDepth?.depthMap else { return nil }
        CVPixelBufferLockBaseAddress(depth, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(depth, .readOnly) }
        let w = CVPixelBufferGetWidth(depth)
        let h = CVPixelBufferGetHeight(depth)
        guard let base = CVPixelBufferGetBaseAddress(depth) else { return nil }
        let ptr = base.assumingMemoryBound(to: Float32.self)
        let stride = CVPixelBufferGetBytesPerRow(depth) / MemoryLayout<Float32>.size
        let x0 = Int((box?.minX ?? 0.35) * CGFloat(w))
        let x1 = Int((box?.maxX ?? 0.65) * CGFloat(w))
        let y0 = Int((box?.minY ?? 0.35) * CGFloat(h))
        let y1 = Int((box?.maxY ?? 0.65) * CGFloat(h))
        var samples: [Float] = []
        for y in max(0, y0)..<min(h, y1) {
            for x in max(0, x0)..<min(w, x1) {
                let z = ptr[y * stride + x]
                if z.isFinite, z > 0 { samples.append(z) }
            }
        }
        guard !samples.isEmpty else { return nil }
        samples.sort()
        return Double(samples[samples.count / 2])
    }

    private func strideStep(_ n: Int) -> StrideTo<Int> {
        stride(from: 0, to: n, by: 2)
    }

    private func downsampleLuma(
        src: UnsafePointer<UInt8>,
        srcW: Int,
        srcH: Int,
        srcStride: Int,
        dst: inout [UInt8],
        dstW: Int,
        dstH: Int
    ) {
        for y in 0..<dstH {
            let sy = y * srcH / dstH
            for x in 0..<dstW {
                let sx = x * srcW / dstW
                dst[y * dstW + x] = src[sy * srcStride + sx]
            }
        }
    }

    private func downsampleBGRA(
        src: UnsafePointer<UInt8>,
        srcW: Int,
        srcH: Int,
        srcStride: Int,
        dst: inout [UInt8],
        dstW: Int,
        dstH: Int
    ) {
        for y in 0..<dstH {
            let sy = y * srcH / dstH
            for x in 0..<dstW {
                let sx = x * srcW / dstW
                let i = sy * srcStride + sx * 4
                let b = Double(src[i])
                let g = Double(src[i + 1])
                let r = Double(src[i + 2])
                dst[y * dstW + x] = UInt8(0.299 * r + 0.587 * g + 0.114 * b)
            }
        }
    }

    private func laplacianVariance(_ gray: [UInt8], width: Int, height: Int) -> Double {
        var sum = 0.0
        var sumSq = 0.0
        var count = 0.0
        for y in 1..<(height - 1) {
            for x in 1..<(width - 1) {
                let c = Double(gray[y * width + x])
                let lap = -4 * c
                    + Double(gray[(y - 1) * width + x])
                    + Double(gray[(y + 1) * width + x])
                    + Double(gray[y * width + x - 1])
                    + Double(gray[y * width + x + 1])
                sum += lap
                sumSq += lap * lap
                count += 1
            }
        }
        guard count > 0 else { return 0 }
        let mean = sum / count
        return max(0, sumSq / count - mean * mean)
    }
}
