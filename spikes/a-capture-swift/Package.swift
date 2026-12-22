// swift-tools-version: 6.0
// Spike A (Swift): the capture vectors against the SYSTEM SQLite, linked the way livesync/swift links it.
import PackageDescription

let package = Package(
    name: "CaptureSpike",
    platforms: [.macOS(.v13)],
    targets: [
        .systemLibrary(name: "CSQLite"),
        .executableTarget(name: "CaptureSpike", dependencies: ["CSQLite"], linkerSettings: [.linkedLibrary("sqlite3")]),
        .executableTarget(name: "ScopeSpike", dependencies: ["CSQLite"], linkerSettings: [.linkedLibrary("sqlite3")]),
    ],
    swiftLanguageModes: [.v5]
)
