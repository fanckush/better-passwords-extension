import Foundation
import Security

/// Keys that unlock one of the extension's accounts (Bitwarden) in one browser, kept in the login
/// keychain. The extension keeps the account's own key encrypted with one, so neither half opens
/// the vault alone. The keychain lets only this app read them: it trusts the app that made an item.
///
/// Each item also holds the fingerprints' state from when it was kept. Touch ID with a different
/// set of fingerprints doesn't get the key: someone who adds their finger can't unlock with it. A
/// key the Mac's password opens too says so there instead: adding a finger takes that password.
enum UnlockKeys {
    static let service = "io.github.fanckush.betterpasswords.unlock"

    struct Item {
        let key: Data
        let fingerprints: Data

        /// In place of the fingerprints' state, which is a hash and never this. An app from before
        /// it finds other fingerprints than its own, and forgets the key.
        static let macPassword = Data("mac-password".utf8)
        var takesMacPassword: Bool { fingerprints == Self.macPassword }
    }

    /// The item's name: the browser's bundle identifier, which the agent works out itself, and the
    /// extension's account id.
    static func name(browser: String, account: String) -> String {
        "\(browser)/\(account)"
    }

    static func keep(_ item: Item, as name: String) -> OSStatus {
        forget(name)
        let attributes: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: service,
            kSecAttrAccount: name,
            kSecAttrLabel: "Better Passwords unlock key",
            kSecAttrGeneric: item.fingerprints,
            kSecValueData: item.key,
        ]
        return SecItemAdd(attributes as CFDictionary, nil)
    }

    static func find(_ name: String) -> Item? {
        let query: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: service,
            kSecAttrAccount: name,
            kSecReturnData: true,
            kSecReturnAttributes: true,
            kSecMatchLimit: kSecMatchLimitOne,
        ]
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
            let found = result as? [CFString: Any],
            let key = found[kSecValueData] as? Data
        else { return nil }
        return Item(key: key, fingerprints: found[kSecAttrGeneric] as? Data ?? Data())
    }

    static func forget(_ name: String) {
        let query: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: service,
            kSecAttrAccount: name,
        ]
        SecItemDelete(query as CFDictionary)
    }
}
