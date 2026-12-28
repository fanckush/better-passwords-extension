import Foundation

/// The native host's connection to the agent over XPC.
public final class XPCAgentClient: HostRelay.Agent, @unchecked Sendable {
    /// Quick questions give up soon, so a broken agent can't hold the extension's menu up.
    static let quick: Duration = .seconds(3)
    /// Touch ID waits for the user, so allow plenty of time.
    static let touchID: Duration = .seconds(90)
    /// The agent watches for ten seconds, and says so.
    static let watch: Duration = .seconds(12)
    /// Apple's Hide My Email sheet: the agent closes it after five minutes, and says so.
    static let sheet: Duration = .seconds(310)

    public init() {}

    /// The agent must be our own app. Release builds check the team; ad-hoc development builds can
    /// only check the identifier, because the app is signed after the host.
    static func agentRequirement() -> String {
        if let team = CodeSigning.ownTeamID() {
            return CodeSigning.sameTeam(team, identifier: Identity.appBundleID)
        }
        return #"identifier "\#(Identity.appBundleID)""#
    }

    typealias Finish<T> = @Sendable (Result<T, CompanionError>) -> Void

    private func withAgent<T: Sendable>(
        timeout: Duration,
        _ body: @escaping @Sendable (CompanionAgentProtocol, @escaping Finish<T>) -> Void
    ) async -> Result<T, CompanionError> {
        let connection = NSXPCConnection(machServiceName: Identity.agentService, options: [])
        connection.remoteObjectInterface = AgentInterface.make()
        connection.setCodeSigningRequirement(Self.agentRequirement())
        connection.resume()
        defer { connection.invalidate() }

        let once = Once<Result<T, CompanionError>>()
        return await withCheckedContinuation { continuation in
            let finish: Finish<T> = { result in
                if once.claim(result) { continuation.resume(returning: result) }
            }
            let proxy = connection.remoteObjectProxyWithErrorHandler { _ in finish(.failure(.agentUnavailable)) }
            guard let agent = proxy as? CompanionAgentProtocol else { return finish(.failure(.agentUnavailable)) }
            body(agent, finish)
            Task {
                try? await Task.sleep(for: timeout)
                finish(.failure(.agentUnavailable))
            }
        }
    }

    public func status() async -> Result<Bool, CompanionError> {
        await withAgent(timeout: Self.quick) { agent, finish in
            agent.status { trusted in finish(.success(trusted)) }
        }
    }

    public func myEmails() async -> Result<[String], CompanionError> {
        await withAgent(timeout: Self.quick) { agent, finish in
            agent.myEmails { emails, error in
                if let emails {
                    finish(.success(emails))
                } else {
                    finish(.failure(error.flatMap(CompanionError.init(rawValue:)) ?? .needsContacts))
                }
            }
        }
    }

    /// An agent from before this question (still running during an update) doesn't answer it: no update then.
    public func availableUpdate() async -> String? {
        let result: Result<String?, CompanionError> = await withAgent(timeout: Self.quick) { agent, finish in
            agent.availableUpdate { version in finish(.success(version)) }
        }
        return (try? result.get()) ?? nil
    }

    /// An agent from before this question doesn't answer it: nothing is recorded then.
    public func reportHelper(blocked: Bool) async -> Bool {
        let result: Result<Bool, CompanionError> = await withAgent(timeout: Self.quick) { agent, finish in
            agent.reportHelper(blocked: blocked) { recorded in finish(.success(recorded)) }
        }
        return (try? result.get()) ?? false
    }

    /// An agent from before this question doesn't answer it: no unlock keys then.
    public func unlockKeysStatus() async -> UnlockKeysStatus {
        let result: Result<UnlockKeysStatus, CompanionError> = await withAgent(timeout: Self.quick) { agent, finish in
            agent.unlockKeysStatus { biometrics, browser in
                finish(.success(UnlockKeysStatus(biometrics: biometrics, browserSupported: browser)))
            }
        }
        return (try? result.get()) ?? UnlockKeysStatus(biometrics: false, browserSupported: false)
    }

    /// An agent from before this question doesn't answer it.
    public func userCheck() async -> UserCheck? {
        let result: Result<UserCheck?, CompanionError> = await withAgent(timeout: Self.quick) { agent, finish in
            agent.userCheck { check in finish(.success(UserCheck(rawValue: check))) }
        }
        return (try? result.get()) ?? nil
    }

    public func keepUnlockKey(account: String, key: Data, macPassword: Bool) async -> CompanionError? {
        let result: Result<Void, CompanionError> = await withAgent(timeout: Self.touchID) { agent, finish in
            agent.keepUnlockKey(account: account, key: key, macPassword: macPassword) { error in
                finish(error.map { .failure(CompanionError(rawValue: $0) ?? .cancelled) } ?? .success(()))
            }
        }
        if case .failure(let error) = result { return error }
        return nil
    }

    public func readUnlockKey(account: String) async -> Result<Data, CompanionError> {
        await withAgent(timeout: Self.touchID) { agent, finish in
            agent.readUnlockKey(account: account) { key, error in
                if let key {
                    finish(.success(key))
                } else {
                    finish(.failure(error.flatMap(CompanionError.init(rawValue:)) ?? .noUnlockKey))
                }
            }
        }
    }

    public func forgetUnlockKey(account: String) async -> Bool {
        let result: Result<Bool, CompanionError> = await withAgent(timeout: Self.quick) { agent, finish in
            agent.forgetUnlockKey(account: account) { forgotten in finish(.success(forgotten)) }
        }
        return (try? result.get()) ?? false
    }

    /// An agent from before this question doesn't answer it: no sheet then.
    public func hideMyEmailStatus() async -> Bool {
        let result: Result<Bool, CompanionError> = await withAgent(timeout: Self.quick) { agent, finish in
            agent.hideMyEmailStatus { available in finish(.success(available)) }
        }
        return (try? result.get()) ?? false
    }

    public func createHideMyEmail(hostname: String) async -> Result<String, CompanionError> {
        await withAgent(timeout: Self.sheet) { agent, finish in
            agent.createHideMyEmail(hostname: hostname) { address, error in
                if let address {
                    finish(.success(address))
                } else {
                    finish(.failure(error.flatMap(CompanionError.init(rawValue:)) ?? .hideMyEmail))
                }
            }
        }
    }

    /// An agent from before this doesn't answer it: the extension asks the user then.
    public func watchPairingCode() async -> CompanionError? {
        let result: Result<Void, CompanionError> = await withAgent(timeout: Self.quick) { agent, finish in
            agent.watchPairingCode { error in
                finish(error.map { .failure(CompanionError(rawValue: $0) ?? .noCode) } ?? .success(()))
            }
        }
        if case .failure(let error) = result { return error }
        return nil
    }

    public func readWatchedPairingCode() async -> Result<String, CompanionError> {
        await withAgent(timeout: Self.watch) { agent, finish in
            agent.readWatchedPairingCode { code, error in
                if let code {
                    finish(.success(code))
                } else {
                    finish(.failure(error.flatMap(CompanionError.init(rawValue:)) ?? .noCode))
                }
            }
        }
    }

    public func readPairingCode() async -> Result<String, CompanionError> {
        await withAgent(timeout: Self.touchID) { agent, finish in
            agent.readPairingCode { code, error in
                if let code {
                    finish(.success(code))
                } else {
                    finish(.failure(error.flatMap(CompanionError.init(rawValue:)) ?? .noCode))
                }
            }
        }
    }
}

/// Lets exactly one of several racing callbacks win.
final class Once<T>: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false

    func claim(_: T) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if done { return false }
        done = true
        return true
    }
}
