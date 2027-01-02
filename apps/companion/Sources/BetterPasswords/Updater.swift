import Sparkle

/// Sparkle, for the app's window. While that's open it checks once a day, and installs an update as
/// the app quits, or sooner if the user says so. Without it, BackgroundUpdate does. Updates are
/// verified against the EdDSA key in Info.plist.
@MainActor
final class Updater {
    static let shared = Updater()
    private var controller: SPUStandardUpdaterController?

    /// Starts checking. Development builds have no appcast, and an app outside Applications
    /// couldn't be replaced, so neither starts.
    func start() {
        guard controller == nil, AppInfo.feedURL != nil, AppLocation.isInstalled else { return }
        controller = SPUStandardUpdaterController(startingUpdater: true, updaterDelegate: nil, userDriverDelegate: nil)
    }

    var isRunning: Bool { controller != nil }

    /// Looking for updates and installing them, as one setting: off does neither. The agent follows it too.
    func setUpdatesAutomatically(_ on: Bool) {
        guard let updater = controller?.updater else { return }
        // Sparkle ignores the second while the first is off
        updater.automaticallyChecksForUpdates = true
        updater.automaticallyDownloadsUpdates = on
        updater.automaticallyChecksForUpdates = on
    }

    /// Shows Sparkle's window: the update if there is one, or that this version is the newest.
    func checkForUpdates() {
        controller?.checkForUpdates(nil)
    }
}
