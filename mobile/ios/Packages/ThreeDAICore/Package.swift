// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "ThreeDAICore",
    platforms: [
        .iOS(.v17),
        .macOS(.v13),
    ],
    products: [
        .library(name: "ThreeDAICore", targets: ["ThreeDAICore"]),
    ],
    targets: [
        .target(
            name: "ThreeDAICore",
            path: "Sources/ThreeDAICore"
        ),
        .testTarget(
            name: "ThreeDAICoreTests",
            dependencies: ["ThreeDAICore"],
            path: "Tests/ThreeDAICoreTests"
        ),
    ]
)
