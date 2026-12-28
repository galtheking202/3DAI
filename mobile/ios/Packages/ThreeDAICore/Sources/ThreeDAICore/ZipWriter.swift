import Foundation

/// Store-only ZIP writer so `capture-<uuid>.3dai.zip` can be built without
/// AppleArchive (needed for Linux unit tests).
public enum ZipWriter {
    public struct Entry {
        public var path: String
        public var data: Data

        public init(path: String, data: Data) {
            self.path = path
            self.data = data
        }
    }

    public static func zip(entries: [Entry]) -> Data {
        var locals = Data()
        var centrals = Data()
        var offset: UInt32 = 0

        for entry in entries {
            let name = Data(entry.path.utf8)
            let crc = crc32(entry.data)
            let size = UInt32(entry.data.count)

            var local = Data()
            local.append(contentsOf: u32(0x0403_4b50))
            local.append(contentsOf: u16(20))
            local.append(contentsOf: u16(0))
            local.append(contentsOf: u16(0)) // store
            local.append(contentsOf: u16(0))
            local.append(contentsOf: u16(0))
            local.append(contentsOf: u32(crc))
            local.append(contentsOf: u32(size))
            local.append(contentsOf: u32(size))
            local.append(contentsOf: u16(UInt16(name.count)))
            local.append(contentsOf: u16(0))
            local.append(name)
            local.append(entry.data)

            var central = Data()
            central.append(contentsOf: u32(0x0201_4b50))
            central.append(contentsOf: u16(20))
            central.append(contentsOf: u16(20))
            central.append(contentsOf: u16(0))
            central.append(contentsOf: u16(0))
            central.append(contentsOf: u16(0))
            central.append(contentsOf: u16(0))
            central.append(contentsOf: u32(crc))
            central.append(contentsOf: u32(size))
            central.append(contentsOf: u32(size))
            central.append(contentsOf: u16(UInt16(name.count)))
            central.append(contentsOf: u16(0))
            central.append(contentsOf: u16(0))
            central.append(contentsOf: u16(0))
            central.append(contentsOf: u16(0))
            central.append(contentsOf: u32(0))
            central.append(contentsOf: u32(offset))
            central.append(name)

            offset += UInt32(local.count)
            locals.append(local)
            centrals.append(central)
        }

        var end = Data()
        end.append(contentsOf: u32(0x0605_4b50))
        end.append(contentsOf: u16(0))
        end.append(contentsOf: u16(0))
        end.append(contentsOf: u16(UInt16(entries.count)))
        end.append(contentsOf: u16(UInt16(entries.count)))
        end.append(contentsOf: u32(UInt32(centrals.count)))
        end.append(contentsOf: u32(UInt32(locals.count)))
        end.append(contentsOf: u16(0))

        var out = Data()
        out.append(locals)
        out.append(centrals)
        out.append(end)
        return out
    }

    public static func zipDirectory(_ directory: URL, to destination: URL) throws {
        let fm = FileManager.default
        guard let enumerator = fm.enumerator(at: directory, includingPropertiesForKeys: [.isRegularFileKey]) else {
            throw CocoaError(.fileReadUnknown)
        }
        var entries: [Entry] = []
        let root = directory.standardizedFileURL.path
        for case let file as URL in enumerator {
            let values = try file.resourceValues(forKeys: [.isRegularFileKey])
            guard values.isRegularFile == true else { continue }
            let full = file.standardizedFileURL.path
            var relative = String(full.dropFirst(root.count))
            if relative.hasPrefix("/") { relative.removeFirst() }
            entries.append(Entry(path: relative, data: try Data(contentsOf: file)))
        }
        entries.sort { $0.path < $1.path }
        try zip(entries: entries).write(to: destination, options: .atomic)
    }

    private static func u16(_ value: UInt16) -> [UInt8] {
        [UInt8(value & 0xff), UInt8(value >> 8)]
    }

    private static func u32(_ value: UInt32) -> [UInt8] {
        [
            UInt8(value & 0xff),
            UInt8((value >> 8) & 0xff),
            UInt8((value >> 16) & 0xff),
            UInt8((value >> 24) & 0xff),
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
}
