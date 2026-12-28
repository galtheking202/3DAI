import Foundation

/// Minimal grayscale PNG writer (stored deflate). Used so bundle tests do not
/// depend on ImageIO, which is unavailable on Linux.
public enum PNGEncoder {
    public static func encodeGray8(width: Int, height: Int, pixels: [UInt8]) -> Data {
        precondition(pixels.count == width * height)
        var raw = Data()
        raw.reserveCapacity((width + 1) * height)
        for y in 0..<height {
            raw.append(0) // filter None
            raw.append(contentsOf: pixels[(y * width)..<((y + 1) * width)])
        }
        return encode(width: width, height: height, bitDepth: 8, raw: raw)
    }

    public static func encodeGray16(width: Int, height: Int, pixels: [UInt16]) -> Data {
        precondition(pixels.count == width * height)
        var raw = Data()
        raw.reserveCapacity((width * 2 + 1) * height)
        for y in 0..<height {
            raw.append(0)
            for x in 0..<width {
                let value = pixels[y * width + x]
                raw.append(UInt8(value >> 8))
                raw.append(UInt8(value & 0xff))
            }
        }
        return encode(width: width, height: height, bitDepth: 16, raw: raw)
    }

    /// Depth in metres → 16-bit millimetres. Non-finite or ≤0 becomes 0 (invalid).
    public static func millimetres(fromMetres depth: [Float]) -> [UInt16] {
        depth.map { metres in
            guard metres.isFinite, metres > 0 else { return 0 }
            let mm = (metres * 1000).rounded()
            if mm <= 0 { return 0 }
            if mm >= 65535 { return 65535 }
            return UInt16(mm)
        }
    }

    private static func encode(width: Int, height: Int, bitDepth: UInt8, raw: Data) -> Data {
        var png = Data([137, 80, 78, 71, 13, 10, 26, 10])
        var ihdr = Data()
        ihdr.append(contentsOf: u32(UInt32(width)))
        ihdr.append(contentsOf: u32(UInt32(height)))
        ihdr.append(bitDepth)
        ihdr.append(0) // grayscale
        ihdr.append(0) // compression
        ihdr.append(0) // filter
        ihdr.append(0) // interlace
        png.append(chunk(type: "IHDR", data: ihdr))
        png.append(chunk(type: "IDAT", data: zlibStore(raw)))
        png.append(chunk(type: "IEND", data: Data()))
        return png
    }

    private static func chunk(type: String, data: Data) -> Data {
        var out = Data()
        out.append(contentsOf: u32(UInt32(data.count)))
        let typeData = Data(type.utf8)
        out.append(typeData)
        out.append(data)
        var crcInput = typeData
        crcInput.append(data)
        out.append(contentsOf: u32(crc32(crcInput)))
        return out
    }

    private static func zlibStore(_ raw: Data) -> Data {
        var out = Data([0x78, 0x01])
        var offset = 0
        let bytes = [UInt8](raw)
        while offset < bytes.count {
            let remaining = bytes.count - offset
            let block = min(65535, remaining)
            let last: UInt8 = (offset + block == bytes.count) ? 1 : 0
            out.append(last)
            let len = UInt16(block)
            out.append(UInt8(len & 0xff))
            out.append(UInt8(len >> 8))
            let nlen = ~len
            out.append(UInt8(nlen & 0xff))
            out.append(UInt8(nlen >> 8))
            out.append(contentsOf: bytes[offset..<(offset + block)])
            offset += block
        }
        if bytes.isEmpty {
            out.append(contentsOf: [0x01, 0x00, 0x00, 0xff, 0xff])
        }
        out.append(contentsOf: u32(adler32(raw)))
        return out
    }

    private static func u32(_ value: UInt32) -> [UInt8] {
        [
            UInt8((value >> 24) & 0xff),
            UInt8((value >> 16) & 0xff),
            UInt8((value >> 8) & 0xff),
            UInt8(value & 0xff),
        ]
    }

    private static func crc32(_ data: Data) -> UInt32 {
        var crc: UInt32 = 0xffff_ffff
        for byte in data {
            crc ^= UInt32(byte)
            for _ in 0..<8 {
                crc = (crc & 1) != 0 ? (crc >> 1) ^ 0xedb8_8320 : crc >> 1
            }
        }
        return crc ^ 0xffff_ffff
    }

    private static func adler32(_ data: Data) -> UInt32 {
        var a: UInt32 = 1
        var b: UInt32 = 0
        for byte in data {
            a = (a + UInt32(byte)) % 65521
            b = (b + a) % 65521
        }
        return (b << 16) | a
    }
}
