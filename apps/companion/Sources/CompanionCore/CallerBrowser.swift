import AppKit
import Foundation
import Security

/// The browser that started a native host. Usually that's the host's parent. Some browsers run
/// their extensions in a helper app of their own (Yab: `yab` starts `YabCore`, which starts the
/// hosts), so the parent is that helper: then the browser is the parent's parent, if both are signed
/// by the same developer. Only one step up: a program that runs our host itself (from Terminal,
/// say) is the parent, and whatever started it isn't a browser vouching for it.
public struct CallerBrowser: Equatable, Sendable {
    /// The browser's own process (the app, not its helper).
    public let pid: pid_t
    public let bundleID: String?
    public let browser: Browser

    /// What's asked about running processes; tests stand in for the Mac.
    public struct Lookup: Sendable {
        public var parent: @Sendable (pid_t) -> pid_t?
        /// Its app's bundle ID and name, if it's an app.
        public var app: @Sendable (pid_t) -> (bundleID: String?, name: String?)?
        /// Its developer's team, from a valid signature that Apple's certificates vouch for.
        public var team: @Sendable (pid_t) -> String?

        public init(
            parent: @escaping @Sendable (pid_t) -> pid_t?,
            app: @escaping @Sendable (pid_t) -> (bundleID: String?, name: String?)?,
            team: @escaping @Sendable (pid_t) -> String?
        ) {
            self.parent = parent
            self.app = app
            self.team = team
        }

        public static let live = Lookup(
            parent: { Processes.parent(of: $0) },
            app: { pid in
                NSRunningApplication(processIdentifier: pid).map { ($0.bundleIdentifier, $0.localizedName) }
            },
            team: { CodeSigning.teamID(ofRunning: $0) })
    }

    public static func of(host: pid_t, lookup: Lookup = .live) -> CallerBrowser? {
        guard let parent = lookup.parent(host), parent > 1 else { return nil }
        if let found = known(parent, lookup) { return found }
        guard let grandparent = lookup.parent(parent), grandparent > 1,
            let found = known(grandparent, lookup),
            let team = lookup.team(parent), lookup.team(grandparent) == team
        else { return nil }
        return found
    }

    /// The browser that started this process (the native host).
    public static func ofThisHost() -> CallerBrowser? {
        of(host: getpid())
    }

    private static func known(_ pid: pid_t, _ lookup: Lookup) -> CallerBrowser? {
        guard let app = lookup.app(pid),
            let browser = HostManifests.browser(bundleID: app.bundleID, name: app.name)
        else { return nil }
        return CallerBrowser(pid: pid, bundleID: app.bundleID, browser: browser)
    }
}

extension CodeSigning {
    /// The team of the running process `pid`, if it's validly signed and Apple's certificates vouch
    /// for it (Developer ID or App Store); nil for ad-hoc, unsigned or broken code.
    public static func teamID(ofRunning pid: pid_t) -> String? {
        var code: SecCode?
        let attributes = [kSecGuestAttributePid: pid] as CFDictionary
        guard SecCodeCopyGuestWithAttributes(nil, attributes, [], &code) == errSecSuccess, let code,
            check(code, "anchor apple generic")
        else { return nil }
        var staticCode: SecStaticCode?
        guard SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess, let staticCode else { return nil }
        var info: CFDictionary?
        guard
            SecCodeCopySigningInformation(staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &info)
                == errSecSuccess
        else { return nil }
        return (info as? [String: Any])?[kSecCodeInfoTeamIdentifier as String] as? String
    }
}
