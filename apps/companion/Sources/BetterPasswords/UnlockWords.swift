import CompanionCore
import SwiftUI

/// What unlocking is called on this Mac: with Touch ID, or with its login password where there's no
/// Touch ID or it's out of reach. Not for Apple Passwords, where the app enters a code (CodeWords). A Mac without a sensor never reads about one.
struct UnlockWords {
    let check: UserCheck

    /// macOS would ask for a fingerprint: named, and drawn, as Touch ID.
    var isTouchID: Bool { check == .touchID || check == .touchIDAway }
    /// Without a login password, macOS can't check it's the user, so nothing can be unlocked that way.
    var isPossible: Bool { check != .none }

    var symbol: String { isTouchID ? "touchid" : "lock.fill" }
    var tint: Color { isTouchID ? .pink : .gray }
    var row: String { isTouchID ? "Touch ID unlock" : "Mac password unlock" }
    /// Under a row or a step, what's not as usual.
    var problem: String? {
        switch check {
        case .touchIDAway: "Touch ID isn't available right now, so macOS asks for your Mac's password."
        case .none: "Set a password for your Mac first, in System Settings."
        case .touchID, .password: nil
        }
    }

    var bitwardenTitle: String {
        isTouchID ? "Unlock Bitwarden with Touch ID" : "Unlock Bitwarden with your Mac's password"
    }
    var bitwardenSubtitle: String {
        isTouchID
            ? "Use your fingerprint instead of your master password."
            : "Anyone who knows this Mac's password can then open your vault."
    }
}

/// What the app does for Apple Passwords, on every Mac: Touch ID is macOS's, when a login is filled.
/// The same name as the switch in the extension's popup.
enum CodeWords {
    static let row = "Enter the 6-digit code automatically"
    static let subtitle = "Apple asks for one each time your browser connects."
    static let symbol = "ellipsis.rectangle.fill"
}
