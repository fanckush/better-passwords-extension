import Foundation
import Testing

@testable import CompanionCore

@Suite struct ChildProcessTests {
    private func shell(_ script: String) -> ChildProcess {
        ChildProcess(URL(fileURLWithPath: "/bin/sh"), ["-c", script])
    }

    @Test func returnsWhatItWroteAndHowItEnded() async {
        let (output, status) = await shell("echo hello; exit 3").run(for: .seconds(10), whileAlive: [])
        #expect(String(decoding: output, as: UTF8.self) == "hello\n")
        #expect(status == 3)
    }

    @Test func isEndedWhenTimeRunsOut() async {
        let start = ContinuousClock.now
        let (_, status) = await shell("exec sleep 30").run(for: .milliseconds(200), whileAlive: [])
        #expect(status == nil)
        #expect(ContinuousClock.now - start < .seconds(10))
    }

    @Test func isEndedWhenAProcessItsForIsGone() async throws {
        let browser = Process()
        browser.executableURL = URL(fileURLWithPath: "/bin/sleep")
        browser.arguments = ["0.3"]
        try browser.run()
        let start = ContinuousClock.now
        let (_, status) = await shell("exec sleep 30").run(
            for: .seconds(20), whileAlive: [browser.processIdentifier])
        #expect(status == nil)
        #expect(ContinuousClock.now - start < .seconds(10))
    }

    @Test func saysWhenItCouldntStart() async {
        let missing = ChildProcess(URL(fileURLWithPath: "/nowhere/at/all"), [])
        #expect(await missing.run(for: .seconds(1), whileAlive: []).status == -1)
        #expect(await ChildProcess(nil, []).run(for: .seconds(1), whileAlive: []).status == -1)
    }
}
