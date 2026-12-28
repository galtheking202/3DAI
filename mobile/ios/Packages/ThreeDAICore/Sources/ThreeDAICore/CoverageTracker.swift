import Foundation

public struct MissingArc: Sendable, Equatable {
    public var band: String
    public var startDeg: Double
    public var endDeg: Double

    public var prompt: String {
        let start = Int(startDeg.rounded())
        let end = Int(endDeg.rounded())
        return "Cover the \(band) ring from \(start)° to \(end)°"
    }
}

public final class CoverageTracker: @unchecked Sendable {
    public let config: GuidanceConfig
    private var filled: [String: [Bool]]

    public init(config: GuidanceConfig = .default) {
        self.config = config
        self.filled = [
            "low": Array(repeating: false, count: config.azimuthBins),
            "mid": Array(repeating: false, count: config.azimuthBins),
            "high": Array(repeating: false, count: config.azimuthBins),
        ]
    }

    public func reset() {
        for key in filled.keys {
            filled[key] = Array(repeating: false, count: config.azimuthBins)
        }
    }

    @discardableResult
    public func observe(elevationDeg: Double, azimuthDeg: Double) -> Bool {
        guard let band = config.band(forElevation: elevationDeg) else { return false }
        let bin = azimuthBin(azimuthDeg)
        filled[band]?[bin] = true
        return true
    }

    public func azimuthBin(_ azimuthDeg: Double) -> Int {
        let wrapped = Coordinates.wrapAzimuth(azimuthDeg)
        let bin = Int(wrapped / config.azimuthBinDeg)
        return min(config.azimuthBins - 1, max(0, bin))
    }

    public func fraction(for band: String) -> Double {
        guard let bins = filled[band], !bins.isEmpty else { return 0 }
        let count = bins.filter { $0 }.count
        return Double(count) / Double(bins.count)
    }

    public func isReady() -> Bool {
        fraction(for: "mid") + 1e-12 >= config.finishReadiness.mid
            && fraction(for: "low") + 1e-12 >= config.finishReadiness.low
            && fraction(for: "high") + 1e-12 >= config.finishReadiness.high
    }

    public func missingArcs() -> [MissingArc] {
        var arcs: [MissingArc] = []
        for band in ["mid", "low", "high"] {
            arcs.append(contentsOf: missingArcs(in: band))
        }
        return arcs
    }

    public func missingArcPrompts() -> [String] {
        missingArcs().map(\.prompt)
    }

    public func snapshot() -> CoverageSnapshot {
        var bands: [String: BandCoverage] = [:]
        for name in ["low", "mid", "high"] {
            let bins = filled[name] ?? Array(repeating: false, count: config.azimuthBins)
            let filledBins = bins.filter { $0 }.count
            bands[name] = BandCoverage(
                filledBins: filledBins,
                totalBins: config.azimuthBins,
                fraction: Double(filledBins) / Double(config.azimuthBins),
                filled: bins
            )
        }
        return CoverageSnapshot(
            azimuthBins: config.azimuthBins,
            ready: isReady(),
            bands: bands,
            missingArcs: missingArcPrompts()
        )
    }

    public func filledBins(for band: String) -> [Bool] {
        filled[band] ?? []
    }

    private func missingArcs(in band: String) -> [MissingArc] {
        guard let bins = filled[band], bins.contains(false) else { return [] }
        var arcs: [MissingArc] = []
        let n = bins.count
        var i = 0
        // Start at a filled bin so a wrap-around gap is one arc.
        if let firstFilled = bins.firstIndex(of: true) {
            i = firstFilled
        }
        var visited = 0
        while visited < n {
            let idx = (i + visited) % n
            if bins[idx] {
                visited += 1
                continue
            }
            let startBin = idx
            var length = 0
            while length < n && !bins[(startBin + length) % n] {
                length += 1
            }
            let startDeg = Double(startBin) * config.azimuthBinDeg
            let endDeg = Double((startBin + length) % n) * config.azimuthBinDeg
            arcs.append(MissingArc(band: band, startDeg: startDeg, endDeg: endDeg == 0 && length == n ? 360 : endDeg))
            visited += length
        }
        return arcs
    }
}
