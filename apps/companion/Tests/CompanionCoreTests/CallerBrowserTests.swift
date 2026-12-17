import Foundation
import Testing

@testable import CompanionCore

/// A made-up process table: pid → (parent, bundle ID, team).
private struct Table {
    struct Row {
        var parent: pid_t
        var bundleID: String?
        var team: String?
    }
    var rows: [pid_t: Row]

    var lookup: CallerBrowser.Lookup {
        let rows = rows
        return CallerBrowser.Lookup(
            parent: { rows[$0]?.parent },
            app: { pid in rows[pid].flatMap { $0.bundleID == nil ? nil : ($0.bundleID, nil) } },
            team: { rows[$0]?.team })
    }
}

private let yabTeam = "25UG4QYN9F"
private let host: pid_t = 900

@Suite struct CallerBrowserTests {
    @Test func aBrowserThatStartsTheHostItselfIsTheCaller() {
        // Chrome: the host's parent is the browser
        let table = Table(rows: [
            host: .init(parent: 100),
            100: .init(parent: 1, bundleID: "com.google.Chrome", team: "EQHXZ8M8AV"),
        ])
        let caller = CallerBrowser.of(host: host, lookup: table.lookup)
        #expect(caller?.pid == 100)
        #expect(caller?.browser.name == "Google Chrome")
    }

    @Test func aBrowsersOwnHelperCountsAsTheBrowser() {
        // Yab, as it runs: yab starts YabCore (its extensions), which starts the host
        let table = Table(rows: [
            host: .init(parent: 200),
            200: .init(parent: 100, bundleID: "dev.serafim.fast.core", team: yabTeam),
            100: .init(parent: 1, bundleID: "dev.serafim.fast", team: yabTeam),
        ])
        let caller = CallerBrowser.of(host: host, lookup: table.lookup)
        #expect(caller?.pid == 100)
        #expect(caller?.bundleID == "dev.serafim.fast")
        #expect(caller?.browser.name == "Yab")
    }

    @Test func aProgramFromAnotherDeveloperIsNotTheBrowsersHelper() {
        // something else a browser started (another team's app) runs our host: it isn't vouched for
        let table = Table(rows: [
            host: .init(parent: 200),
            200: .init(parent: 100, bundleID: "com.example.other", team: "ABCDE12345"),
            100: .init(parent: 1, bundleID: "dev.serafim.fast", team: yabTeam),
        ])
        #expect(CallerBrowser.of(host: host, lookup: table.lookup) == nil)
    }

    @Test func unsignedCodeIsNeverTheBrowsersHelper() {
        // no team on either side: nil == nil must not count as the same developer
        let unsignedBoth = Table(rows: [
            host: .init(parent: 200),
            200: .init(parent: 100, bundleID: "dev.serafim.fast.core"),
            100: .init(parent: 1, bundleID: "dev.serafim.fast"),
        ])
        #expect(CallerBrowser.of(host: host, lookup: unsignedBoth.lookup) == nil)
        let unsignedHelper = Table(rows: [
            host: .init(parent: 200),
            200: .init(parent: 100, bundleID: "dev.serafim.fast.core"),
            100: .init(parent: 1, bundleID: "dev.serafim.fast", team: yabTeam),
        ])
        #expect(CallerBrowser.of(host: host, lookup: unsignedHelper.lookup) == nil)
    }

    @Test func aShellOrScriptRunningTheHostIsRefused() {
        // Terminal → zsh → our host: zsh isn't an app, Terminal isn't a browser
        let table = Table(rows: [
            host: .init(parent: 300),
            300: .init(parent: 200),
            200: .init(parent: 1, bundleID: "com.apple.Terminal", team: nil),
        ])
        #expect(CallerBrowser.of(host: host, lookup: table.lookup) == nil)
    }

    @Test func onlyOneStepUp() {
        // a browser two steps up doesn't count, even signed by the same team all the way
        let table = Table(rows: [
            host: .init(parent: 300),
            300: .init(parent: 200, bundleID: "dev.serafim.fast.helper", team: yabTeam),
            200: .init(parent: 100, bundleID: "dev.serafim.fast.core", team: yabTeam),
            100: .init(parent: 1, bundleID: "dev.serafim.fast", team: yabTeam),
        ])
        #expect(CallerBrowser.of(host: host, lookup: table.lookup) == nil)
    }

    @Test func launchdIsNoBrowser() {
        let orphan = Table(rows: [host: .init(parent: 1)])
        #expect(CallerBrowser.of(host: host, lookup: orphan.lookup) == nil)
        let helperOfLaunchd = Table(rows: [
            host: .init(parent: 200),
            200: .init(parent: 1, bundleID: "dev.serafim.fast.core", team: yabTeam),
        ])
        #expect(CallerBrowser.of(host: host, lookup: helperOfLaunchd.lookup) == nil)
    }

    @Test func readsTheTeamOfRunningCode() {
        // Apple's own tools are Apple-anchored but carry no team; this test runner may be ad hoc
        let sleeper = Process()
        sleeper.executableURL = URL(fileURLWithPath: "/bin/sleep")
        sleeper.arguments = ["5"]
        try? sleeper.run()
        defer { sleeper.terminate() }
        #expect(CodeSigning.teamID(ofRunning: sleeper.processIdentifier) == nil)
        #expect(CodeSigning.teamID(ofRunning: 999_999) == nil)
    }

    @Test func thisTestRunnerIsNoBrowser() {
        #expect(CallerBrowser.of(host: getpid()) == nil)
    }
}
