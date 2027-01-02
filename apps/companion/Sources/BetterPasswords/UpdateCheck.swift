import CompanionCore
import Foundation
import Sparkle

/// What this build says about itself in Info.plist, and what's known about newer ones.
enum AppInfo {
    static var version: String? {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    }

    /// Sparkle's appcast. Development builds have none (scripts/bundle.sh removes it), so they never update.
    static var feedURL: URL? {
        (Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") as? String).flatMap(URL.init(string:))
    }

    /// Whether to look for updates. The agent reads Sparkle's settings itself: the user changes them in the app.
    static var checksForUpdates: Bool { setting("SUEnableAutomaticChecks") }

    /// "Update Automatically" in the app's menu: look for updates, and install them too. Without the
    /// second (the checkbox in Sparkle's window), an update is only announced.
    static var updatesAutomatically: Bool { checksForUpdates && setting("SUAutomaticallyUpdate") }

    private static func setting(_ key: String) -> Bool {
        UserDefaults.standard.object(forKey: key) as? Bool
            ?? Bundle.main.object(forInfoDictionaryKey: key) as? Bool ?? false
    }

    /// A newer version that waits for the user: the agent found it, and didn't install it.
    static var availableUpdate: String? {
        guard let current = version, let latest = UserDefaults.standard.string(forKey: BackgroundUpdate.latestKey),
            Updates.isNewer(latest, than: current)
        else { return nil }
        return latest
    }
}

/// Updates the app from the agent, as few people open the app again after setup. Once a day, when
/// the agent has nothing left to do and is about to quit (see IdleExit), Sparkle looks for an update,
/// verifies it and installs it, showing nothing. launchd starts the new version for the next request.
///
/// While the app's window is open, Sparkle's installer waits for it to close. What can't be installed
/// this way (the user may not change Applications, or turned installing off) is kept for the
/// extension to say.
@MainActor
final class BackgroundUpdate: NSObject {
    static let shared = BackgroundUpdate()

    /// Shared with the app, which offers the update when it opens.
    nonisolated static let latestKey = "latestVersion"
    nonisolated private static let checkedKey = "latestVersionCheckedAt"

    private let driver = SilentDriver()
    private var updater: SPUUpdater?
    private var found: String?
    private var handedOver = false
    private var done: ((_ installed: Bool) -> Void)?

    nonisolated static var isDue: Bool {
        AppInfo.feedURL != nil && AppInfo.checksForUpdates
            && Installation.isInApplications(
                Bundle.main.bundleURL, home: FileManager.default.homeDirectoryForCurrentUser)
            && Updates.isDue(checked: UserDefaults.standard.object(forKey: checkedKey) as? Date, now: Date())
    }

    /// `done` says whether the app was replaced, or will be once its window closes.
    func run(done: @escaping (_ installed: Bool) -> Void) {
        let updater = SPUUpdater(
            hostBundle: .main, applicationBundle: .main, userDriver: driver, delegate: self)
        self.updater = updater
        self.done = done
        found = nil
        handedOver = false
        do {
            try updater.start()
        } catch {
            NSLog("Better Passwords: couldn't look for updates (%@)", error.localizedDescription)
            return finish(.failed)
        }
        if AppInfo.updatesAutomatically {
            updater.checkForUpdatesInBackground()
        } else {
            updater.checkForUpdateInformation()
        }
    }

    private enum Outcome {
        case upToDate, installed
        case waiting(String)
        case failed
    }

    private func finish(_ outcome: Outcome) {
        guard let done else { return }
        self.done = nil
        let defaults = UserDefaults.standard
        defaults.set(Date(), forKey: Self.checkedKey)
        switch outcome {
        case .upToDate, .installed: defaults.removeObject(forKey: Self.latestKey)
        case .waiting(let version): defaults.set(version, forKey: Self.latestKey)
        case .failed: defaults.set(Updates.checkedAfterFailure(now: Date()), forKey: Self.checkedKey)
        }
        if case .installed = outcome { done(true) } else { done(false) }
    }
}

extension BackgroundUpdate: SPUUpdaterDelegate {
    func updater(_: SPUUpdater, didFindValidUpdate item: SUAppcastItem) {
        found = item.displayVersionString
    }

    func updater(_: SPUUpdater, willInstallUpdate _: SUAppcastItem) {
        handedOver = true
    }

    /// The app's window is open: the installer stays, and replaces the app once it closes.
    func updater(
        _: SPUUpdater, willInstallUpdateOnQuit _: SUAppcastItem,
        immediateInstallationBlock _: @escaping () -> Void
    ) -> Bool {
        handedOver = true
        return false
    }

    func updater(_: SPUUpdater, didFinishUpdateCycleFor _: SPUUpdateCheck, error: (any Error)?) {
        if let error { NSLog("Better Passwords: update check ended (%@)", error.localizedDescription) }
        if handedOver, error == nil { return finish(.installed) }
        if let found { return finish(.waiting(found)) }
        let upToDate = (error as NSError?).map { $0.code == Int(SUError.noUpdateError.rawValue) } ?? true
        finish(upToDate ? .upToDate : .failed)
    }
}

/// Sparkle's side of the agent, which has no windows: everything is answered with "not now".
@MainActor
private final class SilentDriver: NSObject, SPUUserDriver {
    func show(_: SPUUpdatePermissionRequest, reply: @escaping (SUUpdatePermissionResponse) -> Void) {
        reply(SUUpdatePermissionResponse(automaticUpdateChecks: false, sendSystemProfile: false))
    }
    func showUserInitiatedUpdateCheck(cancellation _: @escaping () -> Void) {}
    func showUpdateFound(
        with _: SUAppcastItem, state _: SPUUserUpdateState, reply: @escaping (SPUUserUpdateChoice) -> Void
    ) {
        reply(.dismiss)
    }
    func showUpdateReleaseNotes(with _: SPUDownloadData) {}
    func showUpdateReleaseNotesFailedToDownloadWithError(_: any Error) {}
    func showUpdateNotFoundWithError(_: any Error, acknowledgement: @escaping () -> Void) { acknowledgement() }
    func showUpdaterError(_: any Error, acknowledgement: @escaping () -> Void) { acknowledgement() }
    func showDownloadInitiated(cancellation _: @escaping () -> Void) {}
    func showDownloadDidReceiveExpectedContentLength(_: UInt64) {}
    func showDownloadDidReceiveData(ofLength _: UInt64) {}
    func showDownloadDidStartExtractingUpdate() {}
    func showExtractionReceivedProgress(_: Double) {}
    func showReady(toInstallAndRelaunch reply: @escaping (SPUUserUpdateChoice) -> Void) { reply(.dismiss) }
    func showInstallingUpdate(
        withApplicationTerminated _: Bool, retryTerminatingApplication _: @escaping () -> Void
    ) {}
    func showUpdateInstalledAndRelaunched(_: Bool, acknowledgement: @escaping () -> Void) { acknowledgement() }
    func dismissUpdateInstallation() {}
}
