import Foundation
import Testing

@testable import CompanionCore

@Suite struct StrongboxLinkTests {
    static let afproxy = "/Applications/Strongbox.app/Contents/MacOS/afproxy"

    private func support(with browsers: [String]) throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        for browser in browsers { try makeBrowserFolder(browser, in: root) }
        return root
    }

    /// Strongbox's own manifest in a browser's folder, as its Browser AutoFill writes it.
    private func strongboxManifest(in folder: String, support: URL, path: String = afproxy) throws {
        let directory = support.appendingPathComponent(folder).appendingPathComponent("NativeMessagingHosts")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let manifest = HostManifest(
            name: StrongboxLink.strongboxHost, description: "Strongbox", path: path,
            allowedOrigins: ["chrome-extension://mnilpkfepdibngheginihjpknnopchbn/"])
        try HostManifests.encode(manifest).write(to: directory.appendingPathComponent("com.markmcguill.strongbox.json"))
    }

    private func checks(strongbox: Set<String> = [afproxy], installed: Bool = true) -> StrongboxLink.Checks {
        StrongboxLink.Checks(isStrongbox: { strongbox.contains($0) }, appInstalled: { installed })
    }

    private func ours(_ folder: String, support: URL) -> HostManifest? {
        let file = support.appendingPathComponent(folder)
            .appendingPathComponent("NativeMessagingHosts/\(Identity.strongboxHost).json")
        guard let data = try? Data(contentsOf: file) else { return nil }
        return try? JSONDecoder().decode(HostManifest.self, from: data)
    }

    @Test func linksTheBrowserToStrongboxsOwnProgramForOurExtension() throws {
        let support = try support(with: ["net.imput.helium", "Google/Chrome"])
        defer { try? FileManager.default.removeItem(at: support) }
        // Strongbox wrote its manifest for Chrome only: Helium gets ours all the same
        try strongboxManifest(in: "Google/Chrome", support: support)
        let helium = try #require(HostManifests.browsers.first { $0.name == "Helium" })

        #expect(try StrongboxLink.link(helium, support: support, checks: checks()) == .linked)
        let manifest = try #require(ours("net.imput.helium", support: support))
        #expect(manifest.path == Self.afproxy)
        #expect(manifest.allowedOrigins == ["chrome-extension://\(Identity.extensionID)/"])
        #expect(ours("Google/Chrome", support: support) == nil)
    }

    @Test func firefoxGetsItsExtensionsID() throws {
        let support = try support(with: ["Firefox"])
        defer { try? FileManager.default.removeItem(at: support) }
        try strongboxManifest(in: "Mozilla", support: support)
        let firefox = try #require(HostManifests.browsers.first { $0.name == "Firefox" })

        #expect(try StrongboxLink.link(firefox, support: support, checks: checks()) == .linked)
        #expect(ours("Mozilla", support: support)?.allowedExtensions == [Identity.firefoxExtensionID])
    }

    @Test func refusesAProgramThatIsntStrongboxs() throws {
        let support = try support(with: ["Google/Chrome"])
        defer { try? FileManager.default.removeItem(at: support) }
        // someone else's program under Strongbox's manifest name, or one not named afproxy
        try strongboxManifest(in: "Google/Chrome", support: support, path: "/tmp/Evil.app/Contents/MacOS/afproxy")
        let chrome = try #require(HostManifests.browsers.first { $0.name == "Google Chrome" })
        #expect(try StrongboxLink.link(chrome, support: support, checks: checks()) == .autofillOff)
        #expect(ours("Google/Chrome", support: support) == nil)

        try strongboxManifest(in: "Google/Chrome", support: support, path: "/bin/sh")
        let anything = checks(strongbox: ["/bin/sh"])
        #expect(try StrongboxLink.link(chrome, support: support, checks: anything) == .autofillOff)
    }

    @Test func tellsAutoFillOffFromNotInstalled() throws {
        let support = try support(with: ["Google/Chrome"])
        defer { try? FileManager.default.removeItem(at: support) }
        let chrome = try #require(HostManifests.browsers.first { $0.name == "Google Chrome" })
        #expect(try StrongboxLink.link(chrome, support: support, checks: checks(installed: true)) == .autofillOff)
        #expect(try StrongboxLink.link(chrome, support: support, checks: checks(installed: false)) == .notInstalled)
    }

    @Test func recheckFollowsStrongboxAndGoesWithIt() throws {
        let support = try support(with: ["Google/Chrome"])
        defer { try? FileManager.default.removeItem(at: support) }
        try strongboxManifest(in: "Google/Chrome", support: support)
        let chrome = try #require(HostManifests.browsers.first { $0.name == "Google Chrome" })
        _ = try StrongboxLink.link(chrome, support: support, checks: checks())

        // now the Setapp build
        let setapp = "/Applications/Setapp/Strongbox.app/Contents/MacOS/afproxy-setapp"
        try strongboxManifest(in: "Google/Chrome", support: support, path: setapp)
        #expect(
            StrongboxLink.recheck(support: support, checks: checks(strongbox: [setapp])).map(\.name) == [
                "Google Chrome"
            ])
        #expect(ours("Google/Chrome", support: support)?.path == setapp)

        // uninstalled: Strongbox's manifest gone with it, and ours goes
        try FileManager.default.removeItem(
            at: support.appendingPathComponent("Google/Chrome/NativeMessagingHosts/com.markmcguill.strongbox.json"))
        StrongboxLink.recheck(support: support, checks: checks(strongbox: [], installed: false))
        #expect(ours("Google/Chrome", support: support) == nil)
    }

    @Test func removeSetupRemovesItToo() throws {
        let support = try support(with: ["Google/Chrome"])
        defer { try? FileManager.default.removeItem(at: support) }
        try strongboxManifest(in: "Google/Chrome", support: support)
        let chrome = try #require(HostManifests.browsers.first { $0.name == "Google Chrome" })
        _ = try StrongboxLink.link(chrome, support: support, checks: checks())
        HostManifests.uninstall(support: support)
        #expect(ours("Google/Chrome", support: support) == nil)
        // Strongbox's own stays
        #expect(
            FileManager.default.fileExists(
                atPath: support.appendingPathComponent(
                    "Google/Chrome/NativeMessagingHosts/com.markmcguill.strongbox.json"
                )
                .path))
    }
}
