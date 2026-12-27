import Testing

@testable import CompanionCore

struct UserCheckTests {
    @Test func aMacWithoutTouchIDAsksForItsPassword() {
        #expect(UserCheck(fingerprint: .unavailable, hadTouchID: false, hasPassword: true) == .password)
        #expect(UserCheck(fingerprint: .notSetUp, hadTouchID: false, hasPassword: true) == .password)
    }

    @Test func aClosedLidIsntAMacWithoutTouchID() {
        #expect(UserCheck(fingerprint: .unavailable, hadTouchID: true, hasPassword: true) == .touchIDAway)
        #expect(UserCheck(fingerprint: .disconnected, hadTouchID: false, hasPassword: true) == .touchIDAway)
        #expect(UserCheck(fingerprint: .lockedOut, hadTouchID: false, hasPassword: true) == .touchIDAway)
    }

    /// Someone who removed their fingerprints isn't told that Touch ID will be back.
    @Test func removedFingerprintsMeanThePassword() {
        #expect(UserCheck(fingerprint: .notSetUp, hadTouchID: true, hasPassword: true) == .password)
    }

    @Test func nothingWithoutAPassword() {
        #expect(UserCheck(fingerprint: .unavailable, hadTouchID: false, hasPassword: false) == .none)
    }
}
