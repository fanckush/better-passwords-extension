import Foundation
import Testing

@testable import CompanionCore

@Suite struct AccessGuideTests {
    private func version(_ major: Int, _ minor: Int, _ patch: Int = 0) -> OperatingSystemVersion {
        OperatingSystemVersion(majorVersion: major, minorVersion: minor, patchVersion: patch)
    }

    @Test func accessibilityUpTo27_2() {
        for v in [version(14, 6), version(26, 4), version(27, 0, 1), version(27, 2, 1)] {
            #expect(AccessGuide.steps(for: v) == [.dragApp])
            #expect(!AccessGuide.perAppControl(v))
        }
    }

    @Test func perAppFrom27_3() {
        for v in [version(27, 3), version(27, 3, 1), version(27, 4), version(28, 0)] {
            #expect(AccessGuide.steps(for: v) == [.chooseApp, .addHelper])
            #expect(AccessGuide.perAppControl(v))
        }
    }

    @Test func shortcutComesAndGoes() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let link = dir.appendingPathComponent(AccessGuide.Shortcut.name)

        #expect(AccessGuide.Shortcut.create(in: dir))
        #expect(try FileManager.default.destinationOfSymbolicLink(atPath: link.path) == AccessGuide.helperApp.path)
        // again: it's there already
        #expect(AccessGuide.Shortcut.create(in: dir))
        AccessGuide.Shortcut.remove(in: dir)
        #expect(!FileManager.default.fileExists(atPath: link.path))
    }

    @Test func shortcutLeavesOtherFilesAlone() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let other = dir.appendingPathComponent(AccessGuide.Shortcut.name)
        try FileManager.default.createDirectory(at: other, withIntermediateDirectories: true)

        #expect(!AccessGuide.Shortcut.create(in: dir))
        AccessGuide.Shortcut.remove(in: dir)
        #expect(FileManager.default.fileExists(atPath: other.path))
    }

    @Test func noShortcutWithoutApplicationsAccess() {
        #expect(!AccessGuide.Shortcut.create(in: URL(fileURLWithPath: "/nonexistent-\(UUID().uuidString)")))
    }

    @Test func tellsTheAppsSheetFromOtherDialogs() {
        #expect(AccessGuide.isAppsSheet(width: 460, height: 269))  // empty
        #expect(AccessGuide.isAppsSheet(width: 460, height: 300))  // with the helper
        #expect(!AccessGuide.isAppsSheet(width: 540, height: 338))  // "Choose Apps for … to Control"
        #expect(!AccessGuide.isAppsSheet(width: 880, height: 440))  // + picker
        #expect(!AccessGuide.isAppsSheet(width: 740, height: 625))  // the window itself
    }

    @Test func helperAppIsTheBundle() {
        #expect(
            AccessGuide.helperApp.path
                == "/System/Cryptexes/App/System/Library/CoreServices/PasswordManagerBrowserExtensionHelper.app")
    }
}
