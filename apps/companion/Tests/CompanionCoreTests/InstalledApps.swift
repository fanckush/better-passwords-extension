import Foundation
import Testing

@testable import CompanionCore

/// Which browsers' apps are on the Mac a test pretends to run on: those `makeBrowserFolder` made.
final class InstalledApps: @unchecked Sendable {
    @TaskLocal static var current = InstalledApps()
    private let lock = NSLock()
    private var bundleIDs: Set<String> = []

    func add(_ bundleID: String) { lock.withLock { _ = bundleIDs.insert(bundleID) } }
    func has(_ bundleID: String) -> Bool { lock.withLock { bundleIDs.contains(bundleID) } }
}

/// Gives each test a Mac of its own, instead of the one it runs on.
struct OwnMac: SuiteTrait, TestTrait, TestScoping {
    var isRecursive: Bool { true }

    func provideScope(
        for test: Test, testCase: Test.Case?, performing function: @Sendable () async throws -> Void
    ) async throws {
        // the suite's own scope: its tests get theirs
        guard testCase != nil else { return try await function() }
        let apps = InstalledApps()
        try await InstalledApps.$current.withValue(apps) {
            try await HostManifests.$hasApp.withValue({ apps.has($0) }, operation: function)
        }
    }
}

extension Trait where Self == OwnMac {
    static var ownMac: Self { OwnMac() }
}

/// A browser on that Mac: its app, and its data folder under `support`.
func makeBrowserFolder(_ path: String, in support: URL) throws {
    try FileManager.default.createDirectory(
        at: support.appendingPathComponent(path), withIntermediateDirectories: true)
    if let id = HostManifests.browsers.first(where: { $0.dataDirectory == path })?.bundleID {
        InstalledApps.current.add(id)
    }
}
