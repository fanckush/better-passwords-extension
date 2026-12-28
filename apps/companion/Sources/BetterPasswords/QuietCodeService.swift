import ApplicationServices
import CompanionCore
import Foundation

/// Reads the code without asking the user, and hides Apple's window as it appears. That's for a Mac
/// where macOS asks at every fill: connecting shows no password there (docs/companion.md).
///
/// It watches before the extension has the code shown: started afterwards, the window would be up for
/// as long as our host takes to launch.
actor QuietCodeService {
    private static let lasts: Duration = .seconds(10)
    /// Between looks. Reading the windows takes about as long.
    private static let pause: Duration = .milliseconds(4)

    private var watch: (browser: pid_t, code: Task<String?, Never>)?

    func start(for caller: pid_t) -> CompanionError? {
        let browser: pid_t
        switch Self.browser(behind: caller) {
        case .success(let pid): browser = pid
        case .failure(let error): return error
        }
        guard AXIsProcessTrusted() else { return .needsAccessibility }
        if let watch {
            // another browser's: it's over in a moment
            guard watch.browser == browser else { return .busy }
            watch.code.cancel()
        }
        // a code already on screen (asked for earlier) is about to be replaced
        let old = PairingCode.find(in: Processes.appleHelpers(launchedBy: browser).flatMap(WindowReader.texts(of:)))
        IdleExit.shared.begin()
        watch = (
            browser,
            Task.detached(priority: .userInitiated) {
                defer { IdleExit.shared.end() }
                return await Self.find(in: browser, except: old)
            }
        )
        return nil
    }

    func code(for caller: pid_t) async -> Result<String, CompanionError> {
        switch Self.browser(behind: caller) {
        case .failure(let error): return .failure(error)
        case .success(let browser):
            guard let watch, watch.browser == browser else { return .failure(.noCode) }
            let code = await watch.code.value
            // given once
            if self.watch?.code == watch.code { self.watch = nil }
            return code.map { .success($0) } ?? .failure(.noCode)
        }
    }

    /// The process that launched Apple's helper, for a browser we know, signed as that browser: as
    /// strict as for unlock keys, since here the user isn't asked.
    private static func browser(behind host: pid_t) -> Result<pid_t, CompanionError> {
        guard UnlockKeyService.browser(behind: host) != nil else { return .failure(.untrustedCaller) }
        return Processes.browser(behind: host)
    }

    private static func find(in browser: pid_t, except old: String?) async -> String? {
        let end = ContinuousClock.now + lasts
        // each one's signature is checked when it's first seen, and again before its code is used
        var helpers = Set<pid_t>()
        var others = Set<pid_t>()
        var found: String?
        while found == nil, !Task.isCancelled, ContinuousClock.now < end {
            for pid in Processes.children(of: browser) where !helpers.contains(pid) && !others.contains(pid) {
                if Processes.isAppleHelper(pid) { helpers.insert(pid) } else { others.insert(pid) }
            }
            for pid in helpers where WindowReader.hasWindows(pid) {
                WindowReader.setHidden(pid, true)
                let code = PairingCode.find(in: WindowReader.texts(of: pid))
                if let code, code != old, Processes.appleHelpers(launchedBy: browser).contains(pid) { found = code }
            }
            if found == nil { try? await Task.sleep(for: pause) }
        }
        // a watch that replaced this one goes on hiding
        if !Task.isCancelled { showAgain(helpers, soon: found == nil) }
        return found
    }

    /// A helper left hidden would hide the next code too, one meant to be typed. Paired, its window
    /// closes by itself; otherwise it comes back.
    private static func showAgain(_ helpers: Set<pid_t>, soon: Bool) {
        IdleExit.shared.begin()
        Task.detached {
            defer { IdleExit.shared.end() }
            for _ in 0..<(soon ? 0 : 40) where helpers.contains(where: WindowReader.hasWindows) {
                try? await Task.sleep(for: .milliseconds(50))
            }
            for pid in helpers where Processes.isAppleHelper(pid) { WindowReader.setHidden(pid, false) }
        }
    }
}
