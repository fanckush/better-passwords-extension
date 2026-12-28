import Foundation
import Testing

@testable import CompanionCore

private struct StubAgent: HostRelay.Agent {
    var statusResult: Result<Bool, CompanionError> = .success(true)
    var codeResult: Result<String, CompanionError> = .success("123456")
    var emailsResult: Result<[String], CompanionError> = .success(["jane@example.com"])
    var update: String?
    var keysStatus = UnlockKeysStatus(biometrics: true, browserSupported: true)
    var unlockKey: Result<Data, CompanionError> = .success(Data(repeating: 7, count: 64))
    var keepError: CompanionError?
    var reported = Recorder()
    func status() async -> Result<Bool, CompanionError> { statusResult }
    func myEmails() async -> Result<[String], CompanionError> { emailsResult }
    func readPairingCode() async -> Result<String, CompanionError> { codeResult }
    var watchError: CompanionError?
    func watchPairingCode() async -> CompanionError? {
        reported.add("watch")
        return watchError
    }
    func readWatchedPairingCode() async -> Result<String, CompanionError> {
        reported.add("read watched")
        return .success("654321")
    }
    func availableUpdate() async -> String? { update }
    func reportHelper(blocked: Bool) async -> Bool {
        reported.add(blocked ? "blocked" : "ok")
        return true
    }
    func unlockKeysStatus() async -> UnlockKeysStatus { keysStatus }
    var check: UserCheck? = .touchID
    func userCheck() async -> UserCheck? { check }
    func keepUnlockKey(account: String, key: Data, macPassword: Bool) async -> CompanionError? {
        reported.add("keep \(account) \(key.count)\(macPassword ? " mac-password" : "")")
        return keepError
    }
    func readUnlockKey(account: String) async -> Result<Data, CompanionError> {
        reported.add("read \(account)")
        return unlockKey
    }
    func forgetUnlockKey(account: String) async -> Bool {
        reported.add("forget \(account)")
        return true
    }
    var sheet = true
    var address: Result<String, CompanionError> = .success("fresh@icloud.com")
    func hideMyEmailStatus() async -> Bool { sheet }
    func createHideMyEmail(hostname: String) async -> Result<String, CompanionError> {
        reported.add("create \(hostname)")
        return address
    }
}

private final class Recorder: @unchecked Sendable {
    private(set) var values: [String] = []
    func add(_ value: String) { values.append(value) }
}

private func json(_ response: HostResponse) -> [String: Any] {
    (try? JSONSerialization.jsonObject(with: HostRelay.encode(response))) as? [String: Any] ?? [:]
}

@Suite struct HostRelayTests {
    @Test func linksStrongboxSayingHowItWent() async {
        for state in [StrongboxLink.State.linked, .notInstalled] {
            let relay = HostRelay(agent: StubAgent(), linkStrongbox: { .success(state) })
            let reply = json(await relay.handle(Data(#"{"type":"link-strongbox"}"#.utf8)))
            #expect(reply["ok"] as? Bool == true)
            #expect(reply["strongbox"] as? String == state.rawValue)
            #expect((reply["version"] as? Int ?? 0) >= 7)
        }
        for error in [CompanionError.untrustedCaller, .notStrongbox, .manifest] {
            let refused = HostRelay(agent: StubAgent(), linkStrongbox: { .failure(error) })
            let reply = json(await refused.handle(Data(#"{"type":"link-strongbox"}"#.utf8)))
            #expect(reply["ok"] as? Bool == false)
            #expect(reply["error"] as? String == error.rawValue)
            #expect(reply["message"] as? String == error.message)
        }
    }

    /// Strongbox users needn't turn on Touch ID or emails: linking doesn't go through the agent.
    @Test func linksStrongboxWithoutTheAgent() async {
        let relay = HostRelay(
            agent: StubAgent(statusResult: .failure(.agentUnavailable)), linkStrongbox: { .success(.linked) })
        let reply = json(await relay.handle(Data(#"{"type":"link-strongbox"}"#.utf8)))
        #expect(reply["ok"] as? Bool == true)
        #expect(reply["strongbox"] as? String == "linked")
    }

    @Test func createsAHideMyEmailAddressForASite() async {
        let agent = StubAgent()
        let request = Data(#"{"type":"create-hide-my-email","hostname":"my-shop.example.com"}"#.utf8)
        let reply = json(await HostRelay(agent: agent).handle(request))
        #expect(reply["ok"] as? Bool == true)
        #expect(reply["address"] as? String == "fresh@icloud.com")
        #expect((reply["version"] as? Int ?? 0) >= 8)
        #expect(agent.reported.values == ["create my-shop.example.com"])

        for error in [CompanionError.cancelled, .busy, .noICloudAccount, .hideMyEmail] {
            let failed = json(await HostRelay(agent: StubAgent(address: .failure(error))).handle(request))
            #expect(failed["ok"] as? Bool == false)
            #expect(failed["error"] as? String == error.rawValue)
            #expect(failed["address"] == nil)
        }
    }

    @Test func asksForNoAddressWithoutAProperHostname() async {
        let agent = StubAgent()
        for hostname in ["null", #""""#, #""https://example.com""#, #""a b""#, #""--agent""#] {
            let request = Data(#"{"type":"create-hide-my-email","hostname":\#(hostname)}"#.utf8)
            let reply = json(await HostRelay(agent: agent).handle(request))
            #expect(reply["ok"] as? Bool == false)
        }
        #expect(agent.reported.values == [])
    }

    @Test func helloSaysWhetherAppleSheetCanBeShown() async {
        for sheet in [true, false] {
            let reply = json(await HostRelay(agent: StubAgent(sheet: sheet)).handle(Data(#"{"type":"hello"}"#.utf8)))
            #expect(reply["hideMyEmail"] as? Bool == sheet)
        }
    }

    @Test func helloReportsAccessibility() async {
        let relay = HostRelay(agent: StubAgent(statusResult: .success(false)))
        let reply = json(await relay.handle(Data(#"{"type":"hello"}"#.utf8)))
        #expect(reply["ok"] as? Bool == true)
        #expect(reply["accessibility"] as? Bool == false)
        #expect(reply["version"] as? Int == HostResponse.protocolVersion)
        #expect(reply["update"] == nil)
    }

    @Test func helloReportsTheAppVersionAndAnUpdate() async {
        let relay = HostRelay(agent: StubAgent(update: "1.2.0"), appVersion: "1.1.0")
        let reply = json(await relay.handle(Data(#"{"type":"hello"}"#.utf8)))
        #expect(reply["app"] as? String == "1.1.0")
        #expect(reply["update"] as? String == "1.2.0")
    }

    @Test func relaysTheCode() async {
        let relay = HostRelay(agent: StubAgent())
        let reply = json(await relay.handle(Data(#"{"type":"read-code"}"#.utf8)))
        #expect(reply["ok"] as? Bool == true)
        #expect(reply["code"] as? String == "123456")
    }

    @Test func readsTheWatchedCodeOnlyWhenAskedQuietly() async {
        let agent = StubAgent()
        let relay = HostRelay(agent: agent)
        #expect(json(await relay.handle(Data(#"{"type":"watch-code"}"#.utf8)))["ok"] as? Bool == true)
        let quiet = json(await relay.handle(Data(#"{"type":"read-code","quiet":true}"#.utf8)))
        #expect(quiet["code"] as? String == "654321")
        #expect(agent.reported.values == ["watch", "read watched"])
        // without it, the one that asks the user
        let asked = json(await relay.handle(Data(#"{"type":"read-code","quiet":false}"#.utf8)))
        #expect(asked["code"] as? String == "123456")
    }

    @Test func saysWhyItCantWatch() async {
        let relay = HostRelay(agent: StubAgent(watchError: .untrustedCaller))
        let reply = json(await relay.handle(Data(#"{"type":"watch-code"}"#.utf8)))
        #expect(reply["ok"] as? Bool == false)
        #expect(reply["error"] as? String == "untrusted-caller")
    }

    @Test func relaysErrorsWithMessages() async {
        let relay = HostRelay(agent: StubAgent(codeResult: .failure(.cancelled)))
        let reply = json(await relay.handle(Data(#"{"type":"read-code"}"#.utf8)))
        #expect(reply["ok"] as? Bool == false)
        #expect(reply["error"] as? String == "cancelled")
        #expect(reply["message"] as? String == CompanionError.cancelled.message)
    }

    @Test func relaysContactEmails() async {
        let reply = json(await HostRelay(agent: StubAgent()).handle(Data(#"{"type":"my-emails"}"#.utf8)))
        #expect(reply["emails"] as? [String] == ["jane@example.com"])
        let denied = HostRelay(agent: StubAgent(emailsResult: .failure(.needsContacts)))
        #expect(json(await denied.handle(Data(#"{"type":"my-emails"}"#.utf8)))["error"] as? String == "needs-contacts")
    }

    @Test func opensTheApp() async {
        let opened = Recorder()
        let relay = HostRelay(agent: StubAgent()) {
            opened.add("app")
            return true
        }
        #expect(json(await relay.handle(Data(#"{"type":"open-app"}"#.utf8)))["ok"] as? Bool == true)
        #expect(opened.values == ["app"])
    }

    @Test func relaysHelperReports() async {
        let agent = StubAgent()
        let relay = HostRelay(agent: agent)
        #expect(json(await relay.handle(Data(#"{"type":"helper-status","blocked":true}"#.utf8)))["ok"] as? Bool == true)
        _ = await relay.handle(Data(#"{"type":"helper-status","blocked":false}"#.utf8))
        #expect(agent.reported.values == ["blocked", "ok"])
    }

    @Test func rejectsHelperReportsThatDontSay() async {
        let agent = StubAgent()
        let reply = json(await HostRelay(agent: agent).handle(Data(#"{"type":"helper-status"}"#.utf8)))
        #expect(reply["ok"] as? Bool == false)
        #expect(agent.reported.values.isEmpty)
    }

    @Test func helloReportsTouchID() async {
        let reply = json(
            await HostRelay(agent: StubAgent(keysStatus: .init(biometrics: false, browserSupported: true))).handle(
                Data(#"{"type":"hello"}"#.utf8)))
        #expect(reply["biometrics"] as? Bool == false)
        #expect(reply["browserSupported"] as? Bool == true)
        #expect(HostResponse.protocolVersion >= 6)
    }

    @Test func keepsUnlockKeys() async {
        let agent = StubAgent()
        let key = Data(repeating: 1, count: 64).base64EncodedString()
        let request = #"{"type":"keep-unlock-key","account":"bitwarden-1a2b3c4d","key":"\#(key)"}"#
        #expect(json(await HostRelay(agent: agent).handle(Data(request.utf8)))["ok"] as? Bool == true)
        #expect(agent.reported.values == ["keep bitwarden-1a2b3c4d 64"])
    }

    @Test func keepsKeysTheMacPasswordOpensOnlyWhenAsked() async {
        let agent = StubAgent()
        let key = Data(repeating: 1, count: 64).base64EncodedString()
        let request = #"{"type":"keep-unlock-key","account":"a1","key":"\#(key)","macPassword":true}"#
        #expect(json(await HostRelay(agent: agent).handle(Data(request.utf8)))["ok"] as? Bool == true)
        #expect(agent.reported.values == ["keep a1 64 mac-password"])
    }

    @Test func helloSaysHowTheMacChecksTheUser() async {
        let hello = Data(#"{"type":"hello"}"#.utf8)
        for (check, said) in [
            (UserCheck.touchID, "touch-id"), (.touchIDAway, "touch-id-away"), (.password, "password"), (.none, "none"),
        ] {
            #expect(json(await HostRelay(agent: StubAgent(check: check)).handle(hello))["userCheck"] as? String == said)
        }
        // an agent from before it, still running during an update
        let old = StubAgent(check: UserCheck?.none)
        #expect(json(await HostRelay(agent: old).handle(hello))["userCheck"] == nil)
    }

    @Test func relaysUnlockKeysAndTheirErrors() async {
        let reply = json(
            await HostRelay(agent: StubAgent()).handle(Data(#"{"type":"unlock-key","account":"a1"}"#.utf8)))
        #expect(reply["key"] as? String == Data(repeating: 7, count: 64).base64EncodedString())
        let changed = HostRelay(agent: StubAgent(unlockKey: .failure(.touchIDChanged)))
        let failed = json(await changed.handle(Data(#"{"type":"unlock-key","account":"a1"}"#.utf8)))
        #expect(failed["ok"] as? Bool == false)
        #expect(failed["error"] as? String == "touch-id-changed")
        let refused = HostRelay(agent: StubAgent(keepError: .cancelled))
        let key = Data(repeating: 1, count: 64).base64EncodedString()
        let keep = #"{"type":"keep-unlock-key","account":"a1","key":"\#(key)"}"#
        #expect(json(await refused.handle(Data(keep.utf8)))["error"] as? String == "cancelled")
    }

    @Test func forgetsUnlockKeys() async {
        let agent = StubAgent()
        let reply = json(
            await HostRelay(agent: agent).handle(Data(#"{"type":"forget-unlock-key","account":"a1"}"#.utf8)))
        #expect(reply["ok"] as? Bool == true)
        #expect(agent.reported.values == ["forget a1"])
    }

    @Test func rejectsBadUnlockKeyRequests() async {
        let agent = StubAgent()
        let relay = HostRelay(agent: agent)
        let short = Data(repeating: 1, count: 32).base64EncodedString()
        let long = Data(repeating: 1, count: 64).base64EncodedString()
        for request in [
            #"{"type":"keep-unlock-key","account":"a1","key":"\#(short)"}"#,
            #"{"type":"keep-unlock-key","account":"a1"}"#,
            #"{"type":"keep-unlock-key","account":"../a1","key":"\#(long)"}"#,
            #"{"type":"unlock-key"}"#,
            #"{"type":"unlock-key","account":"a/1"}"#,
            #"{"type":"forget-unlock-key","account":""}"#,
        ] {
            #expect(json(await relay.handle(Data(request.utf8)))["ok"] as? Bool == false)
        }
        #expect(agent.reported.values.isEmpty)
    }

    @Test func unlockKeyAccounts() {
        #expect(UnlockKey.isValid(account: "bitwarden-1a2b3c4d"))
        #expect(!UnlockKey.isValid(account: "bitwarden/1"))
        #expect(!UnlockKey.isValid(account: "bitwärden"))
        #expect(!UnlockKey.isValid(account: String(repeating: "a", count: 65)))
    }

    @Test func rejectsUnknownRequests() async {
        let relay = HostRelay(agent: StubAgent())
        #expect(json(await relay.handle(Data(#"{"type":"get-password"}"#.utf8)))["ok"] as? Bool == false)
        #expect(json(await relay.handle(Data("not json".utf8)))["ok"] as? Bool == false)
    }
}
