import Foundation

/// Strongbox's browser AutoFill, for the extension (docs/strongbox.md). Strongbox's Mac app ships a
/// small native host, afproxy, that relays to the app; its own manifest lets only its own extension
/// start it. We write one more manifest, under our name, pointing at the same program for our
/// extension, after checking it's Strongbox's (signed for Strongbox's developer team).
///
/// Strongbox is found through Launch Services, by its bundle identifiers, not through the manifests
/// it writes: those are only in the browsers Strongbox knows, and reading another browser's folder
/// makes macOS warn about access to other apps' data.
public enum StrongboxLink {
    /// Strongbox's own native host's name.
    public static let strongboxHost = "com.markmcguill.strongbox"
    /// Strongbox's apps, as its source names them (model/StrongboxProductBundle.swift): the
    /// universal App Store app and its Pro, Business and Zero editions, the Mac-only App Store apps,
    /// and the Setapp build. All are signed for the same team.
    public static let appBundleIDs = [
        "com.markmcguill.strongbox",
        "com.markmcguill.strongbox.pro",
        "com.markmcguill.strongbox.business",
        "com.markmcguill.strongbox.graphene",
        "com.markmcguill.strongbox.scotus",
        "com.markmcguill.strongbox.mac",
        "com.markmcguill.strongbox.mac.pro",
        "com.markmcguill.strongbox-setapp",
    ]
    /// Strongbox's developer team (Mark McGuill / Phoebe Code), checked on Strongbox 1.65.2.
    public static let teamID = "4326J8XDF2"
    /// afproxy's names: the usual build's, and the Setapp build's.
    static let executableNames = ["afproxy", "afproxy-setapp"]

    /// What a program must satisfy to be Strongbox's, as Apple's own designated requirements put
    /// it: signed by Apple for the Mac App Store (which every App Store app is, so the team is
    /// checked apart, see `Checks.live`), or with a Developer ID of Strongbox's team (Setapp).
    public static let requirement =
        #"anchor apple generic and (certificate leaf[field.1.2.840.113635.100.6.1.9] /* exists */ or certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = "\#(teamID)")"#

    public enum State: String, Codable, Sendable, Equatable {
        /// Strongbox's host is registered for the browser under our name.
        case linked
        /// No Strongbox on this Mac.
        case notInstalled = "not-installed"
        /// Apps from before this said so when Strongbox's manifests were missing. Whether Browser
        /// AutoFill is on is now found out by the extension, which asks Strongbox.
        case autofillOff = "autofill-off"
    }

    /// What linking needs of the Mac: where Strongbox's apps are, and whether a program is
    /// Strongbox's. Real ones ask Launch Services and check code signatures; tests use stubs.
    public struct Checks: Sendable {
        public var apps: @Sendable () -> [URL]
        public var isStrongbox: @Sendable (String) -> Bool

        public init(apps: @escaping @Sendable () -> [URL], isStrongbox: @escaping @Sendable (String) -> Bool) {
            self.apps = apps
            self.isStrongbox = isStrongbox
        }
    }

    /// afproxy in one of Strongbox's apps: the first that is Strongbox's program. nil when no
    /// Strongbox is installed, or none checks out.
    public static func locate(checks: Checks) -> String? {
        for app in checks.apps() {
            for name in executableNames {
                let path = app.appendingPathComponent("Contents/MacOS/\(name)").path
                if FileManager.default.isExecutableFile(atPath: path), checks.isStrongbox(path) { return path }
            }
        }
        return nil
    }

    /// Our manifest for Strongbox's host in one browser, for our extension.
    public static func manifest(for browser: Browser, afproxy: String) -> HostManifest {
        let description = "Better Passwords: Strongbox"
        switch browser.kind {
        case .chromium:
            return HostManifest(
                name: Identity.strongboxHost, description: description, path: afproxy,
                allowedOrigins: ["chrome-extension://\(Identity.extensionID)/"])
        case .firefox:
            return HostManifest(
                name: Identity.strongboxHost, description: description, path: afproxy,
                allowedExtensions: [Identity.firefoxExtensionID])
        }
    }

    /// Links Strongbox for `browser` (and the browsers sharing its folder): our manifest, pointing at
    /// Strongbox's afproxy. A Strongbox whose afproxy isn't Strongbox's own is refused.
    public static func link(_ browser: Browser, support: URL, checks: Checks) -> Result<State, CompanionError> {
        guard let afproxy = locate(checks: checks) else {
            return checks.apps().isEmpty ? .success(.notInstalled) : .failure(.notStrongbox)
        }
        do {
            let directory = HostManifests.directory(for: browser, in: support)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try HostManifests.encode(manifest(for: browser, afproxy: afproxy))
                .write(to: directory.appendingPathComponent("\(Identity.strongboxHost).json"), options: .atomic)
            return .success(.linked)
        } catch {
            return .failure(.manifest)
        }
    }

    /// Browsers with our Strongbox manifest, and where it points.
    public static func linked(support: URL) -> [(browser: Browser, afproxy: String)] {
        HostManifests.installed(in: support).compactMap { browser in
            let file = HostManifests.directory(for: browser, in: support)
                .appendingPathComponent("\(Identity.strongboxHost).json")
            guard let data = try? Data(contentsOf: file),
                let manifest = try? JSONDecoder().decode(HostManifest.self, from: data)
            else { return nil }
            return (browser, manifest.path)
        }
    }

    /// When the agent starts: our Strongbox manifests follow Strongbox (moved, or the Setapp build
    /// now), and go once Strongbox is gone. Returns the browsers whose manifest changed.
    @discardableResult
    public static func recheck(support: URL, checks: Checks) -> [Browser] {
        let links = linked(support: support)
        guard !links.isEmpty else { return [] }
        let current = locate(checks: checks)
        var changed: [Browser] = []
        for (browser, afproxy) in links {
            if let current, current != afproxy {
                if case .success(.linked) = link(browser, support: support, checks: checks) { changed.append(browser) }
            } else if current == nil, checks.apps().isEmpty || !FileManager.default.fileExists(atPath: afproxy) {
                unlink(browser, support: support)
                changed.append(browser)
            }
        }
        return changed
    }

    /// Removes our Strongbox manifest from `browser` (and the browsers sharing its folder).
    public static func unlink(_ browser: Browser, support: URL) {
        for directory in HostManifests.directories(for: browser, in: support) {
            try? FileManager.default.removeItem(at: directory.appendingPathComponent("\(Identity.strongboxHost).json"))
        }
    }
}
