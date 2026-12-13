import Foundation

/// Runs a program until it ends or is ended. The agent runs its own executable so, in another role.
public struct ChildProcess: Sendable {
    private let executable: URL?
    private let arguments: [String]

    public init(_ executable: URL?, _ arguments: [String]) {
        self.executable = executable
        self.arguments = arguments
    }

    /// Runs it and returns what it wrote. Ended early, with no status, after `limit` or when one of
    /// the `processes` is gone.
    public func run(for limit: Duration, whileAlive processes: [pid_t]) async -> (output: Data, status: Int32?) {
        // Foundation raises, rather than throws, without one
        guard let executable else { return (Data(), -1) }
        let process = Process()
        process.executableURL = executable
        process.arguments = arguments
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = FileHandle.nullDevice
        process.standardInput = FileHandle.nullDevice
        guard (try? process.run()) != nil else { return (Data(), -1) }

        let pid = process.processIdentifier
        let ended = Flag()
        let end: @Sendable () -> Void = {
            if ended.raise() { kill(pid, SIGKILL) }
        }
        let watches = processes.map { watched in
            let source = DispatchSource.makeProcessSource(identifier: watched, eventMask: .exit, queue: .global())
            source.setEventHandler(handler: end)
            source.resume()
            // gone before it was watched
            if kill(watched, 0) != 0 { end() }
            return source
        }
        let timer = Task {
            try await Task.sleep(for: limit)
            end()
        }
        let reading = pipe.fileHandleForReading
        let output = await withCheckedContinuation { continuation in
            DispatchQueue.global().async { continuation.resume(returning: reading.readDataToEndOfFile()) }
        }
        process.waitUntilExit()
        timer.cancel()
        for watch in watches { watch.cancel() }
        // raised now so a late watch can't signal a process ID that's someone else's by then
        return (output, ended.raise() ? process.terminationStatus : nil)
    }
}

/// Raised once: `raise()` is true for the first caller only.
private final class Flag: @unchecked Sendable {
    private let lock = NSLock()
    private var raised = false

    func raise() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if raised { return false }
        raised = true
        return true
    }
}
