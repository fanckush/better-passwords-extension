import AppKit
import Foundation
import Security

extension StrongboxLink.Checks {
    /// The Mac's answers: Launch Services for Strongbox's apps, code signatures for its program.
    public static let live = StrongboxLink.Checks(
        apps: {
            var apps: [URL] = []
            for id in StrongboxLink.appBundleIDs {
                for url in NSWorkspace.shared.urlsForApplications(withBundleIdentifier: id) where !apps.contains(url) {
                    apps.append(url)
                }
            }
            return apps
        },
        isStrongbox: { StrongboxLink.isSigned(path: $0, team: StrongboxLink.teamID) })
}

extension StrongboxLink {
    /// Whether the program at `path` is validly signed (`requirement`) for `team`. The team is
    /// read from the signature: on App Store code Apple signs it (its certificate names no
    /// developer), and on Developer ID code the requirement checked it against the certificate.
    static func isSigned(path: String, team: String) -> Bool {
        var code: SecStaticCode?
        guard SecStaticCodeCreateWithPath(URL(fileURLWithPath: path) as CFURL, [], &code) == errSecSuccess,
            let code
        else { return false }
        var compiled: SecRequirement?
        guard SecRequirementCreateWithString(requirement(team: team) as CFString, [], &compiled) == errSecSuccess,
            let compiled
        else { return false }
        let flags = SecCSFlags(rawValue: kSecCSCheckAllArchitectures | kSecCSStrictValidate)
        guard SecStaticCodeCheckValidity(code, flags, compiled) == errSecSuccess else { return false }
        var info: CFDictionary?
        guard
            SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &info)
                == errSecSuccess
        else { return false }
        return (info as? [String: Any])?[kSecCodeInfoTeamIdentifier as String] as? String == team
    }

    /// `requirement`, for another team (tests check it on other App Store apps).
    static func requirement(team: String) -> String {
        requirement.replacingOccurrences(of: "\"\(teamID)\"", with: "\"\(team)\"")
    }
}

/// The browser that started this native host: its parent. A program running the host itself is its
/// parent instead, and isn't a browser we know, so nothing is done for it.
public enum CallerBrowser {
    public static func ofThisHost() -> Browser? {
        let parent = getppid()
        guard parent > 1, let app = NSRunningApplication(processIdentifier: parent) else { return nil }
        return HostManifests.browser(bundleID: app.bundleIdentifier, name: app.localizedName)
    }
}
