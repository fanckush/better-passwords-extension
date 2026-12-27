import AppKit
import Combine
import CompanionCore
import SwiftUI

/// The setup window, one screen at a time: which password manager, then browsers and Touch ID (and
/// emails, for Apple Passwords). Once set up, it opens on the overview, where the same things can be
/// changed. Every screen has a way forward and a way back or out.
struct SetupView: View {
    enum Page: String, Equatable { case intro, bitwarden, strongbox, browsers, touchID, emails, overview }

    @State var model = SetupModel()
    @State private var links = LinkRequests.shared
    @State var page: Page?
    /// The browsers picked on the browsers screen; ones sharing a connection go together.
    @State var picked: Set<String> = []
    /// The password manager picked on the intro: only Apple's setup has Accessibility and emails.
    @State var provider: Provider = .apple
    /// The browser the extension's Strongbox setup opened the app from, connected by its link: the
    /// Strongbox step then says so, and the rest goes on in that browser.
    @State var linkedBrowser: (name: String, bundleID: String?)?
    /// The unlock step's Turn On was clicked: what's left happens in System Settings.
    @State var askedForTouchID = false
    @State var confirmingRemoval = false
    @State var moveError: String?
    private let installed = AppLocation.isInstalled
    private let timer = Timer.publish(every: 2, on: .main, in: .common).autoconnect()

    /// `--intro`: opens on the intro even when set up, to try the setup steps without removing
    /// anything (for development; the steps change only what they say).
    static let startsAtIntro = CommandLine.arguments.contains("--intro")
    /// `--page <name>` (with `--provider <name>`): opens on that screen, to look at one step
    /// without clicking through the others (for development, like `--intro`).
    static let startPage = argument(after: "--page").flatMap(Page.init(rawValue:))
    static let startProvider = argument(after: "--provider").flatMap(Provider.init(rawValue:))

    /// `--check <state>`: words and pictures as on such a Mac (`UserCheck`), like `password` for one
    /// without Touch ID (for development; what macOS asks for stays what this Mac has).
    static let startCheck = argument(after: "--check").flatMap(UserCheck.init(rawValue:))

    private static func argument(after flag: String) -> String? {
        guard let index = CommandLine.arguments.firstIndex(of: flag), index + 1 < CommandLine.arguments.count else {
            return nil
        }
        return CommandLine.arguments[index + 1]
    }

    static let browserRequest = URL(
        string: "https://github.com/fanckush/better-passwords-extension/issues/new?template=browser.yml")

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            if installed {
                bannerView
                // on top of each other while they cross-fade, not one under the other
                ZStack {
                    Group {
                        switch page ?? .intro {
                        case .intro: intro
                        case .bitwarden: bitwarden
                        case .strongbox: strongbox
                        case .browsers: browsers
                        case .touchID: touchID
                        case .emails: emails
                        case .overview: overview
                        }
                    }
                    .transition(.opacity)
                }
            } else {
                move
            }
        }
        .padding(20)
        // a banner slides in (and out) instead of appearing at once
        .animation(.spring(response: 0.45, dampingFraction: 0.82), value: model.banner)
        .frame(width: 460)
        // macOS keeps the window's size when what's in it changes: the window follows the content
        .fixedSize(horizontal: false, vertical: true)
        .background {
            GeometryReader { proxy in
                Color.clear
                    .onAppear { SetupWindow.fit(height: proxy.size.height) }
                    .onChange(of: proxy.size.height) { _, height in SetupWindow.fit(height: height) }
            }
        }
        .onAppear {
            // outside Applications, nothing is set up: it would point at a copy that won't stay
            guard installed else { return }
            model.reRegisterIfRebuilt()
            model.reconnectIfMoved()
            model.connectNewBrowsers()
            if let start = Self.startProvider { provider = start }
            if let start = Self.startPage { go(start, animated: false) }
            if page == nil { page = model.isSetUp && !Self.startsAtIntro ? .overview : .intro }
        }
        .onChange(of: links.latest, initial: true) { _, request in
            guard installed, let request else { return }
            if page == nil {
                model.refresh()
                page = model.isSetUp ? .overview : .intro
            }
            model.handle(request)
            // the extension's setup opened it (Apple Passwords', or Strongbox's): that answers the
            // intro, and puts a setup started for another password manager on its steps
            provider = request.provider
            guard page == .intro || page == .bitwarden || page == .strongbox || page == .browsers else { return }
            // Strongbox's setup goes on in the browser that opened the link, now connected: nothing
            // is left here but connecting others, if the user wants
            if request.provider == .strongbox, case .connected(let name, let bundleID) = model.banner {
                linkedBrowser = (name, bundleID)
                model.dismissBanner()
                go(.strongbox)
            } else {
                go(.browsers)
            }
        }
        .onReceive(timer) { _ in model.refresh() }
        // what's left of a step happens in macOS's own prompts: move on once it's done
        .onChange(of: model.touchIDOn) { _, on in if on, page == .touchID { go(.emails) } }
        .onChange(of: model.bitwardenTouchIDOn) { _, on in if on, page == .bitwarden { finish() } }
        .onChange(of: model.emailsOn) { _, on in if on, page == .emails { finish() } }
        .sheet(isPresented: $model.showsAccessIntro) {
            AccessIntro(
                onOpen: {
                    model.showsAccessIntro = false
                    PermissionGuide.shared.show()
                },
                onCancel: { model.showsAccessIntro = false })
        }
        .confirmationDialog("Remove Better Passwords' setup?", isPresented: $confirmingRemoval) {
            Button("Remove Setup", role: .destructive) {
                model.removeAll()
                // macOS keeps telling a running app it may use Accessibility after the reset: a
                // fresh copy of the app sees it's gone, and starts at the intro
                AppRelaunch.now()
            }
        } message: {
            Text("Your browsers are disconnected, and unlocking and email suggestions are turned off.")
        }
    }

    func go(_ next: Page, animated: Bool = true) {
        if next == .browsers {
            // every browser, except ones the user turned down before
            picked = Set(model.installedBrowsers.map(\.name)).subtracting(model.disconnectedBrowsers)
        }
        if animated { withAnimation(.snappy) { page = next } } else { page = next }
    }

    func finish() {
        go(.overview)
    }

    /// What opening the app from a browser's extension did: a connection is shown being made, as
    /// the extension's setup shows it; anything else is a notice. Either slides in from the top.
    @ViewBuilder private var bannerView: some View {
        if let banner = model.banner {
            Group {
                switch banner {
                case .connected(let name, let bundleID):
                    // a new banner for another browser plays again
                    ConnectedBanner(
                        title: "\(name) is connected", bundleID: bundleID, provider: provider,
                        dismiss: { dismissBanner() }
                    )
                    .id(name)
                case .allConnected:
                    ConnectedBanner(
                        title: "Your browsers are connected", bundleID: nil, provider: provider,
                        dismiss: { dismissBanner() })
                case .blocked, .unknown:
                    notice(banner)
                }
            }
            .transition(.move(edge: .top).combined(with: .opacity))
        }
    }

    private func dismissBanner() {
        withAnimation(.snappy) { model.dismissBanner() }
    }

    private func notice(_ banner: SetupModel.Banner) -> some View {
        let content = bannerContent(banner)
        return HStack(alignment: .top, spacing: 10) {
            Image(systemName: content.symbol)
                .foregroundStyle(content.color)
                .font(.title3)
            VStack(alignment: .leading, spacing: 4) {
                Text(content.title).font(.headline)
                if let detail = content.detail {
                    Text(detail)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if case .unknown = banner {
                    HStack {
                        Button("Check for Updates") { Updater.shared.checkForUpdates() }
                        if let url = Self.browserRequest { Link("Ask for It", destination: url) }
                    }
                    .padding(.top, 4)
                }
            }
            Spacer(minLength: 0)
            Button(action: dismissBanner) {
                Image(systemName: "xmark").foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
            .help("Dismiss")
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 10).fill(content.color.opacity(0.12)))
    }

    private func bannerContent(_ banner: SetupModel.Banner) -> (
        symbol: String, color: Color, title: String, detail: String?
    ) {
        switch banner {
        case .connected(let name, _):
            ("checkmark.circle.fill", .green, "\(name) is connected", nil)
        case .allConnected:
            ("checkmark.circle.fill", .green, "Your browsers are connected", nil)
        case .blocked(let name):
            (
                "exclamationmark.triangle.fill", .orange, "macOS blocks Apple Passwords in \(name)",
                "It works once Apple approves \(name)."
            )
        case .unknown(let name):
            ("questionmark.circle.fill", .orange, "Better Passwords doesn't know \(name) yet", nil)
        }
    }
}

struct CompanionApp: App {
    @NSApplicationDelegateAdaptor private var delegate: AppDelegate

    var body: some Scene {
        Window("Better Passwords", id: "setup") {
            SetupView()
        }
        .windowResizability(.contentSize)
        .commands {
            // the app menu, where Mac apps keep them, not a row in the window
            CommandGroup(after: .appInfo) {
                Button("Check for Updates…") { Updater.shared.checkForUpdates() }
                UpdatesToggle()
            }
        }
    }
}

private struct UpdatesToggle: View {
    @State private var automatically = AppInfo.checksAutomatically

    var body: some View {
        Toggle("Check for Updates Automatically", isOn: $automatically)
            .onChange(of: automatically) { Updater.shared.checksAutomatically = automatically }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationWillFinishLaunching(_: Notification) {
        // before launch finishes, so a link that launches the app reaches it
        MainActor.assumeIsolated { LinkRequests.shared.install() }
    }

    func applicationDidFinishLaunching(_: Notification) {
        // Info.plist marks the bundle as a background app so the agent stays out of the Dock;
        // the setup window is a normal app.
        NSApp.setActivationPolicy(.regular)
        PermissionGuide.cleanUp()
        // Opened from Spotlight, the window can stay behind the app that was in front, or not open
        // at all: macOS treats a background app's launch as one that shouldn't take over.
        SetupWindow.bringForward()
        Updater.shared.start()
        // the extension says when the agent has seen an update, and its button opens this app
        if AppInfo.availableUpdate != nil { Updater.shared.checkForUpdates() }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_: NSApplication) -> Bool { true }

    func applicationWillTerminate(_: Notification) {
        MainActor.assumeIsolated { PermissionGuide.cleanUp() }
    }
}

/// Quits and opens the app again: what macOS tells a running app about its permissions can lag.
enum AppRelaunch {
    @MainActor static func now() {
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.createsNewApplicationInstance = true
        // The async form: the completion handler runs on LaunchServices' queue, and as a closure
        // written here it counts as main-actor code, so Swift stopped the app there (#59)
        Task {
            _ = try? await NSWorkspace.shared.openApplication(at: Bundle.main.bundleURL, configuration: configuration)
            NSApp.terminate(nil)
        }
    }
}
