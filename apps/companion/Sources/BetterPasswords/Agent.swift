import AppKit
import CompanionCore
import Foundation
import Security

/// The background agent: launchd starts the app with --agent when the native host first connects.
/// It holds the app's Accessibility permission, so the browser never needs it.
enum Agent {
    static func run() -> Never {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        // browsers installed since setup are connected without anyone opening the app
        if Installation.isInApplications(Bundle.main.bundleURL, home: FileManager.default.homeDirectoryForCurrentUser) {
            BrowserLinks().connectNew(
                hostPath: Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/\(Identity.hostExecutableName)")
                    .path,
                support: support)
        }
        // Strongbox moved, or gone: its links follow
        StrongboxLink.recheck(support: support, checks: .live)
        let delegate = ListenerDelegate()
        let listener = NSXPCListener(machServiceName: Identity.agentService)
        listener.delegate = delegate
        listener.resume()
        IdleExit.shared.touch()
        // not dispatchMain(): it leaves the main thread, which Sparkle needs. The port keeps the loop running.
        RunLoop.main.add(Port(), forMode: .common)
        withExtendedLifetime((listener, delegate)) { RunLoop.main.run() }
        exit(0)
    }

    /// What the native host must satisfy. Release builds: signed by our team. Development builds
    /// (ad-hoc): the exact host binary built alongside this app, pinned by cdhash in Info.plist.
    static func clientRequirement() -> String? {
        if let team = CodeSigning.ownTeamID() {
            return CodeSigning.sameTeam(team, identifier: Identity.hostSigningID)
        }
        guard let cdhash = Bundle.main.object(forInfoDictionaryKey: Identity.hostCDHashKey) as? String else {
            return nil
        }
        return CodeSigning.pinned(identifier: Identity.hostSigningID, cdhash: cdhash)
    }
}

final class ListenerDelegate: NSObject, NSXPCListenerDelegate {
    private let requirement = Agent.clientRequirement()
    private let service = PairingCodeService()
    private let quiet = QuietCodeService()

    func listener(_: NSXPCListener, shouldAcceptNewConnection connection: NSXPCConnection) -> Bool {
        // fail closed: without a requirement we can't tell our host from anything else
        guard let requirement else { return false }
        connection.setCodeSigningRequirement(requirement)
        connection.exportedInterface = AgentInterface.make()
        connection.exportedObject = AgentSession(caller: connection.processIdentifier, service: service, quiet: quiet)
        connection.resume()
        IdleExit.shared.touch()
        return true
    }
}

/// One connection's view of the agent. The caller's PID comes from the XPC connection (the kernel),
/// never from the caller's own words.
final class AgentSession: NSObject, CompanionAgentProtocol, @unchecked Sendable {
    private let caller: pid_t
    private let service: PairingCodeService
    private let quiet: QuietCodeService

    init(caller: pid_t, service: PairingCodeService, quiet: QuietCodeService) {
        self.caller = caller
        self.service = service
        self.quiet = quiet
    }

    func status(reply: @escaping @Sendable (Bool) -> Void) {
        IdleExit.shared.touch()
        reply(AXIsProcessTrusted())
    }

    func myEmails(reply: @escaping @Sendable ([String]?, String?) -> Void) {
        IdleExit.shared.touch()
        // Any program can run our host binary, and so pass the XPC check. Only a browser can be
        // the parent of Apple's helper: anything else would read Contacts without permission.
        if case .failure(let error) = Processes.browser(behind: caller) { return reply(nil, error.rawValue) }
        switch ContactCard.myEmails() {
        case .success(let emails): reply(emails, nil)
        case .failure(let error): reply(nil, error.rawValue)
        }
    }

    func availableUpdate(reply: @escaping @Sendable (String?) -> Void) {
        IdleExit.shared.touch()
        reply(AppInfo.checksForUpdates ? AppInfo.availableUpdate : nil)
    }

    func reportHelper(blocked: Bool, reply: @escaping @Sendable (Bool) -> Void) {
        IdleExit.shared.touch()
        // The browser behind the host (CallerBrowser). Not Processes.browser(behind:): it needs a
        // running copy of Apple's helper, and in a blocked browser there is none. A program that
        // runs our host itself isn't a known browser, so it can't record anything.
        guard let browser = CallerBrowser.of(host: caller)?.browser else { return reply(false) }
        BrowserLinks().setBlocked(browser.name, blocked)
        reply(true)
    }

    func hideMyEmailStatus(reply: @escaping @Sendable (Bool) -> Void) {
        waiting {
            await HideMyEmailService.shared.isAvailable()
        } reply: {
            reply($0)
        }
    }

    func createHideMyEmail(hostname: String, reply: @escaping @Sendable (String?, String?) -> Void) {
        let caller = caller
        waiting {
            await HideMyEmailService.shared.create(hostname: hostname, caller: caller)
        } reply: { result in
            switch result {
            case .success(let address): reply(address, nil)
            case .failure(let error): reply(nil, error.rawValue)
            }
        }
    }

    func unlockKeysStatus(reply: @escaping @Sendable (Bool, Bool) -> Void) {
        IdleExit.shared.touch()
        reply(UserPresence.fingerprintAvailable, UnlockKeyService.browser(behind: caller) != nil)
    }

    func userCheck(reply: @escaping @Sendable (String) -> Void) {
        IdleExit.shared.touch()
        reply(UserPresence.check.rawValue)
    }

    func keepUnlockKey(
        account: String, key: Data, macPassword: Bool, reply: @escaping @Sendable (String?) -> Void
    ) {
        let caller = caller
        waiting {
            await UnlockKeyService.keep(
                key, account: account, macPassword: macPassword, caller: caller)?.rawValue
        } reply: {
            reply($0)
        }
    }

    func readUnlockKey(account: String, reply: @escaping @Sendable (Data?, String?) -> Void) {
        let caller = caller
        waiting {
            await UnlockKeyService.read(account: account, caller: caller)
        } reply: { result in
            switch result {
            case .success(let key): reply(key, nil)
            case .failure(let error): reply(nil, error.rawValue)
            }
        }
    }

    func forgetUnlockKey(account: String, reply: @escaping @Sendable (Bool) -> Void) {
        IdleExit.shared.touch()
        reply(UnlockKeyService.forget(account: account, caller: caller))
    }

    /// Runs a request that may wait for the user (Touch ID, Apple's sheet): the agent stays up until it's answered.
    private func waiting<T: Sendable>(
        _ work: @escaping @Sendable () async -> T, reply: @escaping @Sendable (T) -> Void
    ) {
        IdleExit.shared.begin()
        Task {
            reply(await work())
            IdleExit.shared.end()
        }
    }

    func watchPairingCode(reply: @escaping @Sendable (String?) -> Void) {
        let (caller, quiet) = (caller, quiet)
        waiting {
            await quiet.start(for: caller)?.rawValue
        } reply: {
            reply($0)
        }
    }

    func readWatchedPairingCode(reply: @escaping @Sendable (String?, String?) -> Void) {
        let (caller, quiet) = (caller, quiet)
        waiting {
            await quiet.code(for: caller)
        } reply: { result in
            switch result {
            case .success(let code): reply(code, nil)
            case .failure(let error): reply(nil, error.rawValue)
            }
        }
    }

    func readPairingCode(reply: @escaping @Sendable (String?, String?) -> Void) {
        IdleExit.shared.begin()
        let caller = caller
        let service = service
        Task {
            switch await service.read(for: caller) {
            case .success(let code): reply(code, nil)
            case .failure(let error): reply(nil, error.rawValue)
            }
            IdleExit.shared.end()
        }
    }
}

/// Reads the code for one browser at a time.
actor PairingCodeService {
    private var busy = false

    func read(for caller: pid_t) async -> Result<String, CompanionError> {
        guard !busy else { return .failure(.busy) }
        busy = true
        defer { busy = false }

        // The native host is a child of the browser, and so is the browser's copy of Apple's helper.
        let browser: pid_t
        switch Processes.browser(behind: caller) {
        case .success(let pid): browser = pid
        case .failure(let error): return .failure(error)
        }
        guard AXIsProcessTrusted() else { return .failure(.needsAccessibility) }

        let browserName = NSRunningApplication(processIdentifier: browser)?.localizedName ?? "your browser"
        guard await UserPresence.confirm(reason: "enter the 6-digit code in \(browserName)") else {
            return .failure(.cancelled)
        }

        // The code window can take a moment to appear after the extension asks for it. Look up the
        // helpers again each time: they must still be Apple's, and still the browser's children.
        for _ in 0..<25 {
            let texts = Processes.appleHelpers(launchedBy: browser).flatMap(WindowReader.texts(of:))
            if let code = PairingCode.find(in: texts) { return .success(code) }
            try? await Task.sleep(for: .milliseconds(200))
        }
        return .failure(.noCode)
    }
}

/// Keys that unlock the extension's accounts (Bitwarden) with Touch ID, or the Mac's password if they chose that. Unlike the pairing code,
/// these don't involve Apple's helper, which needn't run for them. The browser asking is the one
/// behind the native host (CallerBrowser): it must be a browser we know, signed as that browser. A
/// program that runs our host itself is the host's parent instead, and isn't.
enum UnlockKeyService {
    struct Caller {
        let name: String
        let bundleID: String
    }

    static func browser(behind host: pid_t) -> Caller? {
        guard let caller = CallerBrowser.of(host: host), let bundleID = caller.bundleID,
            Processes.process(caller.pid, satisfies: #"anchor apple generic and identifier "\#(bundleID)""#)
        else { return nil }
        return Caller(name: caller.browser.name, bundleID: bundleID)
    }

    static func keep(
        _ key: Data, account: String, macPassword: Bool, caller host: pid_t
    ) async -> CompanionError? {
        guard key.count == UnlockKey.length, UnlockKey.isValid(account: account) else { return .untrustedCaller }
        guard let browser = browser(behind: host) else { return .untrustedCaller }
        let asked: Result<Data, CompanionError>
        if macPassword {
            asked = await UserPresence.fingerprintOrPassword(
                reason: "let your Mac's password unlock Bitwarden in \(browser.name)", cancelTitle: "Cancel"
            ).map { UnlockKeys.Item.macPassword }
        } else {
            asked = await UserPresence.fingerprint(
                reason: "turn on Touch ID unlock for Bitwarden in \(browser.name)", cancelTitle: "Cancel")
        }
        switch asked {
        case .success(let fingerprints):
            let name = UnlockKeys.name(browser: browser.bundleID, account: account)
            let status = UnlockKeys.keep(.init(key: key, fingerprints: fingerprints), as: name)
            guard status == errSecSuccess else {
                NSLog("Better Passwords: couldn't keep an unlock key (OSStatus %d)", status)
                return .keychain
            }
            return nil
        case .failure(let error):
            return error
        }
    }

    static func read(account: String, caller host: pid_t) async -> Result<Data, CompanionError> {
        guard UnlockKey.isValid(account: account) else { return .failure(.untrustedCaller) }
        guard let browser = browser(behind: host) else { return .failure(.untrustedCaller) }
        let name = UnlockKeys.name(browser: browser.bundleID, account: account)
        // nothing to ask for
        guard let item = UnlockKeys.find(name) else { return .failure(.noUnlockKey) }
        let reason = "unlock Bitwarden in \(browser.name)"
        // "Use Password" would read as the Mac's, next to a box asking for that
        let cancel = "Use Master Password"
        if item.takesMacPassword {
            return await UserPresence.fingerprintOrPassword(reason: reason, cancelTitle: cancel).map { item.key }
        }
        switch await UserPresence.fingerprint(reason: reason, cancelTitle: cancel) {
        case .success(let fingerprints):
            guard fingerprints == item.fingerprints else {
                UnlockKeys.forget(name)
                return .failure(.touchIDChanged)
            }
            return .success(item.key)
        case .failure(let error):
            return .failure(error)
        }
    }

    static func forget(account: String, caller host: pid_t) -> Bool {
        guard UnlockKey.isValid(account: account), let browser = browser(behind: host) else { return false }
        UnlockKeys.forget(UnlockKeys.name(browser: browser.bundleID, account: account))
        return true
    }
}

/// launchd starts the agent on demand, so it quits after a quiet minute, never while a request
/// (which may be waiting for Touch ID) is in progress. Before that, once a day, it updates the app.
final class IdleExit: @unchecked Sendable {
    static let shared = IdleExit()
    private let queue = DispatchQueue(label: "idle-exit")
    private var generation = 0
    private var active = 0
    private var quietTime: TimeInterval = 60

    func touch() {
        queue.async { self.schedule() }
    }

    func begin() {
        queue.async {
            self.active += 1
            self.generation += 1
        }
    }

    func end() {
        queue.async {
            self.active -= 1
            self.schedule()
        }
    }

    /// The app was replaced: quit once nothing is in progress, so the next request gets the new version.
    private func endUpdate(installed: Bool) {
        queue.async {
            if installed { self.quietTime = 0 }
            self.active -= 1
            self.schedule()
        }
    }

    private func schedule() {
        generation += 1
        let mine = generation
        queue.asyncAfter(deadline: .now() + quietTime) {
            guard self.generation == mine && self.active == 0 else { return }
            guard BackgroundUpdate.isDue else { exit(0) }
            self.active += 1
            Task { @MainActor in
                BackgroundUpdate.shared.run { self.endUpdate(installed: $0) }
            }
        }
    }
}
