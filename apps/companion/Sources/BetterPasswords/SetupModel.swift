import AppKit
import ApplicationServices
import CompanionCore
import Foundation
import Observation
import ServiceManagement

/// What the companion has set up: browsers, the agent and its two permissions.
@MainActor
@Observable
final class SetupModel {
    private(set) var connectedBrowsers: [Browser] = []
    private(set) var installedBrowsers: [Browser] = []
    /// Browsers the user disconnected, and browsers macOS blocks (see `BrowserLinks`).
    private(set) var disconnectedBrowsers: Set<String> = []
    private(set) var blockedBrowsers: Set<String> = []
    /// What opening the app from a browser did, shown at the top of the window.
    private(set) var banner: Banner?
    /// The user has connected browsers before.
    private(set) var wasSetUp = false
    private(set) var agentStatus: SMAppService.Status = .notRegistered
    private(set) var accessibilityTrusted = false
    /// How this Mac checks it's the user, which changes as a lid closes or a keyboard connects.
    private(set) var userCheck: UserCheck = UserPresence.check
    var words: UnlockWords { UnlockWords(check: SetupView.startCheck ?? userCheck) }
    /// macOS 27.3+: what's about to happen in System Settings, before it opens.
    var showsAccessIntro = false
    private(set) var contactsAllowed = false
    private(set) var contactsDenied = false
    /// A newer version the agent found and couldn't install.
    private(set) var availableUpdate: String?
    /// Strongbox is on this Mac: the overview says where to add it.
    private(set) var strongboxInstalled = false
    private(set) var lastError: String?

    private let agent = SMAppService.agent(plistName: Identity.agentPlistName)
    private let links = BrowserLinks()
    private let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]

    var hostPath: String {
        Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/\(Identity.hostExecutableName)").path
    }

    enum Banner: Equatable {
        /// The browser that opened the link is connected now (its name, and its app for its icon).
        case connected(String, bundleID: String?)
        /// It's connected, but its extension said macOS blocks Apple's helper there.
        case blocked(String)
        /// macOS didn't say which app opened the link, so every browser was connected.
        case allConnected
        /// An app this version doesn't know as a browser opened the link.
        case unknown(String)
    }

    enum BrowserState { case connected, blocked, notConnected, disconnected }

    struct BrowserRow: Identifiable {
        let browser: Browser
        let state: BrowserState
        /// Other installed browsers that share its connection (Firefox and its forks).
        let sharedWith: [String]
        var id: String { browser.name }
    }

    var browserRows: [BrowserRow] {
        installedBrowsers.map { browser in
            let connected = connectedBrowsers.contains { $0.name == browser.name }
            let state: BrowserState =
                connected
                ? (blockedBrowsers.contains(browser.name) ? .blocked : .connected)
                : (disconnectedBrowsers.contains(browser.name) ? .disconnected : .notConnected)
            let directory = HostManifests.directory(for: browser, in: support)
            let shared = installedBrowsers.filter {
                $0.name != browser.name && HostManifests.directory(for: $0, in: support) == directory
            }
            return BrowserRow(browser: browser, state: state, sharedWith: shared.map(\.name))
        }
    }
    var agentEnabled: Bool { agentStatus == .enabled }
    /// Anything set up, or set up before: the window opens on the overview, not the intro.
    var isSetUp: Bool { wasSetUp || !connectedBrowsers.isEmpty || agentStatus != .notRegistered }
    /// Unlocking Apple Passwords with macOS's check: the agent reads the code, so it needs both.
    var touchIDOn: Bool { agentEnabled && accessibilityTrusted }
    /// The same for Bitwarden needs only the agent, which keeps the keys.
    var bitwardenTouchIDOn: Bool { agentEnabled }
    var emailsOn: Bool { agentEnabled && contactsAllowed }

    /// macOS ties a registered background agent to the exact build that registered it (for ad-hoc
    /// signed builds, by code hash), and to where that build was. After a rebuild, an update or a
    /// move, the old registration can no longer start the agent, so the app re-registers it.
    func reRegisterIfRebuilt() {
        let key = "registeredBuild"
        guard let build = registeredBuild else { return }
        // no record (an older build registered it) counts as a different build
        guard agent.status == .enabled, UserDefaults.standard.string(forKey: key) != build else {
            UserDefaults.standard.set(build, forKey: key)
            return
        }
        Task {
            // the asynchronous unregister returns once macOS has dropped the old registration;
            // registering right after the synchronous one keeps the old build's pin. A fresh handle,
            // as older compilers won't send the main actor's one to the nonisolated method
            try? await SMAppService.agent(plistName: Identity.agentPlistName).unregister()
            perform { try agent.register() }
            UserDefaults.standard.set(build, forKey: key)
        }
    }

    /// This build and where it is, as recorded when it registers the agent.
    private var registeredBuild: String? {
        CodeSigning.ownCDHash().map { "\($0) \(Bundle.main.bundleURL.path)" }
    }

    /// Browsers connected from a copy of the app somewhere else (say, Downloads) would start a host
    /// that may be gone. Connect them to this copy; leave the others as they are.
    func reconnectIfMoved() {
        let moved = HostManifests.pointingElsewhere(hostPath: hostPath, support: support)
        guard !moved.isEmpty else { return }
        perform { for browser in moved { try HostManifests.install(browser, hostPath: hostPath, support: support) } }
    }

    func refresh() {
        installedBrowsers = HostManifests.installed(in: support)
        connectedBrowsers = HostManifests.connected(hostPath: hostPath, support: support)
        disconnectedBrowsers = links.disconnected
        blockedBrowsers = links.blocked
        wasSetUp = links.autoConnect
        agentStatus = agent.status
        accessibilityTrusted = AXIsProcessTrusted()
        PermissionGuide.shared.accessChanged(trusted: accessibilityTrusted)
        userCheck = UserPresence.check
        contactsAllowed = ContactCard.allowed
        contactsDenied = ContactCard.denied
        availableUpdate = AppInfo.availableUpdate
        strongboxInstalled = !StrongboxLink.Checks.live.apps().isEmpty
    }

    /// The setup's Connect: the browsers the user picked. The others count as disconnected, so
    /// they aren't connected on their own later. Browsers sharing a connection are picked together.
    func connect(picked: Set<String>) {
        links.autoConnect = true
        for browser in installedBrowsers where !picked.contains(browser.name) {
            if connectedBrowsers.contains(where: { $0.name == browser.name }) {
                links.disconnect(browser, support: support)
            } else {
                links.disconnected.insert(browser.name)
            }
        }
        perform {
            for browser in installedBrowsers where picked.contains(browser.name) {
                try links.connect(browser, hostPath: hostPath, support: support)
            }
        }
    }

    /// Browsers installed since setup, unless the user disconnected them.
    func connectNewBrowsers() {
        links.connectNew(hostPath: hostPath, support: support)
        refresh()
    }

    func connect(_ browser: Browser) {
        perform { try links.connect(browser, hostPath: hostPath, support: support) }
    }

    func disconnect(_ browser: Browser) {
        links.disconnect(browser, support: support)
        refresh()
    }

    /// The app was opened through betterpasswords://connect, normally from a browser's extension.
    /// Any web page can open the link too, so it connects the browser that opened it and nothing
    /// more. Other browsers are connected only if the user set things up already (and didn't
    /// disconnect them); after Remove Setup, nothing else is.
    func handle(_ request: LinkRequests.Request) {
        links.migrateIfNeeded(support: support)
        let sender = request.sender
        if let sender,
            let browser = HostManifests.browser(bundleID: sender.bundleIdentifier, name: sender.localizedName)
        {
            perform { try links.connect(browser, hostPath: hostPath, support: support) }
            links.connectNew(hostPath: hostPath, support: support)
            refresh()
            banner =
                blockedBrowsers.contains(browser.name)
                ? .blocked(browser.name) : .connected(browser.name, bundleID: browser.bundleID)
            return
        }
        // macOS didn't say who opened it, or it isn't a browser this version knows
        let connected = links.connectNew(hostPath: hostPath, support: support)
        refresh()
        if let name = sender?.localizedName, sender?.bundleIdentifier != Identity.appBundleID {
            banner = .unknown(name)
        } else {
            // not set up: the setup steps are on screen, starting with Connect
            banner = links.autoConnect || !connected.isEmpty ? .allConnected : nil
        }
    }

    func dismissBanner() {
        banner = nil
    }

    func enableAgent() {
        if let build = registeredBuild { UserDefaults.standard.set(build, forKey: "registeredBuild") }
        perform { try agent.register() }
        if agent.status == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }
    }

    /// Unlocking with macOS's check: the agent, then macOS's Accessibility prompt. From macOS 27.3 there's no
    /// prompt for us; asking still lists the app in System & App Protection Override's
    /// "Recently Requested", and the guide shows the rest.
    func turnOnTouchID() {
        if !agentEnabled { enableAgent() }
        requestAccessibility()
        // Login Items comes first: it has to allow the agent before anything else
        if SystemSettings.perAppControl, !accessibilityTrusted, agentStatus != .requiresApproval {
            showsAccessIntro = true
        }
    }

    /// Email suggestions: the agent, then macOS's Contacts prompt, or its settings once refused.
    func turnOnEmails() {
        if !agentEnabled { enableAgent() }
        if contactsDenied { SystemSettings.open(.contacts) } else { requestContacts() }
    }

    /// Shows macOS's own prompt, which adds the app to the Accessibility list and links to it. From
    /// macOS 27.3 it shows nothing (it's for assistive apps), but lists the app as requested.
    func requestAccessibility() {
        // the constant's value; reading the imported global trips Swift 6's concurrency checks
        let options = ["AXTrustedCheckOptionPrompt": true] as CFDictionary
        accessibilityTrusted = AXIsProcessTrustedWithOptions(options)
    }

    /// Optional: lets the extension suggest the emails on the user's contact card.
    func requestContacts() {
        Task {
            _ = await ContactCard.requestAccess()
            refresh()
        }
    }

    /// Undoes everything the app set up, permissions included, so setting up again starts from
    /// scratch and macOS asks for them again.
    func removeAll() {
        links.reset()
        HostManifests.uninstall(support: support)
        // tccutil's names for Accessibility and Contacts; it needs no admin rights for our own app.
        // macOS 27.3 keeps System & App Protection Override's apps apart, as AccessibilityPerTarget
        for service in ["Accessibility", "AccessibilityPerTarget", "AddressBook"] { try? resetPermission(service) }
        perform { try agent.unregister() }
    }

    private func resetPermission(_ service: String) throws {
        let tccutil = Process()
        tccutil.executableURL = URL(fileURLWithPath: "/usr/bin/tccutil")
        tccutil.arguments = ["reset", service, Bundle.main.bundleIdentifier ?? Identity.appBundleID]
        tccutil.standardOutput = FileHandle.nullDevice
        tccutil.standardError = FileHandle.nullDevice
        try tccutil.run()
        tccutil.waitUntilExit()
    }

    private func perform(_ action: () throws -> Void) {
        do {
            try action()
            lastError = nil
        } catch {
            lastError = error.localizedDescription
        }
        refresh()
    }
}

/// Panes of System Settings the app sends the user to.
enum SystemSettings {
    /// macOS 27.3+: control of other apps is granted per app, and macOS never prompts for it.
    static let perAppControl = AccessGuide.perAppControl(ProcessInfo.processInfo.operatingSystemVersion)

    enum Pane: String {
        /// Accessibility; on macOS 27.3+ the same link opens System & App Protection Override
        case accessibility = "Privacy_Accessibility"
        case contacts = "Privacy_Contacts"
    }

    static func open(_ pane: Pane) {
        guard let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(pane.rawValue)") else {
            return
        }
        NSWorkspace.shared.open(url)
    }
}
