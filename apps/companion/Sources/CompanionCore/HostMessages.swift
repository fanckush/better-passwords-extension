import Foundation

/// Messages between the extension and the native host (JSON over native messaging).
public struct HostRequest: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable {
        /// Is the companion installed and ready?
        case hello
        /// Touch ID, then the code on screen.
        case readCode = "read-code"
        /// Watches for the code window about to appear, for a quiet read-code right after.
        case watchCode = "watch-code"
        /// The emails on the user's contact card.
        case myEmails = "my-emails"
        /// Brings the app's window up (from the extension's popup).
        case openApp = "open-app"
        /// Whether macOS lets Apple's helper start in the caller's browser, for the app's list.
        case helperStatus = "helper-status"
        /// Touch ID, then keeps a key that unlocks one of the extension's accounts (Bitwarden).
        case keepUnlockKey = "keep-unlock-key"
        /// Touch ID, then that key.
        case unlockKey = "unlock-key"
        /// Forgets that key.
        case forgetUnlockKey = "forget-unlock-key"
        /// Registers Strongbox's AutoFill host for the caller's browser (StrongboxLink).
        case linkStrongbox = "link-strongbox"
        /// Apple's Hide My Email sheet, for an address for a site (HideMyEmail).
        case createHideMyEmail = "create-hide-my-email"
    }

    public var type: Kind
    /// On helper-status: true when macOS killed the helper before it answered.
    public var blocked: Bool?
    /// On the unlock-key requests: the extension's id for the account.
    public var account: String?
    /// On keep-unlock-key: the key, base64.
    public var key: String?
    /// On keep-unlock-key: the Mac's login password opens it too, not only Touch ID.
    public var macPassword: Bool?
    /// On read-code: the code the watch started by watch-code finds, asking the user nothing.
    public var quiet: Bool?
    /// On create-hide-my-email: the site's.
    public var hostname: String?

    public init(
        type: Kind, blocked: Bool? = nil, account: String? = nil, key: String? = nil, macPassword: Bool? = nil,
        quiet: Bool? = nil, hostname: String? = nil
    ) {
        self.type = type
        self.blocked = blocked
        self.account = account
        self.key = key
        self.macPassword = macPassword
        self.quiet = quiet
        self.hostname = hostname
    }
}

/// Whether unlock keys work for a caller (see `CompanionAgentProtocol.unlockKeysStatus`).
public struct UnlockKeysStatus: Equatable, Sendable {
    public var biometrics: Bool
    public var browserSupported: Bool

    public init(biometrics: Bool, browserSupported: Bool) {
        self.biometrics = biometrics
        self.browserSupported = browserSupported
    }
}

/// What an unlock key and the account it's for may look like. The key is random bytes the extension
/// made: the agent never sees what it unlocks.
public enum UnlockKey {
    public static let length = 64

    /// The extension's account ids ("bitwarden-1a2b3c4d"): short, and safe in a keychain item's name.
    public static func isValid(account: String) -> Bool {
        (1...64).contains(account.count)
            && account.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }
    }

    public static func decode(_ base64: String) -> Data? {
        guard let key = Data(base64Encoded: base64), key.count == length else { return nil }
        return key
    }
}

public struct HostResponse: Codable, Equatable, Sendable {
    public var ok: Bool
    /// Protocol version of the companion, so the extension can tell old installs apart.
    public var version = HostResponse.protocolVersion
    /// The app's own version, on hello.
    public var app: String?
    /// A newer version of the app that's out, on hello.
    public var update: String?
    public var code: String?
    public var accessibility: Bool?
    public var emails: [String]?
    /// On hello: whether Touch ID is set up on this Mac (for unlock keys, which need it).
    public var biometrics: Bool?
    /// On hello: how this Mac checks it's the user now.
    public var userCheck: UserCheck?
    /// On hello: whether the asking browser may use unlock keys (a known browser, validly signed).
    public var browserSupported: Bool?
    /// On unlock-key: the key, base64.
    public var key: String?
    /// On link-strongbox: how it went (StrongboxLink.State).
    public var strongbox: StrongboxLink.State?
    /// On hello: whether Apple's Hide My Email sheet can be shown.
    public var hideMyEmail: Bool?
    /// On create-hide-my-email: the new address.
    public var address: String?
    public var error: CompanionError?
    public var message: String?

    /// 1: hello, read-code. 2: adds my-emails. 3: adds open-app. 4: hello adds app and update.
    /// 5: adds helper-status. 6: adds the unlock-key requests, and hello adds biometrics and browserSupported.
    /// 7: adds link-strongbox. 8: adds create-hide-my-email, and hello adds hideMyEmail.
    /// 9 and 10 are the app with passwords of its own. 11: hello adds userCheck, and keep-unlock-key macPassword.
    /// 12: adds watch-code, and read-code quiet.
    ///
    /// The app and the extension update on their own, either one first. So each version only adds:
    /// what an older extension sends, or reads from a reply, keeps working.
    public static let protocolVersion = 12

    public static func failure(_ error: CompanionError) -> HostResponse {
        HostResponse(ok: false, error: error, message: error.message)
    }
}
