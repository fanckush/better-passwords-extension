import Foundation

/// What the agent offers over XPC. Callers never say which browser they are: the agent works it out
/// from the caller's own process, so a caller can't point it anywhere else.
@objc public protocol CompanionAgentProtocol {
    /// Replies with whether the agent may read other apps' windows (Accessibility).
    func status(reply: @escaping @Sendable (_ accessibilityTrusted: Bool) -> Void)

    /// Asks for Touch ID or the Mac's password, then reads the pairing code Apple's helper shows for the caller's browser.
    /// Replies with the six digits, or with one of `CompanionError`'s raw values.
    func readPairingCode(reply: @escaping @Sendable (_ code: String?, _ error: String?) -> Void)

    /// Starts watching for the code window of the caller's browser, before the extension has Apple's
    /// helper show it, so it can be hidden as it appears. Asks the user nothing: the extension
    /// only does this once they confirmed before, and not after they locked. Replies once watching, or with
    /// one of `CompanionError`'s raw values. Only for a known browser, validly signed.
    func watchPairingCode(reply: @escaping @Sendable (_ error: String?) -> Void)

    /// The code that watch finds. Without a watch under way, `noCode`.
    func readWatchedPairingCode(reply: @escaping @Sendable (_ code: String?, _ error: String?) -> Void)

    /// The email addresses on the user's own contact card ("Me" in Contacts), for email fields.
    /// Replies with them, or with one of `CompanionError`'s raw values.
    func myEmails(reply: @escaping @Sendable (_ emails: [String]?, _ error: String?) -> Void)

    /// A newer version of the app that waits for the user: the agent found it, and didn't install it.
    func availableUpdate(reply: @escaping @Sendable (_ version: String?) -> Void)

    /// Records whether macOS lets Apple's helper start in the caller's browser, as its extension
    /// saw. Replies false when the caller isn't running under a known browser.
    func reportHelper(blocked: Bool, reply: @escaping @Sendable (_ recorded: Bool) -> Void)

    /// Whether unlock keys work for the caller: a fingerprint is set up on this Mac, and the caller
    /// runs under a browser the agent accepts for them (a known one, validly signed).
    func unlockKeysStatus(reply: @escaping @Sendable (_ biometrics: Bool, _ browserSupported: Bool) -> Void)

    /// How this Mac can check it's the user now: a `UserCheck`'s raw value.
    func userCheck(reply: @escaping @Sendable (_ check: String) -> Void)

    /// Asks for Touch ID, then keeps `key` for unlocking `account` in the caller's browser. Replies
    /// with nil, or with one of `CompanionError`'s raw values. With `macPassword`, the Mac's login
    /// password will do as well, now and to read it.
    func keepUnlockKey(
        account: String, key: Data, macPassword: Bool, reply: @escaping @Sendable (_ error: String?) -> Void)

    /// Asks for Touch ID (or the Mac's password, for a key kept with `macPassword`), then replies with the key kept for `account` in the caller's browser, or
    /// with one of `CompanionError`'s raw values.
    func readUnlockKey(account: String, reply: @escaping @Sendable (_ key: Data?, _ error: String?) -> Void)

    /// Forgets the key kept for `account` in the caller's browser. Replies false for a caller that
    /// isn't a known browser.
    func forgetUnlockKey(account: String, reply: @escaping @Sendable (_ forgotten: Bool) -> Void)

    /// Whether Apple's Hide My Email sheet can be shown: this Mac has it, and an iCloud account.
    func hideMyEmailStatus(reply: @escaping @Sendable (_ available: Bool) -> Void)

    /// Shows Apple's Hide My Email sheet for a site. Replies with the address the user chose to use,
    /// or with one of `CompanionError`'s raw values.
    func createHideMyEmail(hostname: String, reply: @escaping @Sendable (_ address: String?, _ error: String?) -> Void)
}

public enum CompanionError: String, Error, Codable, Sendable, CaseIterable {
    /// The agent isn't allowed Accessibility yet (System Settings → Privacy & Security).
    case needsAccessibility = "needs-accessibility"
    /// The user cancelled Touch ID or the password, or it failed.
    case cancelled
    /// No copy of Apple's helper, launched by the caller's browser, is running.
    case noHelper = "no-helper"
    /// The helper is running but shows no code (or more than one).
    case noCode = "no-code"
    /// The caller isn't our signed native host, or isn't running under a browser.
    case untrustedCaller = "untrusted-caller"
    /// The agent couldn't be reached (the app isn't installed or its login item is off).
    case agentUnavailable = "agent-unavailable"
    /// Another request is already in progress.
    case busy
    /// The app isn't allowed to read Contacts (it asks in its setup window).
    case needsContacts = "needs-contacts"
    /// Touch ID can't be used now, and the key takes nothing else; or the Mac has no password either.
    case noBiometrics = "no-biometrics"
    /// No unlock key is kept for that account in this browser.
    case noUnlockKey = "no-unlock-key"
    /// Fingerprints were added or removed since the key was kept, so it was forgotten.
    case touchIDChanged = "touch-id-changed"
    /// The keychain wouldn't keep the key.
    case keychain
    /// A manifest couldn't be written to the browser's folder.
    case manifest
    /// Strongbox is installed, but its AutoFill host isn't signed for Strongbox's developer.
    case notStrongbox = "not-strongbox"
    /// This Mac isn't signed in to iCloud.
    case noICloudAccount = "no-icloud-account"
    /// Apple's Hide My Email sheet couldn't be shown, or gave no address.
    case hideMyEmail = "hide-my-email"

    public var message: String {
        switch self {
        case .needsAccessibility: "Open Better Passwords and allow Accessibility."
        case .cancelled: "You cancelled. Try again, or type it instead."
        case .noHelper: "Apple's password helper isn't running for this browser."
        case .noCode: "No pairing code is on screen."
        case .untrustedCaller: "The request didn't come from a trusted browser connection."
        case .agentUnavailable: "The Better Passwords app isn't running. Open it to finish setup."
        case .busy: "Already reading a code."
        case .needsContacts: "Allow Contacts in Better Passwords to suggest your email addresses."
        case .noBiometrics: "Touch ID isn't available right now. Unlock with your master password."
        case .noUnlockKey: "Quick unlock is off. Unlock with your master password."
        case .touchIDChanged: "Your fingerprints changed, so Touch ID unlock was turned off."
        case .keychain: "Couldn't save the key to your keychain. Try again."
        case .manifest: "Couldn't connect Strongbox to this browser. Try again."
        case .notStrongbox:
            "This copy of Strongbox couldn't be verified, so it wasn't connected. Reinstall it, then try again."
        case .noICloudAccount: "Sign in to iCloud in System Settings to use Hide My Email."
        case .hideMyEmail: "Couldn't create an address. Try again."
        }
    }
}

public enum AgentInterface {
    public static func make() -> NSXPCInterface {
        NSXPCInterface(with: CompanionAgentProtocol.self)
    }
}
