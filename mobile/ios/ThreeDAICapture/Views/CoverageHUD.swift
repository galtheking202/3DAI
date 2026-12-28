import SwiftUI
import ThreeDAICore

struct CoverageHUD: View {
    var coverage: CoverageSnapshot

    var body: some View {
        ZStack {
            ring(band: "high", radius: 78, color: .purple)
            ring(band: "mid", radius: 58, color: .green)
            ring(band: "low", radius: 38, color: .orange)
            VStack(spacing: 2) {
                Text(coverage.ready ? "Ready" : "Orbit")
                    .font(.caption.weight(.semibold))
                Text(percentLine)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
        .frame(width: 180, height: 180)
        .padding(8)
        .background(.ultraThinMaterial, in: Circle())
    }

    private var percentLine: String {
        let mid = Int((coverage.bands["mid"]?.fraction ?? 0) * 100)
        let low = Int((coverage.bands["low"]?.fraction ?? 0) * 100)
        let high = Int((coverage.bands["high"]?.fraction ?? 0) * 100)
        return "M\(mid) L\(low) H\(high)"
    }

    private func ring(band: String, radius: CGFloat, color: Color) -> some View {
        let filled = coverage.bands[band]?.filled ?? Array(repeating: false, count: 36)
        return Canvas { context, size in
            let centre = CGPoint(x: size.width / 2, y: size.height / 2)
            for i in 0..<36 {
                let start = Angle.degrees(Double(i) * 10 - 90)
                let end = Angle.degrees(Double(i + 1) * 10 - 90 - 1.2)
                var path = Path()
                path.addArc(center: centre, radius: radius, startAngle: start, endAngle: end, clockwise: false)
                context.stroke(
                    path,
                    with: .color(filled[i] ? color : color.opacity(0.18)),
                    style: StrokeStyle(lineWidth: 8, lineCap: .butt)
                )
            }
        }
    }
}

struct WarningPills: View {
    var warnings: [GuidanceWarning]

    var body: some View {
        HStack(spacing: 6) {
            ForEach(warnings, id: \.self) { warning in
                Text(warning.pillText)
                    .font(.caption.weight(.semibold))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(Color.red.opacity(0.85), in: Capsule())
                    .foregroundStyle(.white)
            }
        }
    }
}

struct FramingOverlay: View {
    var box: CGRect?

    var body: some View {
        GeometryReader { geo in
            if let box {
                let rect = CGRect(
                    x: box.minX * geo.size.width,
                    y: box.minY * geo.size.height,
                    width: box.width * geo.size.width,
                    height: box.height * geo.size.height
                )
                RoundedRectangle(cornerRadius: 8)
                    .stroke(Color.yellow, lineWidth: 2)
                    .frame(width: rect.width, height: rect.height)
                    .position(x: rect.midX, y: rect.midY)
            }
        }
        .allowsHitTesting(false)
    }
}
