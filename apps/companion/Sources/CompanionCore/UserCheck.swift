import Foundation

/// How this Mac can check it's the user, right now. A Mac without Touch ID is as good as any other:
/// it asks for its login password instead. The raw values go to the extension, on hello.
public enum UserCheck: String, Codable, Sendable, CaseIterable {
    /// A fingerprint is enrolled, and the sensor can be used.
    case touchID = "touch-id"
    /// This Mac has Touch ID, but not now: the lid is closed, the keyboard with it is disconnected,
    /// or it's locked after too many tries. macOS asks for the password meanwhile.
    case touchIDAway = "touch-id-away"
    /// No Touch ID, or no fingerprint enrolled: the Mac's login password.
    case password
    /// The user has no login password, so macOS can't check anything.
    case none

    /// What macOS says when asked for a fingerprint, as `LAError`'s codes.
    public enum Fingerprint: Sendable {
        case usable
        case lockedOut
        /// A paired Touch ID keyboard that isn't connected.
        case disconnected
        /// None enrolled, or a Mac that takes Touch ID only from a keyboard, with none paired.
        case notSetUp
        /// No sensor, or one that's out of reach (a closed lid): macOS doesn't always tell which.
        case unavailable
    }

    /// `hadTouchID`: a fingerprint could be used on this very Mac before, which tells a closed lid
    /// from a Mac without a sensor.
    public init(fingerprint: Fingerprint, hadTouchID: Bool, hasPassword: Bool) {
        guard hasPassword else {
            self = .none
            return
        }
        switch fingerprint {
        case .usable: self = .touchID
        case .lockedOut, .disconnected: self = .touchIDAway
        case .notSetUp: self = .password
        case .unavailable: self = hadTouchID ? .touchIDAway : .password
        }
    }
}
