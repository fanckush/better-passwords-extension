import Foundation

/// Strongbox's browser AutoFill, for the extension (docs/strongbox.md). Strongbox's Mac app ships a
/// small native host, afproxy, that relays to the app; its own manifest lets only its own extension
/// start it. We write one more manifest, under our name, pointing at the same program for our
/// extension, after checking it's Strongbox's (signed by its developer's team).
///
/// Strongbox writes its manifest (com.markmcguill.strongbox.json) into the browsers' folders while
/// its Browser AutoFill is on (a Strongbox Pro setting) and removes it when it's off; we read it
/// there, so where afproxy is comes from Strongbox itself.
public enum StrongboxLink {
    /// Strongbox's own native host's name.
    public static let strongboxHost = "com.markmcguill.strongbox"
    /// Strongbox's Mac app (App Store and direct download).
    public static let appBundleID = "com.markmcguill.strongbox.mac"
    /// Strongbox's developer team (Mark McGuill / Phoebe Code), whose signature afproxy must carry.
    public static let teamID = "4326J8XDF2"
    /// afproxy's names: the usual build's, and the Setapp build's.
    static let executableNames: Set<String> = ["afproxy", "afproxy-setapp"]

    /// What a program must satisfy to be Strongbox's: signed through Apple by Strongbox's team.
    public static let requirement =
        #"anchor apple generic and certificate leaf[subject.OU] = "\#(teamID)""#

    public enum State: String, Codable, Sendable, Equatable {
        /// Strongbox's host is registered for the browser under our name.
        case linked
        /// No Strongbox on this Mac.
        case notInstalled = "not-installed"
        /// Strongbox is here, but its Browser AutoFill is off: it has no host running to link.
        case autofillOff = "autofill-off"
    }

    /// What linking needs of the Mac: whether a program is Strongbox's, and whether its app is
    /// installed. Real ones check code signatures and ask Launch Services; tests use stubs.
    public struct Checks: Sendable {
        public var isStrongbox: @Sendable (String) -> Bool
        public var appInstalled: @Sendable () -> Bool

        public init(isStrongbox: @escaping @Sendable (String) -> Bool, appInstalled: @escaping @Sendable () -> Bool) {
            self.isStrongbox = isStrongbox
            self.appInstalled = appInstalled
        }
    }

    /// afproxy, as Strongbox's own manifests name it, in any browser's folder: the first that is
    /// Strongbox's program. nil while Browser AutoFill is off (no manifest) or none checks out.
    public static func locate(support: URL, checks: Checks) -> String? {
        var folders: [URL] = []
        for browser in HostManifests.browsers {
            for folder in HostManifests.directories(for: browser, in: support) where !folders.contains(folder) {
                folders.append(folder)
            }
        }
        for folder in folders {
            let file = folder.appendingPathComponent("\(strongboxHost).json")
            guard let data = try? Data(contentsOf: file),
                let manifest = try? JSONDecoder().decode(HostManifest.self, from: data),
                isAfproxy(manifest.path), checks.isStrongbox(manifest.path)
            else { continue }
            return manifest.path
        }
        return nil
    }

    /// Whether `path` names afproxy inside an app bundle (…/Strongbox.app/Contents/MacOS/afproxy).
    static func isAfproxy(_ path: String) -> Bool {
        let url = URL(fileURLWithPath: path)
        return path.hasPrefix("/") && executableNames.contains(url.lastPathComponent)
            && url.deletingLastPathComponent().path.hasSuffix(".app/Contents/MacOS")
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
    /// Strongbox's afproxy. Says why not when it can't.
    public static func link(_ browser: Browser, support: URL, checks: Checks) throws -> State {
        guard let afproxy = locate(support: support, checks: checks) else {
            return checks.appInstalled() ? .autofillOff : .notInstalled
        }
        let directory = HostManifests.directory(for: browser, in: support)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try HostManifests.encode(manifest(for: browser, afproxy: afproxy))
            .write(to: directory.appendingPathComponent("\(Identity.strongboxHost).json"), options: .atomic)
        return .linked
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

    /// At login: our Strongbox manifests follow Strongbox (moved, or the Setapp build now), and go
    /// once Strongbox is gone. While its AutoFill is off they stay: afproxy is still there, and the
    /// extension says to turn AutoFill on. Returns the browsers whose manifest changed.
    @discardableResult
    public static func recheck(support: URL, checks: Checks) -> [Browser] {
        let links = linked(support: support)
        guard !links.isEmpty else { return [] }
        let current = locate(support: support, checks: checks)
        var changed: [Browser] = []
        for (browser, afproxy) in links {
            if let current, current != afproxy {
                if (try? link(browser, support: support, checks: checks)) == .linked { changed.append(browser) }
            } else if current == nil, !checks.appInstalled() || !FileManager.default.fileExists(atPath: afproxy) {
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
