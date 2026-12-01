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
    static var fingerprintAvailable: Bool {
        var error: NSError?
        return LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
    }

    /// Touch ID alone: no password instead. On success, the enrolled fingerprints' state, which
    /// changes when one is added or removed. Locked out after failed tries, or with no fingerprint,
    /// `noBiometrics`; dismissed, `cancelled`.
    static func fingerprint(reason: String, cancelTitle: String) async -> Result<Data, CompanionError> {
        let context = LAContext()
        context.localizedCancelTitle = cancelTitle
        // no "Use Password…" button: the extension's own password box is the other way in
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
