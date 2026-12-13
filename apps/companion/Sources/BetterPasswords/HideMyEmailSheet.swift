import AppKit
import CompanionCore
import Foundation

/// Apple's Hide My Email sheet, the one apps and Safari show, for a site in the browser. It uses the
/// Mac's iCloud account, so it works without an icloud.com sign-in in the browser.
///
/// The classes are private to macOS (AuthKitUI), so every one is looked up before it's used, and
/// all of this runs in a process of its own (this executable with --hide-my-email <hostname>),
/// started by the agent for one address: if Apple's code fails there, Touch ID still works.
enum HideMyEmailSheet {
    static let showFlag = "--hide-my-email"
    static let checkFlag = "--check-hide-my-email"

    /// Answers the agent's question by exit status: 0 if the sheet can be shown on this Mac.
    static func check() -> Never {
        exit(Apple.classes != nil && Apple.originType != nil && Apple.account() != nil ? 0 : 1)
    }

    /// Shows the sheet, writes the outcome to stdout and ends.
    @MainActor static func run(hostname: String) -> Never {
        let app = NSApplication.shared
        let delegate = SheetDelegate(hostname: hostname)
        app.delegate = delegate
        app.setActivationPolicy(.accessory)
        withExtendedLifetime(delegate) { app.run() }
        exit(1)
    }

    static func end(_ outcome: HideMyEmail.Outcome) -> Never {
        FileHandle.standardOutput.write(outcome.line)
        exit(outcome.address == nil ? 1 : 0)
    }

    /// Apple's error for a dismissed sheet. An alert dismissed inside the sheet gives it too, and
    /// has told the user what's wrong by then.
    static func error(_ error: NSError?) -> CompanionError {
        error?.domain == "AKAuthenticationError" && error?.code == -7003 ? .cancelled : .hideMyEmail
    }
}

@MainActor private final class SheetDelegate: NSObject, NSApplicationDelegate {
    private let hostname: String
    private var window: NSWindow?
    private var provider: NSObject?
    private var agent: (any DispatchSourceProcess)?

    init(hostname: String) {
        self.hostname = hostname
    }

    func applicationDidFinishLaunching(_: Notification) {
        guard let label = HideMyEmail.label(for: hostname), let classes = Apple.classes, let origin = Apple.originType
        else { HideMyEmailSheet.end(.failed(.hideMyEmail)) }
        guard let account = Apple.account() else { HideMyEmailSheet.end(.failed(.noICloudAccount)) }
        guard
            let context = Apple.context(
                classes.context, label: label, hostname: hostname, account: account, origin: origin)
        else { HideMyEmailSheet.end(.failed(.hideMyEmail)) }

        let window = anchor()
        self.window = window
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
        window.orderFrontRegardless()

        let provider = classes.provider.init()
        self.provider = provider
        provider.perform(Apple.setHostWindow, with: window)
        let done: @convention(block) (AnyObject?, NSError?) -> Void = { email, error in
            guard let address = Apple.address(of: email) else {
                HideMyEmailSheet.end(.failed(HideMyEmailSheet.error(error)))
            }
            HideMyEmailSheet.end(.created(address))
        }
        provider.perform(Apple.present, with: context, with: done)

        // without the agent nobody is waiting for the address
        let agent = DispatchSource.makeProcessSource(identifier: getppid(), eventMask: .exit, queue: .main)
        agent.setEventHandler { exit(1) }
        agent.resume()
        self.agent = agent
    }

    /// The window the sheet hangs from: nothing to see, over the browser, in a full-screen space too.
    private func anchor() -> NSWindow {
        let screen = NSScreen.main?.visibleFrame ?? .zero
        let window = AnchorWindow(
            contentRect: NSRect(x: screen.midX, y: screen.midY + 200, width: 1, height: 1),
            styleMask: .borderless, backing: .buffered, defer: false)
        window.isOpaque = false
        window.backgroundColor = .clear
        window.isReleasedWhenClosed = false
        window.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
        window.level = .floating
        return window
    }
}

private final class AnchorWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

/// What's used of Apple's private frameworks, by name. Anything missing: no sheet.
private enum Apple {
    static let makeContext = NSSelectorFromString("initWithKey:altDSID:originType:originIdentifier:")
    static let setHostWindow = NSSelectorFromString("setHostWindow:")
    static let present = NSSelectorFromString("presentPrivateEmailUIForContext:completion:")

    private static func open(_ name: String) -> UnsafeMutableRawPointer? {
        dlopen("/System/Library/PrivateFrameworks/\(name).framework/\(name)", RTLD_NOW)
    }

    static var classes: (context: NSObject.Type, provider: NSObject.Type)? {
        guard open("AuthKit") != nil, open("AuthKitUI") != nil,
            let context = NSClassFromString("AKPrivateEmailContext") as? NSObject.Type,
            context.instancesRespond(to: makeContext),
            let provider = NSClassFromString("AKPrivateEmailUIProviderImp") as? NSObject.Type,
            provider.instancesRespond(to: setHostWindow), provider.instancesRespond(to: present)
        else { return nil }
        return (context, provider)
    }

    static var originType: NSString? {
        guard let symbol = dlsym(open("AuthKit"), "AKPrivateEmailOriginTypeThirdPartyApp") else { return nil }
        return symbol.assumingMemoryBound(to: Optional<Unmanaged<NSString>>.self).pointee?.takeUnretainedValue()
    }

    /// Which of the Mac's accounts is iCloud's. AuthKit names it only to Apple's own apps on newer
    /// systems; its diagnostic tool still does (seen on macOS 27.0). Never logged.
    static func account() -> String? {
        accountFromAuthKit() ?? accountFromTool()
    }

    private static func accountFromAuthKit() -> String? {
        let shared = NSSelectorFromString("sharedInstance")
        let primary = NSSelectorFromString("altDSIDforPrimaryiCloudAccount")
        guard open("AuthKit") != nil, let type = NSClassFromString("AKAccountManager") as? NSObject.Type,
            type.responds(to: shared), let manager = type.perform(shared)?.takeUnretainedValue() as? NSObject,
            manager.responds(to: primary), let id = manager.perform(primary)?.takeUnretainedValue() as? String
        else { return nil }
        return id.isEmpty ? nil : id
    }

    private static func accountFromTool() -> String? {
        let tool = Process()
        tool.executableURL = URL(fileURLWithPath: "/usr/sbin/otctl")
        tool.arguments = ["status", "--json"]
        let output = Pipe()
        tool.standardOutput = output
        tool.standardError = FileHandle.nullDevice
        guard (try? tool.run()) != nil else { return nil }
        let status = output.fileHandleForReading.readDataToEndOfFile()
        tool.waitUntilExit()
        return tool.terminationStatus == 0 ? HideMyEmail.accountID(inStatus: status) : nil
    }

    static func context(_ type: NSObject.Type, label: String, hostname: String, account: String, origin: NSString)
        -> NSObject?
    {
        typealias Make =
            @convention(c) (AnyObject, Selector, NSString, NSString, NSString, NSString) -> Unmanaged<NSObject>?
        guard let new = type.perform(NSSelectorFromString("alloc"))?.takeUnretainedValue() as? NSObject,
            let method = class_getInstanceMethod(type, makeContext)
        else { return nil }
        let make = unsafeBitCast(method_getImplementation(method), to: Make.self)
        return make(new, makeContext, label as NSString, account as NSString, origin, hostname as NSString)?
            .takeRetainedValue()
    }

    static func address(of email: AnyObject?) -> String? {
        let get = NSSelectorFromString("privateEmailAddress")
        guard let email = email as? NSObject, email.responds(to: get) else { return nil }
        return email.perform(get)?.takeUnretainedValue() as? String
    }
}
