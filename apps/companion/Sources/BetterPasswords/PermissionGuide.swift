// The window following System Settings and the app drag adapt PermissionFlow
// (https://github.com/jaywcjlove/PermissionFlow), MIT License, Copyright (c) 2026 小弟调调. See NOTICE.

import AppKit
import CompanionCore
import QuartzCore
import SwiftUI

/// A panel at the bottom of System Settings' window, where the user drags the app (and on macOS
/// 27.3, Apple's helper) into the list. macOS can't be asked to do it: on 27.3 it shows no prompt
/// for us at all (see `AccessGuide`).
@MainActor
final class PermissionGuide {
    static let shared = PermissionGuide()

    private let state = GuideState()
    private var panel: GuidePanel?
    private var follower: SettingsWindowFollower?

    /// Opens the pane and shows the steps under it until the user is done or closes Settings.
    func show() {
        state.steps = AccessGuide.steps(for: ProcessInfo.processInfo.operatingSystemVersion)
        state.index = 0
        // the helper where +'s picker opens; without it, the user goes to it with ⇧⌘G
        state.shortcut = state.perApp && AccessGuide.Shortcut.create()
        SystemSettings.open(.accessibility)
        let panel = panel ?? GuidePanel(state: state) { [weak self] in self?.close() }
        self.panel = panel
        follower?.stop()
        let follower = SettingsWindowFollower()
        var settings: NSRect?
        // Settings opens first; the guide slides up once it's there, so it's noticed
        var revealed = false
        var revealing = false
        follower.onFrame = { frame in
            settings = frame
            guard let frame else { return panel.orderOut(nil) }
            if revealed { return panel.attach(to: frame) }
            guard !revealing else { return }
            revealing = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) {
                revealed = true
                if let settings { panel.reveal(at: settings) }
            }
        }
        // after SwiftUI has drawn the new step
        state.onStepChange = { DispatchQueue.main.async { if let settings { panel.attach(to: settings) } } }
        // 27.3: Choose Apps opened Better Passwords' list of apps, where step 2 happens
        follower.onDialogs = { [state] sizes in
            if state.perApp, state.index == 0,
                sizes.contains(where: { AccessGuide.isAppsSheet(width: $0.width, height: $0.height) })
            {
                state.index = 1
            }
        }
        follower.onClosed = { [weak self] in self?.close() }
        follower.start()
        self.follower = follower
    }

    /// macOS now lets the app read other apps' windows. Before 27.3 that's all it takes; from 27.3
    /// it's the helper being in the list, which is still Ask First: the last step says to change it.
    /// (Whether it's At Any Time isn't something macOS tells apps.)
    func accessChanged(trusted: Bool) {
        guard trusted, follower != nil else { return }
        if state.steps.count == 1 {
            close()
        } else {
            state.index = state.steps.count - 1
        }
    }

    func close() {
        follower?.stop()
        follower = nil
        panel?.orderOut(nil)
        AccessGuide.Shortcut.remove()
    }

    /// A guide that didn't close (the app quit or crashed) left its link in Applications.
    static func cleanUp() {
        AccessGuide.Shortcut.remove()
    }
}

@MainActor
@Observable
final class GuideState {
    var steps: [AccessGuide.Step] = [.dragApp]
    var index = 0 { didSet { onStepChange?() } }
    /// The panel measures itself again: steps differ in height.
    @ObservationIgnored var onStepChange: (() -> Void)?
    var step: AccessGuide.Step { steps[min(index, steps.count - 1)] }
    var isLast: Bool { index >= steps.count - 1 }
    var perApp: Bool { steps.contains(.addHelper) }
    /// Apple's helper is linked in Applications, where +'s picker opens.
    var shortcut = false
}

/// Doesn't take focus from System Settings, so the user's next click goes there.
private final class GuidePanel: NSPanel {
    private let margin: CGFloat = 12
    /// System Settings' sidebar, plus a margin.
    private let sidebarWidth: CGFloat = 240
    /// What the view is made of, to measure it afresh (the hosting view no longer reports a size,
    /// and a kept measuring view lags a step behind).
    private let state: GuideState
    private let onClose: @MainActor () -> Void

    init(state: GuideState, onClose: @escaping @MainActor () -> Void) {
        let view = GuideView(state: state, onClose: onClose)
        self.state = state
        self.onClose = onClose
        super.init(
            contentRect: NSRect(x: 0, y: 0, width: 520, height: 120),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        level = .floating
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        isReleasedWhenClosed = false
        hidesOnDeactivate = false
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        let hosting = NSHostingView(rootView: view)
        // the panel's frame follows Settings, not the view's own size
        hosting.sizingOptions = []
        contentView = hosting
    }

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    /// Slides up into place and fades in.
    func reveal(at settings: NSRect) {
        let target = frame(for: settings)
        setFrame(target.offsetBy(dx: 0, dy: -24), display: true)
        alphaValue = 0
        orderFrontRegardless()
        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0.45
            context.timingFunction = CAMediaTimingFunction(controlPoints: 0.2, 0.9, 0.3, 1)
            animator().setFrame(target, display: true)
            animator().alphaValue = 1
        }
    }

    /// Inside the bottom of Settings' window, under its pane.
    func attach(to settings: NSRect) {
        let frame = frame(for: settings)
        if frame != self.frame { setFrame(frame, display: true) }
        alphaValue = 1
        if !isVisible { orderFrontRegardless() }
    }

    private func frame(for settings: NSRect) -> NSRect {
        // under the pane, not the sidebar: the list it points at is there
        let left = settings.minX + min(sidebarWidth, settings.width / 3)
        let width = max(320, settings.maxX - margin - left)
        let sizer = NSHostingController(rootView: GuideView(state: state, onClose: onClose))
        let height = ceil(sizer.sizeThatFits(in: NSSize(width: width, height: 1000)).height)
        return NSRect(x: left, y: settings.minY + margin, width: width, height: height)
    }
}

/// System Settings' window frame in AppKit coordinates, from the window server: that needs no
/// permission, which the user is busy granting.
@MainActor
private final class SettingsWindowFollower {
    var onFrame: ((NSRect?) -> Void)?
    /// Sizes of Settings' other windows: its alerts, sheets and pickers.
    var onDialogs: (([CGSize]) -> Void)?
    var onClosed: (() -> Void)?

    private let bundleID = "com.apple.systempreferences"
    private var timer: Timer?
    private var seen = false
    private var misses = 0
    private var lastFrame: NSRect?
    private var lastDialogs: [CGSize] = []

    func start() {
        timer = Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.poll() }
        }
    }

    func stop() {
        timer?.invalidate()
        timer = nil
    }

    private func poll() {
        guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).first else {
            // Settings takes a moment to open; once it was open, it was quit
            misses += 1
            if misses > (seen ? 15 : 300) { end() }
            return
        }
        seen = true
        misses = 0
        // only over Settings: not over whatever the user switched to
        let front = NSWorkspace.shared.frontmostApplication?.bundleIdentifier
        let windows = windows(of: app.processIdentifier)
        let frame = front == bundleID || front == Bundle.main.bundleIdentifier ? windows.main : nil
        if windows.dialogs != lastDialogs {
            lastDialogs = windows.dialogs
            onDialogs?(windows.dialogs)
        }
        guard frame != lastFrame else { return }
        lastFrame = frame
        onFrame?(frame)
    }

    private func end() {
        stop()
        onClosed?()
    }

    /// The largest normal window is the settings window; the others are its dialogs.
    private func windows(of pid: pid_t) -> (main: NSRect?, dialogs: [CGSize]) {
        let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
        let windows = list as? [[String: Any]] ?? []
        let frames = windows.compactMap { info -> CGRect? in
            guard info[kCGWindowOwnerPID as String] as? pid_t == pid,
                info[kCGWindowLayer as String] as? Int == 0,
                let bounds = info[kCGWindowBounds as String] as? NSDictionary,
                let rect = CGRect(dictionaryRepresentation: bounds),
                rect.width > 320, rect.height > 240
            else { return nil }
            return rect
        }
        guard let rect = frames.max(by: { $0.width * $0.height < $1.width * $1.height }) else { return (nil, []) }
        let dialogs = frames.filter { $0 != rect }.map(\.size)
        // the window server measures from the top of the main screen, AppKit from its bottom
        let top = NSScreen.screens.first?.frame.maxY ?? 0
        return (NSRect(x: rect.minX, y: top - rect.maxY, width: rect.width, height: rect.height), dialogs)
    }
}

/// One instruction, the app to drag, and a way back or on, as macOS' own guides look.
private struct GuideView: View {
    let state: GuideState
    let onClose: @MainActor () -> Void
    @State private var copied = false

    var body: some View {
        HStack(alignment: .center, spacing: 10) {
            RoundButton(symbol: "chevron.left") { state.index -= 1 }
                .opacity(state.index > 0 ? 1 : 0)
                .disabled(state.index == 0)
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    BouncingArrow()
                    Text(instruction)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                switch state.step {
                case .dragApp:
                    AppDragRow(url: Bundle.main.bundleURL, name: Self.name(of: Bundle.main.bundleURL))
                        .frame(height: 48)
                case .addHelper where state.shortcut:
                    EmptyView()
                case .addHelper:
                    // what to paste after ⇧⌘G: macOS keeps the helper out of sight
                    AppRow(url: AccessGuide.helperApp, name: Self.name(of: AccessGuide.helperApp)) {
                        Button(copied ? "Copied" : "Copy") {
                            NSPasteboard.general.clearContents()
                            NSPasteboard.general.setString(AccessGuide.helperApp.path, forType: .string)
                            copied = true
                        }
                    }
                    .frame(height: 48)
                case .chooseApp:
                    EmptyView()
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if state.isLast {
                RoundButton(symbol: "checkmark", action: onClose)
            } else {
                RoundButton(symbol: "chevron.right") { state.index += 1 }
            }
        }
        .padding(12)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(.primary.opacity(0.08))
        )
        .fixedSize(horizontal: false, vertical: true)
        .onChange(of: state.index) { copied = false }
    }

    private var instruction: AttributedString {
        let text: String =
            switch state.step {
            case .dragApp: "Drag **Better Passwords** to the list to allow Touch ID unlock"
            case .chooseApp: "Click **+**, choose **Better Passwords**, then **Choose Apps**"
            case .addHelper where state.shortcut:
                "Click **+**, choose **\(AccessGuide.Shortcut.name.dropLast(4))**, and set it to **At Any Time**"
            case .addHelper: "Click **+**, press **⇧⌘G**, paste, and set it to **At Any Time**"
            }
        return (try? AttributedString(markdown: text)) ?? AttributedString(text)
    }

    /// As System Settings lists it.
    static func name(of app: URL) -> String { app.deletingPathExtension().lastPathComponent }
}

/// Points at the list above, bouncing so it's seen (symbol effects repeat only from macOS 15).
private struct BouncingArrow: View {
    @State private var up = false

    var body: some View {
        Image(systemName: "arrow.up")
            .font(.system(size: 22, weight: .bold))
            .foregroundStyle(.blue)
            .offset(y: up ? -5 : 0)
            .animation(.easeInOut(duration: 0.45).repeatForever(autoreverses: true), value: up)
            .onAppear { up = true }
    }
}

private struct RoundButton: View {
    let symbol: String
    let action: @MainActor () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 12, weight: .semibold))
                .frame(width: 28, height: 28)
                .background(.quaternary, in: Circle())
        }
        .buttonStyle(.plain)
    }
}

/// The app's icon and name, dragged as Finder drags an app: a file URL, which System Settings'
/// lists take.
private struct AppDragRow: NSViewRepresentable {
    let url: URL
    let name: String

    func makeNSView(context: Context) -> AppDragSource { AppDragSource(url: url, name: name) }

    func updateNSView(_ view: AppDragSource, context: Context) { view.update(url: url, name: name) }
}

private final class AppDragSource: NSView, NSDraggingSource {
    private var url: URL
    private let hosting: NSHostingView<AppRow<EmptyView>>
    private var downAt: NSPoint?

    init(url: URL, name: String) {
        self.url = url
        hosting = NSHostingView(rootView: AppRow(url: url, name: name) { EmptyView() })
        super.init(frame: .zero)
        hosting.translatesAutoresizingMaskIntoConstraints = false
        addSubview(hosting)
        NSLayoutConstraint.activate([
            hosting.leadingAnchor.constraint(equalTo: leadingAnchor),
            hosting.trailingAnchor.constraint(equalTo: trailingAnchor),
            hosting.topAnchor.constraint(equalTo: topAnchor),
            hosting.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
    }

    required init?(coder: NSCoder) { nil }

    func update(url: URL, name: String) {
        self.url = url
        hosting.rootView = AppRow(url: url, name: name) { EmptyView() }
    }

    // the whole row drags; the SwiftUI inside only draws
    override func hitTest(_ point: NSPoint) -> NSView? { frame.contains(point) ? self : nil }

    override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }

    override func mouseDown(with event: NSEvent) { downAt = event.locationInWindow }

    override func mouseUp(with event: NSEvent) { downAt = nil }

    override func mouseDragged(with event: NSEvent) {
        guard let downAt, hypot(event.locationInWindow.x - downAt.x, event.locationInWindow.y - downAt.y) > 4
        else { return }
        self.downAt = nil
        let item = NSDraggingItem(pasteboardWriter: AppBundleWriter(url: url))
        let icon = NSWorkspace.shared.icon(forFile: url.path)
        icon.size = NSSize(width: 56, height: 56)
        let point = convert(event.locationInWindow, from: nil)
        item.setDraggingFrame(NSRect(x: point.x - 28, y: point.y - 28, width: 56, height: 56), contents: icon)
        let session = beginDraggingSession(with: [item], event: event, source: self)
        session.animatesToStartingPositionsOnCancelOrFail = true
    }

    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext)
        -> NSDragOperation
    {
        .copy
    }

    func ignoreModifierKeys(for session: NSDraggingSession) -> Bool { true }
}

/// The types Finder puts on the pasteboard for a file: System Settings takes these more readily
/// than a bare URL (PermissionFlow's finding).
private final class AppBundleWriter: NSObject, NSPasteboardWriting {
    private let url: URL

    init(url: URL) { self.url = url }

    func writableTypes(for pasteboard: NSPasteboard) -> [NSPasteboard.PasteboardType] {
        [.fileURL, .URL, NSPasteboard.PasteboardType("NSFilenamesPboardType"), .string]
    }

    func pasteboardPropertyList(forType type: NSPasteboard.PasteboardType) -> Any? {
        switch type {
        case .fileURL, .URL: url.absoluteString
        case NSPasteboard.PasteboardType("NSFilenamesPboardType"): [url.path]
        case .string: url.path
        default: nil
        }
    }
}

/// An app's icon and name, with something at the end.
private struct AppRow<Accessory: View>: View {
    let url: URL
    let name: String
    @ViewBuilder var accessory: Accessory

    var body: some View {
        HStack(spacing: 10) {
            Image(nsImage: NSWorkspace.shared.icon(forFile: url.path))
                .resizable()
                .frame(width: 32, height: 32)
            Text(name)
                .lineLimit(1)
                .truncationMode(.middle)
            Spacer(minLength: 0)
            accessory
        }
        .padding(.horizontal, 10)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(.background.opacity(0.6), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(.primary.opacity(0.1)))
    }
}

/// Before System Settings opens (macOS 27.3+): what the user is about to do there, shown as the
/// list will look once it's done.
struct AccessIntro: View {
    let onOpen: () -> Void
    let onCancel: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            Image(nsImage: NSApp.applicationIconImage)
                .resizable()
                .frame(width: 64, height: 64)
            Text("Allow Touch ID unlock")
                .font(.title2.bold())
                .padding(.top, 12)
            Text("In System Settings, let Better Passwords read Apple's code, and nothing else.")
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 6)
            Card {
                IntroRow(app: Bundle.main.bundleURL, name: "Better Passwords", detail: Text("1 app"))
                Divider()
                IntroRow(
                    app: AccessGuide.helperApp, name: "Apple Passwords Helper",
                    detail: Text("At Any Time").fontWeight(.medium).foregroundStyle(.primary)
                )
                .padding(.leading, 28)
            }
            .padding(.top, 20)
            HStack {
                Button("Not Now", action: onCancel)
                Spacer()
                Button("Open System Settings", action: onOpen)
                    .keyboardShortcut(.defaultAction)
            }
            .controlSize(.large)
            .padding(.top, 24)
        }
        .padding(24)
        .frame(width: 420)
    }
}

/// A row of the System & App Protection Override list, as it will look.
private struct IntroRow: View {
    let app: URL
    let name: String
    let detail: Text

    var body: some View {
        HStack(spacing: 10) {
            Image(nsImage: NSWorkspace.shared.icon(forFile: app.path))
                .resizable()
                .frame(width: 28, height: 28)
            Text(name)
            Spacer(minLength: 8)
            detail.foregroundStyle(.secondary)
        }
        .padding(.vertical, 8)
    }
}
