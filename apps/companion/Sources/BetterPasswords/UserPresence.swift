import CompanionCore
import Foundation
import LocalAuthentication

enum UserPresence {
    /// Touch ID, falling back to the Mac's login password where there is no Touch ID or it's locked
    /// out, the same as macOS asks before showing passwords.
    static func confirm(reason: String) async -> Bool {
        let context = LAContext()
        context.localizedCancelTitle = "Type the Code Instead"
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else { return false }
        do {
            return try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
        } catch {
            return false
        }
    }

    /// Whether a fingerprint is enrolled and Touch ID can be used now.
    static var fingerprintAvailable: Bool { check == .touchID }

    /// How this Mac checks it's the user now. Asks nothing. It changes while running: a lid closes,
    /// a keyboard is connected.
    static var check: UserCheck {
        var error: NSError?
        let usable = LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
        if usable { TouchIDSeen.record() }
        let fingerprint: UserCheck.Fingerprint =
            if usable {
                .usable
            } else {
                switch error.map({ LAError.Code(rawValue: $0.code) }) {
                case .biometryLockout: .lockedOut
                case .biometryDisconnected: .disconnected
                case .biometryNotEnrolled, .biometryNotPaired: .notSetUp
                default: .unavailable
                }
            }
        return UserCheck(
            fingerprint: fingerprint, hadTouchID: TouchIDSeen.here,
            hasPassword: LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil))
    }

    /// Touch ID, or the Mac's login password: whichever macOS offers.
    static func fingerprintOrPassword(reason: String, cancelTitle: String) async -> Result<Void, CompanionError> {
        let context = LAContext()
        context.localizedCancelTitle = cancelTitle
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { return .failure(.noBiometrics) }
        let confirmed =
            (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)) ?? false
        return confirmed ? .success(()) : .failure(.cancelled)
    }

    /// Touch ID alone: no password instead. On success, the enrolled fingerprints' state, which
    /// changes when one is added or removed. Locked out after failed tries, or with no fingerprint,
    /// `noBiometrics`; dismissed, `cancelled`.
    static func fingerprint(reason: String, cancelTitle: String) async -> Result<Data, CompanionError> {
        let context = LAContext()
        context.localizedCancelTitle = cancelTitle
        // no "Use Password…" button: the Mac's password isn't enough for this key
        context.localizedFallbackTitle = ""
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else {
            return .failure(.noBiometrics)
        }
        do {
            guard try await context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason)
            else { return .failure(.cancelled) }
        } catch let error as LAError {
            switch error.code {
            case .biometryLockout, .biometryNotAvailable, .biometryNotEnrolled, .passcodeNotSet:
                return .failure(.noBiometrics)
            default:
                return .failure(.cancelled)
            }
        } catch {
            return .failure(.cancelled)
        }
        return .success(context.evaluatedPolicyDomainState ?? Data())
    }
}

/// That Touch ID worked on this Mac before. By model, as settings move to a new Mac with everything
/// else, which may have no sensor.
private enum TouchIDSeen {
    private static let key = "touchIDSeenOn"
    private static let model: String = {
        var size = 0
        guard sysctlbyname("hw.model", nil, &size, nil, 0) == 0, size > 0 else { return "" }
        var name = [UInt8](repeating: 0, count: size)
        guard sysctlbyname("hw.model", &name, &size, nil, 0) == 0 else { return "" }
        return String(decoding: name.prefix { $0 != 0 }, as: UTF8.self)
    }()

    static var here: Bool { !model.isEmpty && UserDefaults.standard.string(forKey: key) == model }
    static func record() { if !here { UserDefaults.standard.set(model, forKey: key) } }
}
