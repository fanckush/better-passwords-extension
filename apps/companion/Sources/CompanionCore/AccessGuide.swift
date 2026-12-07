import Foundation

/// What the user does in System Settings so the agent can read Apple's pairing code.
///
/// Up to macOS 27.2 that's Accessibility: macOS's own prompt adds the app to the list, or the app
/// is dragged in. macOS 27.3 moved apps that control other apps to System & App Protection
/// Override, and shows the old prompt only to assistive apps (entitled
/// `com.apple.developer.assistive-technology`): for us it shows nothing. There, the app is added to
/// the list, then Apple's helper as the one app it may control, at any time (Ask First fails the
/// first read each day and asks again). 27.3 also took drag and drop out of these lists (its
/// pane has no drop handler): apps are added with their + buttons. Verified on 27.3 beta 3
/// (26C5056a).
public enum AccessGuide {
    public enum Step: Equatable, Sendable {
        /// Up to 27.2: drag the companion into Accessibility's list.
        case dragApp
        /// 27.3+: + lists the companion under Recently Requested (asking put it there); then
        /// Choose Apps.
        case chooseApp
        /// 27.3+: + in the companion's list of apps, ⇧⌘G and the helper's location; At Any Time.
        case addHelper
    }

    /// The steps for this version of macOS.
    public static func steps(for version: OperatingSystemVersion) -> [Step] {
        perAppControl(version) ? [.chooseApp, .addHelper] : [.dragApp]
    }

    /// macOS 27.3 and later: control of other apps is granted per app, in System & App Protection
    /// Override, and macOS never prompts for it.
    public static func perAppControl(_ version: OperatingSystemVersion) -> Bool {
        (version.majorVersion, version.minorVersion) >= (27, 3)
    }

    /// A link to Apple's helper in Applications, where System Settings' + opens: macOS keeps the
    /// helper itself out of sight. Picking the link adds the helper (System Settings records the app
    /// it points to), so the link goes once the guide does. Verified on 27.3 beta 3.
    public enum Shortcut {
        public static let name = "Apple Passwords Helper.app"

        /// Creates the link, unless there's a file of that name. False when it can't be there (a
        /// user who isn't an administrator can't write to Applications).
        @discardableResult
        public static func create(in applications: URL = URL(fileURLWithPath: "/Applications")) -> Bool {
            let link = applications.appendingPathComponent(name)
            if isOurs(link) { return true }
            do {
                try FileManager.default.createSymbolicLink(at: link, withDestinationURL: helperApp)
                return true
            } catch {
                return false
            }
        }

        /// Removes the link, and only the link: never a file someone else put there.
        public static func remove(in applications: URL = URL(fileURLWithPath: "/Applications")) {
            let link = applications.appendingPathComponent(name)
            if isOurs(link) { try? FileManager.default.removeItem(at: link) }
        }

        private static func isOurs(_ link: URL) -> Bool {
            (try? FileManager.default.destinationOfSymbolicLink(atPath: link.path)) == helperApp.path
        }
    }

    /// Whether a System Settings window is 27.3's sheet listing the apps an app may control (opened
    /// by Choose Apps, or the app's ⓘ): about 460 points wide and under 330 tall. The alert before it
    /// is 540 × 338, and the + picker is wider still. Measured on 27.3 beta 3.
    public static func isAppsSheet(width: Double, height: Double) -> Bool {
        abs(width - 460) <= 30 && height < 330
    }

    /// Apple's helper app, the one app the companion controls: its bundle, from its executable.
    public static var helperApp: URL {
        URL(fileURLWithPath: Identity.helperPath)
            .deletingLastPathComponent()  // MacOS
            .deletingLastPathComponent()  // Contents
            .deletingLastPathComponent()
    }
}
