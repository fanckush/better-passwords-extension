import Foundation

/// The native host's logic, separate from stdin/stdout and XPC so it can be tested.
public struct HostRelay: Sendable {
    /// Talks to the agent. Real hosts use XPC; tests use a stub.
    public protocol Agent: Sendable {
        func status() async -> Result<Bool, CompanionError>
        func readPairingCode() async -> Result<String, CompanionError>
        func watchPairingCode() async -> CompanionError?
        func readWatchedPairingCode() async -> Result<String, CompanionError>
        func myEmails() async -> Result<[String], CompanionError>
        func availableUpdate() async -> String?
        func reportHelper(blocked: Bool) async -> Bool
        func unlockKeysStatus() async -> UnlockKeysStatus
        func userCheck() async -> UserCheck?
        func keepUnlockKey(account: String, key: Data, macPassword: Bool) async -> CompanionError?
        func readUnlockKey(account: String) async -> Result<Data, CompanionError>
        func forgetUnlockKey(account: String) async -> Bool
        func hideMyEmailStatus() async -> Bool
        func createHideMyEmail(hostname: String) async -> Result<String, CompanionError>
    }

    let agent: any Agent
    let appVersion: String?
    let openApp: @Sendable () -> Bool
    let linkStrongbox: @Sendable () -> Result<StrongboxLink.State, CompanionError>

    /// `appVersion` is the version of the app the host is part of. `openApp` brings the app's window
    /// up, and `linkStrongbox` links Strongbox for the browser that started the host: neither
    /// involves the agent, so they work before Touch ID or emails are turned on.
    public init(
        agent: any Agent, appVersion: String? = nil, openApp: @escaping @Sendable () -> Bool = { false },
        linkStrongbox: @escaping @Sendable () -> Result<StrongboxLink.State, CompanionError> = {
            .failure(.untrustedCaller)
        }
    ) {
        self.agent = agent
        self.appVersion = appVersion
        self.openApp = openApp
        self.linkStrongbox = linkStrongbox
    }

    public func handle(_ data: Data) async -> HostResponse {
        guard let request = try? JSONDecoder().decode(HostRequest.self, from: data) else {
            return HostResponse(ok: false, message: "unknown request")
        }
        switch request.type {
        case .hello:
            switch await agent.status() {
            case .success(let trusted):
                async let update = agent.availableUpdate()
                async let keysStatus = agent.unlockKeysStatus()
                async let check = agent.userCheck()
                async let hideMyEmail = agent.hideMyEmailStatus()
                var response = HostResponse(ok: true, app: appVersion, update: await update, accessibility: trusted)
                response.hideMyEmail = await hideMyEmail
                let keys = await keysStatus
                response.biometrics = keys.biometrics
                response.browserSupported = keys.browserSupported
                response.userCheck = await check
                return response
            case .failure(let error):
                return .failure(error)
            }
        case .readCode:
            let quiet = request.quiet ?? false
            switch quiet ? await agent.readWatchedPairingCode() : await agent.readPairingCode() {
            case .success(let code):
                return HostResponse(ok: true, code: code)
            case .failure(let error):
                return .failure(error)
            }
        case .watchCode:
            if let error = await agent.watchPairingCode() { return .failure(error) }
            return HostResponse(ok: true)
        case .openApp:
            return HostResponse(ok: openApp())
        case .helperStatus:
            guard let blocked = request.blocked else {
                return HostResponse(ok: false, message: "say whether it's blocked")
            }
            return HostResponse(ok: await agent.reportHelper(blocked: blocked))
        case .keepUnlockKey:
            guard let account = request.account, UnlockKey.isValid(account: account),
                let key = request.key.flatMap(UnlockKey.decode)
            else { return HostResponse(ok: false, message: "say which account, and send a key") }
            let macPassword = request.macPassword ?? false
            if let error = await agent.keepUnlockKey(account: account, key: key, macPassword: macPassword) {
                return .failure(error)
            }
            return HostResponse(ok: true)
        case .unlockKey:
            guard let account = request.account, UnlockKey.isValid(account: account) else {
                return HostResponse(ok: false, message: "say which account")
            }
            switch await agent.readUnlockKey(account: account) {
            case .success(let key):
                var response = HostResponse(ok: true)
                response.key = key.base64EncodedString()
                return response
            case .failure(let error):
                return .failure(error)
            }
        case .forgetUnlockKey:
            guard let account = request.account, UnlockKey.isValid(account: account) else {
                return HostResponse(ok: false, message: "say which account")
            }
            return HostResponse(ok: await agent.forgetUnlockKey(account: account))
        case .linkStrongbox:
            switch linkStrongbox() {
            case .success(let state):
                var response = HostResponse(ok: true)
                response.strongbox = state
                return response
            case .failure(let error):
                return .failure(error)
            }
        case .createHideMyEmail:
            guard let hostname = request.hostname, HideMyEmail.isHostname(hostname) else {
                return HostResponse(ok: false, message: "say which site")
            }
            switch await agent.createHideMyEmail(hostname: hostname) {
            case .success(let address):
                var response = HostResponse(ok: true)
                response.address = address
                return response
            case .failure(let error):
                return .failure(error)
            }
        case .myEmails:
            switch await agent.myEmails() {
            case .success(let emails):
                return HostResponse(ok: true, emails: emails)
            case .failure(let error):
                return .failure(error)
            }
        }
    }

    public static func encode(_ response: HostResponse) -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return (try? encoder.encode(response)) ?? Data(#"{"ok":false}"#.utf8)
    }
}
