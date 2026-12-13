import CompanionCore
import Foundation

/// The agent's side of Apple's Hide My Email sheet: one at a time, each in a process of its own
/// (see HideMyEmailSheet). The browser asking must be one we know, signed as that browser, as for
/// unlock keys: a program that runs our host itself isn't.
actor HideMyEmailService {
    static let shared = HideMyEmailService()

    /// How long the sheet waits for the user.
    static let patience: Duration = .seconds(300)
    /// The check takes a tenth of a second; a stuck one mustn't hold the extension's menu up.
    private static let checkPatience: Duration = .seconds(2)

    private var busy = false
    private var available: Bool?

    /// Whether this Mac can show it: Apple's classes are there, and an iCloud account. Looked up once
    /// per run of the agent, which quits after a quiet minute, if the answer is yes.
    func isAvailable() async -> Bool {
        if let available { return available }
        let check = ChildProcess(Bundle.main.executableURL, [HideMyEmailSheet.checkFlag])
        let yes = await check.run(for: Self.checkPatience, whileAlive: []).status == 0
        if yes { available = true }
        return yes
    }

    func create(hostname: String, caller host: pid_t) async -> Result<String, CompanionError> {
        guard HideMyEmail.isHostname(hostname) else { return .failure(.hideMyEmail) }
        guard UnlockKeyService.browser(behind: host) != nil, let browser = Processes.parent(of: host) else {
            return .failure(.untrustedCaller)
        }
        guard !busy else { return .failure(.busy) }
        busy = true
        defer { busy = false }
        let sheet = ChildProcess(Bundle.main.executableURL, [HideMyEmailSheet.showFlag, hostname])
        let (output, status) = await sheet.run(for: Self.patience, whileAlive: [browser, host])
        // ended by us: nobody answered it, or nobody is waiting any more
        if status == nil { return .failure(.cancelled) }
        return HideMyEmail.Outcome.read(output)
    }
}
