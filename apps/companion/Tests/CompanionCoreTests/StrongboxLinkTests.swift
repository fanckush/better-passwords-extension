import Foundation
import Testing

@testable import CompanionCore

@Suite(.ownMac) struct StrongboxLinkTests {
    /// A folder standing for ~/Library/Application Support, with these browsers' data folders.
    private func support(with browsers: [String]) throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        for browser in browsers { try makeBrowserFolder(browser, in: root) }
        return root
    }

    /// A Strongbox app bundle with an executable afproxy (or afproxy-setapp) in it.
    private func strongboxApp(in root: URL, executable: String = "afproxy") throws -> URL {
        let app = root.appendingPathComponent("Apps/\(UUID().uuidString)/Strongbox.app")
        let macOS = app.appendingPathComponent("Contents/MacOS")
        try FileManager.default.createDirectory(at: macOS, withIntermediateDirectories: true)
        let program = macOS.appendingPathComponent(executable)
        try Data("#!/bin/sh\n".utf8).write(to: program)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: program.path)
        return app
    }

    /// Launch Services finding `apps`, and the signature check passing for `signed` programs only.
    private func checks(apps: [URL], signed: Set<String>? = nil) -> StrongboxLink.Checks {
        let afproxies = Set(
            apps.flatMap { app in
                StrongboxLink.executableNames.map { app.appendingPathComponent("Contents/MacOS/\($0)").path }
            })
        return StrongboxLink.Checks(apps: { apps }, isStrongbox: { (signed ?? afproxies).contains($0) })
    }

    private func ours(_ folder: String, support: URL) -> HostManifest? {
        let file = support.appendingPathComponent(folder)
            .appendingPathComponent("NativeMessagingHosts/\(Identity.strongboxHost).json")
        guard let data = try? Data(contentsOf: file) else { return nil }
        return try? JSONDecoder().decode(HostManifest.self, from: data)
    }

    private func browser(_ name: String) throws -> Browser {
        try #require(HostManifests.browsers.first { $0.name == name })
    }

    @Test func linksTheBrowserToStrongboxsOwnProgramForOurExtension() throws {
        let support = try support(with: ["net.imput.helium", "Google/Chrome"])
        defer { try? FileManager.default.removeItem(at: support) }
        let app = try strongboxApp(in: support)

        // found through Launch Services, whichever browsers Strongbox wrote its own manifests for
        let result = StrongboxLink.link(try browser("Helium"), support: support, checks: checks(apps: [app]))
        #expect(try result.get() == .linked)
        let manifest = try #require(ours("net.imput.helium", support: support))
        #expect(manifest.path == app.appendingPathComponent("Contents/MacOS/afproxy").path)
        #expect(manifest.allowedOrigins == ["chrome-extension://\(Identity.extensionID)/"])
        #expect(ours("Google/Chrome", support: support) == nil)
    }

    @Test func firefoxGetsItsExtensionsID() throws {
        let support = try support(with: ["Firefox"])
        defer { try? FileManager.default.removeItem(at: support) }
        let app = try strongboxApp(in: support)

        let result = StrongboxLink.link(try browser("Firefox"), support: support, checks: checks(apps: [app]))
        #expect(try result.get() == .linked)
        #expect(ours("Mozilla", support: support)?.allowedExtensions == [Identity.firefoxExtensionID])
    }

    @Test func findsTheSetappBuildsProgram() throws {
        let support = try support(with: ["Google/Chrome"])
        defer { try? FileManager.default.removeItem(at: support) }
        let app = try strongboxApp(in: support, executable: "afproxy-setapp")

        _ = StrongboxLink.link(try browser("Google Chrome"), support: support, checks: checks(apps: [app]))
        #expect(ours("Google/Chrome", support: support)?.path.hasSuffix("/Contents/MacOS/afproxy-setapp") == true)
    }

    @Test func refusesAStrongboxWhoseProgramIsntSignedForStrongbox() throws {
        let support = try support(with: ["Google/Chrome"])
        defer { try? FileManager.default.removeItem(at: support) }
        let app = try strongboxApp(in: support)

        let result = StrongboxLink.link(
            try browser("Google Chrome"), support: support, checks: checks(apps: [app], signed: []))
        #expect(throws: CompanionError.notStrongbox) { try result.get() }
        #expect(ours("Google/Chrome", support: support) == nil)
    }

    @Test func takesTheFirstStrongboxThatChecksOut() throws {
        let support = try support(with: ["Google/Chrome"])
        defer { try? FileManager.default.removeItem(at: support) }
        let tampered = try strongboxApp(in: support)
        let genuine = try strongboxApp(in: support)
        let program = genuine.appendingPathComponent("Contents/MacOS/afproxy").path

        _ = StrongboxLink.link(
            try browser("Google Chrome"), support: support,
            checks: checks(apps: [tampered, genuine], signed: [program]))
        #expect(ours("Google/Chrome", support: support)?.path == program)
    }

    @Test func saysWhenStrongboxIsntInstalled() throws {
        let support = try support(with: ["Google/Chrome"])
        defer { try? FileManager.default.removeItem(at: support) }
        let result = StrongboxLink.link(try browser("Google Chrome"), support: support, checks: checks(apps: []))
        #expect(try result.get() == .notInstalled)
        #expect(ours("Google/Chrome", support: support) == nil)
    }

    @Test func recheckFollowsStrongboxAndGoesWithIt() throws {
        let support = try support(with: ["Google/Chrome"])
        defer { try? FileManager.default.removeItem(at: support) }
        let chrome = try browser("Google Chrome")
        _ = StrongboxLink.link(chrome, support: support, checks: checks(apps: [try strongboxApp(in: support)]))

        // now the Setapp build
        let setapp = try strongboxApp(in: support, executable: "afproxy-setapp")
        #expect(StrongboxLink.recheck(support: support, checks: checks(apps: [setapp])).map(\.name) == [chrome.name])
        #expect(ours("Google/Chrome", support: support)?.path.hasSuffix("afproxy-setapp") == true)

        // uninstalled: ours goes
        try FileManager.default.removeItem(at: setapp)
        StrongboxLink.recheck(support: support, checks: checks(apps: []))
        #expect(ours("Google/Chrome", support: support) == nil)
    }

    @Test func removeSetupRemovesItToo() throws {
        let support = try support(with: ["Google/Chrome"])
        defer { try? FileManager.default.removeItem(at: support) }
        _ = StrongboxLink.link(
            try browser("Google Chrome"), support: support, checks: checks(apps: [try strongboxApp(in: support)]))
        HostManifests.uninstall(support: support)
        #expect(ours("Google/Chrome", support: support) == nil)
    }

    @Test func aProgramWithoutATeamIsntStrongboxs() {
        #expect(!StrongboxLink.isSigned(path: "/bin/sh", team: StrongboxLink.teamID))
        #expect(!StrongboxLink.isSigned(path: "/nonexistent/afproxy", team: StrongboxLink.teamID))
    }

    /// The real thing, signed by Apple for the App Store: checked only where Strongbox is installed.
    @Test(.enabled(if: FileManager.default.fileExists(atPath: "/Applications/Strongbox.app/Contents/MacOS/afproxy")))
    func acceptsTheAppStoreStrongboxForItsTeamOnly() {
        let afproxy = "/Applications/Strongbox.app/Contents/MacOS/afproxy"
        #expect(StrongboxLink.isSigned(path: afproxy, team: StrongboxLink.teamID))
        #expect(!StrongboxLink.isSigned(path: afproxy, team: "ABCDE12345"))
        #expect(StrongboxLink.locate(checks: .live) == afproxy)
    }
}
