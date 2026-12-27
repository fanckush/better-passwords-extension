import AppKit
import SwiftUI

/// A button on a setup screen.
struct PageAction {
    let title: String
    var disabled = false
    let action: () -> Void

    init(_ title: String, disabled: Bool = false, action: @escaping () -> Void) {
        self.title = title
        self.disabled = disabled
        self.action = action
    }
}

/// One setup screen, laid out the same every time: Back at the top, a picture, a title and a
/// line, what to pick, and the buttons at the bottom with the step's dots between them. It's tall
/// enough for every step, so the buttons don't move from one screen to the next.
struct Screen<Art: View, Content: View>: View {
    var back: PageAction?
    var step: Int?
    var steps = 3
    let title: String
    var subtitle: String?
    var note: String?
    var secondary: PageAction?
    var primary: PageAction?
    let art: Art
    let content: Content

    init(
        back: PageAction? = nil, step: Int? = nil, steps: Int = 3, title: String, subtitle: String? = nil,
        note: String? = nil, secondary: PageAction? = nil, primary: PageAction? = nil, @ViewBuilder art: () -> Art,
        @ViewBuilder content: () -> Content
    ) {
        self.back = back
        self.step = step
        self.steps = steps
        self.title = title
        self.subtitle = subtitle
        self.note = note
        self.secondary = secondary
        self.primary = primary
        self.art = art()
        self.content = content()
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                if let back {
                    Button(action: back.action) { Label(back.title, systemImage: "chevron.left") }
                        .buttonStyle(.borderless)
                }
                Spacer()
            }
            .frame(height: 20)

            Spacer(minLength: 16)
            art
            Text(title)
                .font(.title2.bold())
                .multilineTextAlignment(.center)
                .padding(.top, 20)
            if let subtitle {
                Text(subtitle)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 6)
            }
            content.padding(.top, 24)
            Spacer(minLength: 24)

            if let note {
                Text(note)
                    .font(.callout)
                    .foregroundStyle(.tertiary)
                    .multilineTextAlignment(.center)
                    .padding(.bottom, 16)
            }
            ZStack {
                if let step { StepDots(current: step, count: steps) }
                HStack {
                    if let secondary { Button(secondary.title, action: secondary.action) }
                    Spacer()
                    if let primary {
                        Button(primary.title, action: primary.action)
                            .keyboardShortcut(.defaultAction)
                            .disabled(primary.disabled)
                    }
                }
                .controlSize(.large)
            }
        }
        .frame(maxWidth: .infinity, minHeight: 440)
    }
}

extension Screen where Content == EmptyView {
    init(
        back: PageAction? = nil, step: Int? = nil, steps: Int = 3, title: String, subtitle: String? = nil,
        note: String? = nil, secondary: PageAction? = nil, primary: PageAction? = nil, @ViewBuilder art: () -> Art
    ) {
        self.init(
            back: back, step: step, steps: steps, title: title, subtitle: subtitle, note: note, secondary: secondary,
            primary: primary, art: art, content: { EmptyView() })
    }
}

extension Screen where Art == EmptyView {
    init(title: String, @ViewBuilder content: () -> Content) where Art == EmptyView {
        self.init(title: title, art: { EmptyView() }, content: content)
    }
}

private struct StepDots: View {
    let current: Int
    let count: Int

    var body: some View {
        HStack(spacing: 6) {
            ForEach(1...count, id: \.self) { index in
                Circle()
                    .fill(index == current ? Color.primary.opacity(0.7) : Color.secondary.opacity(0.3))
                    .frame(width: 6, height: 6)
            }
        }
        .accessibilityLabel("Step \(current) of \(count)")
    }
}

/// The password managers, as the extension shows them: a glyph on a colored tile, not their logos.
enum Provider: String {
    case apple, bitwarden, strongbox

    var name: String {
        switch self {
        case .apple: "Apple Passwords"
        case .bitwarden: "Bitwarden"
        case .strongbox: "Strongbox"
        }
    }

    /// An SF Symbol; nil for Strongbox's safe, which has none (see `SafeGlyph`).
    var symbol: String? {
        switch self {
        case .apple: "key.fill"
        case .bitwarden: "shield.fill"
        case .strongbox: nil
        }
    }

    /// The extension's tile gradients (apps/extension/src/ui/tiles.css).
    var colors: [Color] {
        switch self {
        case .apple: [Color(hex: 0x8E8E93), Color(hex: 0x48484A)]
        case .bitwarden: [Color(hex: 0x3B7FF0), Color(hex: 0x175DDC)]
        case .strongbox: [Color(hex: 0x2A5BC8), Color(hex: 0x1541A5)]
        }
    }
}

struct ProviderTile: View {
    let provider: Provider
    var size: CGFloat = 48

    var body: some View {
        RoundedRectangle(cornerRadius: size * 0.25, style: .continuous)
            .fill(LinearGradient(colors: provider.colors, startPoint: .top, endPoint: .bottom))
            .frame(width: size, height: size)
            .overlay {
                if let symbol = provider.symbol {
                    Image(systemName: symbol)
                        .font(.system(size: size * 0.45, weight: .semibold))
                        .foregroundStyle(.white)
                } else {
                    SafeGlyph()
                        .fill(.white, style: FillStyle(eoFill: true))
                        .frame(width: size * 0.6, height: size * 0.6)
                }
            }
    }
}

/// The extension's Strongbox glyph (SAFE in apps/extension/src/ui/icons.ts): a safe with a dial,
/// on its feet, drawn on the same 24-point grid. Filled even-odd, so the dial's ring is a hole.
struct SafeGlyph: Shape {
    func path(in rect: CGRect) -> Path {
        let unit = min(rect.width, rect.height) / 24
        let origin = CGPoint(x: rect.midX - 12 * unit, y: rect.midY - 12 * unit)
        func box(_ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat) -> CGRect {
            CGRect(x: origin.x + x * unit, y: origin.y + y * unit, width: width * unit, height: height * unit)
        }
        var path = Path()
        path.addRoundedRect(in: box(3.5, 4, 17, 15.5), cornerSize: CGSize(width: 2.5 * unit, height: 2.5 * unit))
        path.addEllipse(in: box(8.75, 8.5, 6.5, 6.5))
        path.addEllipse(in: box(10.9, 10.65, 2.2, 2.2))
        let foot = CGSize(width: 0.5 * unit, height: 0.5 * unit)
        path.addRoundedRect(in: box(6, 19.5, 2.5, 2), cornerSize: foot)
        path.addRoundedRect(in: box(15.5, 19.5, 2.5, 2), cornerSize: foot)
        return path
    }
}

/// Adding Strongbox happens in the extension: its icon, then Strongbox's tile.
struct StrongboxExtensionScene: View {
    var body: some View {
        HStack(spacing: 16) {
            Image(systemName: "puzzlepiece.extension.fill")
                .font(.system(size: 48, weight: .regular))
                .foregroundStyle(.secondary)
            Image(systemName: "arrow.right")
                .font(.title2)
                .foregroundStyle(.tertiary)
            ProviderTile(provider: .strongbox, size: 64)
        }
    }
}

/// A heading over what the app does for one password manager, with the extension's tile.
struct ProviderHeading: View {
    let provider: Provider

    var body: some View {
        HStack(spacing: 8) {
            ProviderTile(provider: provider, size: 24)
            Text(provider.name).font(.title3.weight(.semibold))
        }
    }
}

/// Opening Bitwarden without its password: the fingerprint, or the Mac's lock, then the vault's tile.
struct BitwardenUnlockScene: View {
    let words: UnlockWords

    var body: some View {
        HStack(spacing: 16) {
            Image(systemName: words.symbol)
                .font(.system(size: 52, weight: .light))
                .foregroundStyle(words.tint)
            Image(systemName: "arrow.right")
                .font(.title2)
                .foregroundStyle(.tertiary)
            ProviderTile(provider: .bitwarden, size: 64)
        }
    }
}

/// A password manager to pick on the intro: the whole card is the button.
struct ProviderCard: View {
    let provider: Provider
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            VStack(spacing: 12) {
                ProviderTile(provider: provider)
                Text(provider.name).font(.headline)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 20)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(Color(nsColor: .controlBackgroundColor))
                    .stroke(
                        hovering ? Color.accentColor : Color(nsColor: .separatorColor),
                        lineWidth: hovering ? 2 : 0.5)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
    }
}

/// The browsers as tiles, each turned on or off with a click: picked in the setup, connected in
/// the overview. Then one to ask for a browser that isn't there.
struct BrowserGrid: View {
    let rows: [SetupModel.BrowserRow]
    let isOn: (SetupModel.BrowserRow) -> Bool
    let toggle: (SetupModel.BrowserRow) -> Void

    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 76, maximum: 92), spacing: 4)], spacing: 8) {
            ForEach(rows) { row in
                BrowserTile(row: row, on: isOn(row)) { toggle(row) }
            }
            if let url = SetupView.browserRequest { AskTile(url: url) }
        }
    }
}

private struct BrowserTile: View {
    let row: SetupModel.BrowserRow
    let on: Bool
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            VStack(spacing: 6) {
                BrowserIcon(bundleID: row.browser.bundleID)
                    .frame(width: 44, height: 44)
                    .saturation(on ? 1 : 0)
                    .opacity(on ? 1 : 0.45)
                    .overlay(alignment: .bottomTrailing) { badge.offset(x: 4, y: 4) }
                Text(row.browser.name)
                    .font(.caption)
                    .lineLimit(1)
                    .foregroundStyle(on ? .primary : .secondary)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 8)
            .background(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(hovering ? Color.primary.opacity(0.06) : .clear)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help(help)
        .accessibilityValue(on ? "On" : "Off")
    }

    @ViewBuilder private var badge: some View {
        let symbol =
            !on ? "circle" : row.state == .blocked ? "exclamationmark.triangle.fill" : "checkmark.circle.fill"
        Image(systemName: symbol)
            .font(.system(size: 16, weight: .semibold))
            .foregroundStyle(!on ? Color.secondary : row.state == .blocked ? .orange : .green)
            .background(Circle().fill(Color(nsColor: .windowBackgroundColor)).padding(1))
    }

    private var help: String {
        if row.state == .blocked {
            return "macOS blocks Apple Passwords in \(row.browser.name) until Apple approves it."
        }
        if !row.sharedWith.isEmpty {
            return "Shares its connection with \(row.sharedWith.formatted(.list(type: .and)))."
        }
        return ""
    }
}

private struct AskTile: View {
    let url: URL
    @State private var hovering = false

    var body: some View {
        Link(destination: url) {
            VStack(spacing: 6) {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(Color.secondary.opacity(0.5), style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
                    .frame(width: 40, height: 40)
                    .overlay { Image(systemName: "plus").foregroundStyle(.secondary) }
                    .frame(width: 44, height: 44)
                Text("Other").font(.caption).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 8)
            .background(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(hovering ? Color.primary.opacity(0.06) : .clear)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help("Ask for your browser on GitHub")
    }
}

/// The browser's own icon, found by its bundle identifier.
struct BrowserIcon: View {
    let bundleID: String?

    var body: some View {
        if let bundleID, let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID) {
            Image(nsImage: NSWorkspace.shared.icon(forFile: url.path)).resizable()
        } else {
            Image(systemName: "globe").resizable().scaledToFit().foregroundStyle(.secondary).padding(6)
        }
    }
}

/// Apple's Passwords app icon (macOS 15 and later), or a key where there's no such app.
struct PasswordsIcon: View {
    private static let app = "/System/Applications/Passwords.app"

    var body: some View {
        if FileManager.default.fileExists(atPath: Self.app) {
            Image(nsImage: NSWorkspace.shared.icon(forFile: Self.app)).resizable()
        } else {
            Image(systemName: "key.fill")
                .resizable()
                .scaledToFit()
                .padding(9)
                .foregroundStyle(.white)
                .background(RoundedRectangle(cornerRadius: 9).fill(.gray.gradient))
                .padding(3)
        }
    }
}

/// A browser just connected, shown the way the extension's setup shows it: the browser and the
/// password manager (Passwords, or Strongbox's tile), a dashed line between them that fills in from
/// both ends, and a check where the two halves meet. Plays once as it appears; still, with Reduce
/// Motion. A banner with `dismiss`; without, the picture at the top of a screen.
struct ConnectedBanner: View {
    let title: String
    /// The browser's app, for its icon; nil shows a globe (every browser at once).
    let bundleID: String?
    var provider: Provider = .apple
    var dismiss: (() -> Void)?

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var linked = false
    @State private var checked = false
    @State private var titled = false

    var body: some View {
        VStack(spacing: 10) {
            HStack(spacing: 6) {
                BrowserIcon(bundleID: bundleID).frame(width: 40, height: 40)
                half(from: .leading)
                Image(systemName: "checkmark.circle.fill")
                    .font(.system(size: 22))
                    .symbolRenderingMode(.palette)
                    .foregroundStyle(.white, .green)
                    .scaleEffect(checked ? 1 : 0.2)
                    .opacity(checked ? 1 : 0)
                    .symbolEffect(.bounce, value: checked)
                half(from: .trailing)
                if provider == .apple {
                    PasswordsIcon().frame(width: 40, height: 40)
                } else {
                    ProviderTile(provider: provider, size: 40)
                }
            }
            .frame(width: 230)
            .scaleEffect(dismiss == nil ? 1.6 : 1)
            .padding(.vertical, dismiss == nil ? 16 : 0)
            if dismiss != nil {
                Text(title)
                    .font(.headline)
                    .opacity(titled ? 1 : 0)
                    .offset(y: titled ? 0 : 4)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, dismiss == nil ? 0 : 14)
        .overlay(alignment: .topTrailing) {
            if let dismiss {
                Button(action: dismiss) {
                    Image(systemName: "xmark").foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
                .help("Dismiss")
                .padding(12)
            }
        }
        .background(RoundedRectangle(cornerRadius: 12).fill(Color.green.opacity(dismiss == nil ? 0 : 0.12)))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .task { await play() }
    }

    /// Half the line: dashes (not connected yet), filled in from its icon's side.
    private func half(from edge: HorizontalEdge) -> some View {
        let anchor: UnitPoint = edge == .leading ? .leading : .trailing
        return ZStack {
            DashedLine()
                .stroke(.secondary.opacity(0.5), style: StrokeStyle(lineWidth: 1.5, dash: [4, 4]))
                .opacity(linked ? 0 : 1)
            Capsule()
                .fill(Color.green.opacity(0.8))
                .frame(height: 2)
                .scaleEffect(x: linked ? 1 : 0, anchor: anchor)
        }
        .frame(height: 2)
    }

    private func play() async {
        if reduceMotion {
            linked = true
            checked = true
            titled = true
            return
        }
        try? await Task.sleep(for: .milliseconds(350))
        withAnimation(.easeInOut(duration: 0.6)) { linked = true }
        try? await Task.sleep(for: .milliseconds(550))
        withAnimation(.spring(response: 0.4, dampingFraction: 0.55)) { checked = true }
        try? await Task.sleep(for: .milliseconds(150))
        withAnimation(.easeOut(duration: 0.35)) { titled = true }
    }
}

/// A straight line across the middle of its frame.
private struct DashedLine: Shape {
    func path(in rect: CGRect) -> Path {
        Path { path in
            path.move(to: CGPoint(x: rect.minX, y: rect.midY))
            path.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
        }
    }
}

/// The fingerprint, or the Mac's lock, then the six-digit code filling in by itself.
struct CodeScene: View {
    let words: UnlockWords
    private static let digits = Array("482913")

    var body: some View {
        PhaseAnimator(Array(0...8)) { phase in
            HStack(spacing: 20) {
                Image(systemName: words.symbol)
                    .font(.system(size: 52, weight: .light))
                    .foregroundStyle(phase >= 1 ? (words.isTouchID ? Color.pink : Color.accentColor) : Color.secondary)
                    .scaleEffect(phase == 1 ? 1.08 : 1)
                HStack(spacing: 5) {
                    ForEach(0..<6, id: \.self) { index in
                        let shown = phase >= index + 2
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .fill(Color(nsColor: .controlBackgroundColor))
                            .stroke(
                                shown ? Color.accentColor.opacity(0.6) : Color(nsColor: .separatorColor),
                                lineWidth: shown ? 1.5 : 1
                            )
                            .frame(width: 26, height: 34)
                            .overlay {
                                Text(String(Self.digits[index]))
                                    .font(.system(size: 17, weight: .semibold, design: .rounded))
                                    .opacity(shown ? 1 : 0)
                            }
                    }
                }
            }
        } animation: { phase in
            switch phase {
            case 0: .easeInOut(duration: 0.8)
            case 1: .spring(duration: 0.5)
            case 8: .easeOut(duration: 1.6)
            default: .easeOut(duration: 0.15)
            }
        }
        .frame(height: 80)
        .accessibilityHidden(true)
    }
}

/// An email field on a sign-up form, with the user's addresses offered under it.
struct EmailScene: View {
    var body: some View {
        PhaseAnimator([false, true]) { open in
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 8) {
                    Image(systemName: "envelope").foregroundStyle(.secondary)
                    Rectangle().fill(Color.primary).frame(width: 1.5, height: 14).opacity(open ? 1 : 0)
                    Spacer()
                }
                .padding(.horizontal, 10)
                .frame(height: 30)
                .background(
                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                        .fill(Color(nsColor: .controlBackgroundColor))
                        .stroke(open ? Color.accentColor : Color(nsColor: .separatorColor), lineWidth: open ? 2 : 1))
                VStack(spacing: 0) {
                    suggestion(highlighted: true)
                    suggestion(highlighted: false)
                }
                .padding(4)
                .background(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(Color(nsColor: .controlBackgroundColor))
                        .shadow(color: .black.opacity(0.15), radius: 6, y: 2)
                )
                .opacity(open ? 1 : 0)
                .offset(y: open ? 0 : -4)
            }
            .frame(width: 220)
        } animation: { open in
            open ? .easeOut(duration: 0.25).delay(0.6) : .easeIn(duration: 0.2).delay(2.2)
        }
        .frame(height: 112, alignment: .top)
        .accessibilityHidden(true)
    }

    private func suggestion(highlighted: Bool) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "person.crop.circle.fill")
                .font(.title2)
                .foregroundStyle(highlighted ? .white : .secondary)
            VStack(alignment: .leading, spacing: 4) {
                Capsule().frame(width: 104, height: 6).opacity(highlighted ? 0.9 : 0.35)
                Capsule().frame(width: 64, height: 6).opacity(highlighted ? 0.6 : 0.2)
            }
            .foregroundStyle(highlighted ? Color.white : Color.primary)
            Spacer()
        }
        .padding(6)
        .background(
            RoundedRectangle(cornerRadius: 5, style: .continuous)
                .fill(highlighted ? Color.accentColor : .clear))
    }
}

/// A titled group of rows on a light card, like System Settings.
struct Card<Content: View>: View {
    var title: String?
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let title {
                Text(title).font(.headline).padding(.leading, 2)
            }
            VStack(alignment: .leading, spacing: 0) { content }
                .padding(.horizontal, 12)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(Color(nsColor: .controlBackgroundColor))
                        .stroke(Color(nsColor: .separatorColor), lineWidth: 0.5))
        }
    }
}

/// A row as in System Settings: a symbol on a colored tile, a name, and its control on the right.
struct SettingRow<Control: View>: View {
    let symbol: String
    let tint: Color
    let title: String
    /// A line under the title.
    let detail: String?
    /// Where the row leads when clicked, like the System Settings page for what it allows.
    let open: (() -> Void)?
    let control: Control
    @State private var hovering = false

    init(
        symbol: String, tint: Color, title: String, detail: String? = nil, open: (() -> Void)? = nil,
        @ViewBuilder control: () -> Control
    ) {
        self.symbol = symbol
        self.tint = tint
        self.title = title
        self.detail = detail
        self.open = open
        self.control = control()
    }

    var body: some View {
        if let open {
            Button(action: open) { row }
                .buttonStyle(.plain)
                .onHover { hovering = $0 }
                .background(
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .fill(hovering ? Color.primary.opacity(0.05) : .clear)
                        .padding(.horizontal, -6)
                        .padding(.vertical, 2)
                )
                .help("Open in System Settings")
        } else {
            row
        }
    }

    private var row: some View {
        HStack(spacing: 10) {
            RoundedRectangle(cornerRadius: 6, style: .continuous)
                .fill(tint.gradient)
                .frame(width: 24, height: 24)
                .overlay {
                    Image(systemName: symbol)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(.white)
                }
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                if let detail {
                    Text(detail)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 8)
            control
        }
        .frame(minHeight: 28)
        .padding(.vertical, 8)
        .contentShape(Rectangle())
    }
}

/// A permission macOS gave: the row it's on leads to System Settings, where it can be taken back.
struct AllowedLabel: View {
    var body: some View {
        HStack(spacing: 6) {
            Label("Allowed", systemImage: "checkmark.circle.fill")
                .labelStyle(StatusLabelStyle(color: .green))
                .foregroundStyle(.secondary)
            Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.tertiary)
        }
    }
}

/// A label whose icon alone is colored: a status dot or mark next to plain text.
struct StatusLabelStyle: LabelStyle {
    let color: Color

    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 4) {
            configuration.icon.foregroundStyle(color).imageScale(.small)
            configuration.title
        }
    }
}

extension Color {
    init(hex: UInt32) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255)
    }
}
