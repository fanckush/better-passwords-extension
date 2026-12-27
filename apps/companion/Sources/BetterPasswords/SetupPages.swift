import AppKit
import CompanionCore
import ServiceManagement
import SwiftUI

/// The setup window's screens. Each says one thing, shows it, and has one main button.
extension SetupView {
    /// Step 0: the steps differ by password manager, so it asks first.
    var intro: some View {
        Screen(title: "Which password manager do you use?") {
            Image(nsImage: NSApp.applicationIconImage)
                .resizable()
                .frame(width: 80, height: 80)
        } content: {
            HStack(spacing: 12) {
                ProviderCard(provider: .apple) {
                    provider = .apple
                    go(.browsers, animated: false)
                }
                ProviderCard(provider: .bitwarden) {
                    provider = .bitwarden
                    go(.browsers, animated: false)
                }
                ProviderCard(provider: .strongbox) {
                    provider = .strongbox
                    go(.browsers, animated: false)
                }
            }
        }
    }

    /// Bitwarden without its master password: only the agent, which keeps the keys. The switch is in the extension.
    var bitwarden: some View {
        let waiting = model.agentStatus == .requiresApproval
        return Screen(
            back: PageAction("Back") { go(.browsers) },
            step: 2,
            steps: 2,
            title: model.words.bitwardenTitle,
            subtitle: waiting
                ? "Allow Better Passwords in Login Items."
                : model.words.bitwardenSubtitle,
            note: model.words.problem ?? (model.bitwardenTouchIDOn ? nil : "Then turn it on in the extension's popup."),
            secondary: model.bitwardenTouchIDOn ? nil : PageAction("Not Now") { finish() },
            primary: model.bitwardenTouchIDOn
                ? PageAction("Done") { finish() }
                : waiting
                    ? PageAction("Open System Settings") { SMAppService.openSystemSettingsLoginItems() }
                    : PageAction("Turn On") { model.enableAgent() }
        ) {
            BitwardenUnlockScene(words: model.words)
        }
    }

    /// Strongbox's step: nothing to turn on here. The extension asks the app to connect it. Opened
    /// from the extension's Strongbox setup, that browser is connected already, and the rest goes on
    /// there.
    @ViewBuilder var strongbox: some View {
        if let linked = linkedBrowser {
            Screen(
                title: "\(linked.name) is connected",
                subtitle: "Finish adding Strongbox in \(linked.name).",
                secondary: PageAction("Connect Other Browsers") { go(.browsers) },
                primary: PageAction("Done") { finish() }
            ) {
                ConnectedBanner(title: "\(linked.name) is connected", bundleID: linked.bundleID, provider: .strongbox)
            }
        } else {
            Screen(
                back: PageAction("Back") { go(.browsers) },
                step: 2,
                steps: 2,
                title: "Add Strongbox in the extension",
                subtitle: "Open the extension and pick Strongbox.",
                note: "Needs Strongbox Pro with Browser AutoFill turned on.",
                primary: PageAction("Done") { finish() }
            ) {
                StrongboxExtensionScene()
            }
        }
    }

    var browsers: some View {
        // from the Strongbox step of a browser the extension connected: the others, and back there
        let others = linkedBrowser != nil && provider == .strongbox
        return Screen(
            back: PageAction("Back") { go(others ? .strongbox : .intro) },
            step: others ? nil : 1,
            steps: provider == .apple ? 3 : 2,
            title: others ? "Connect other browsers" : "Connect your browsers",
            subtitle: model.installedBrowsers.isEmpty
                ? "No supported browser found." : "Pick the ones you use \(provider.name) in.",
            primary: PageAction("Connect", disabled: picked.isEmpty) {
                model.connect(picked: picked)
                switch provider {
                // without a password on this Mac, there's nothing to unlock with
                case .apple: go(model.words.isPossible ? .touchID : .emails)
                case .bitwarden: if model.words.isPossible { go(.bitwarden) } else { finish() }
                case .strongbox: go(.strongbox)
                }
            }
        ) {
            EmptyView()
        } content: {
            BrowserGrid(rows: model.browserRows, isOn: { picked.contains($0.browser.name) }) { row in
                // browsers sharing a connection can only be picked together
                let names = Set([row.browser.name] + row.sharedWith)
                if picked.contains(row.browser.name) { picked.subtract(names) } else { picked.formUnion(names) }
            }
        }
    }

    var touchID: some View {
        let waiting = askedForTouchID && !model.touchIDOn
        let needsLoginItems = model.agentStatus == .requiresApproval
        return Screen(
            back: PageAction("Back") { go(.browsers) },
            step: 2,
            title: model.words.appleTitle,
            subtitle: waiting
                ? (needsLoginItems
                    ? "Allow Better Passwords in Login Items."
                    : SystemSettings.perAppControl
                        ? "Follow the steps in System Settings." : "Turn on Better Passwords in Accessibility.")
                : model.words.appleSubtitle,
            note: model.touchIDOn
                ? nil
                : SystemSettings.perAppControl
                    ? "You allow this in System Settings. The app only reads that code."
                    : "macOS will ask for Accessibility. The app only reads that code.",
            secondary: model.touchIDOn ? nil : PageAction("Not Now") { go(.emails) },
            primary: model.touchIDOn
                ? PageAction("Continue") { go(.emails) }
                : waiting
                    ? PageAction("Open System Settings") {
                        if needsLoginItems {
                            SMAppService.openSystemSettingsLoginItems()
                        } else {
                            PermissionGuide.shared.show()
                        }
                    }
                    : PageAction("Turn On") {
                        askedForTouchID = true
                        model.turnOnTouchID()
                    }
        ) {
            CodeScene(words: model.words)
        }
    }

    var emails: some View {
        Screen(
            back: PageAction("Back") { go(model.words.isPossible ? .touchID : .browsers) },
            step: 3,
            title: "Suggest your email addresses",
            subtitle: "Sign-up forms suggest the addresses on your contact card.",
            note: model.emailsOn ? nil : "macOS will ask for access to your contacts.",
            secondary: model.emailsOn ? nil : PageAction("Not Now") { finish() },
            primary: model.emailsOn
                ? PageAction("Continue") { finish() }
                : PageAction(model.contactsDenied ? "Open System Settings" : "Allow") { model.turnOnEmails() }
        ) {
            EmailScene()
        }
    }

    /// Once set up: the same browsers and features as the steps, each changed in place.
    var overview: some View {
        VStack(alignment: .leading, spacing: 20) {
            HStack(spacing: 12) {
                // app icons have a margin of a tenth of their size: line the drawn icon up with the cards
                Image(nsImage: NSApp.applicationIconImage)
                    .resizable()
                    .frame(width: 52, height: 52)
                    .padding(.leading, -5)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Better Passwords").font(.title2.bold())
                    // whether it works in a browser at all: Touch ID and emails have their own rows below
                    let connected = model.browserRows.contains { $0.state == .connected }
                    Label(connected ? "Connected" : "Not connected", systemImage: "circle.fill")
                        .labelStyle(StatusLabelStyle(color: connected ? .green : .red))
                        .foregroundStyle(.secondary)
                }
            }

            if let update = model.availableUpdate, Updater.shared.isRunning {
                Card {
                    SettingRow(symbol: "arrow.down", tint: .gray, title: "Version \(update) is available") {
                        Button("Update…") { Updater.shared.checkForUpdates() }
                    }
                }
            }

            Card(title: "Browsers") {
                if model.installedBrowsers.isEmpty {
                    Text("No supported browser found.")
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 12)
                }
                BrowserGrid(rows: model.browserRows, isOn: { $0.state == .connected || $0.state == .blocked }) {
                    row in
                    if row.state == .connected || row.state == .blocked {
                        model.disconnect(row.browser)
                    } else {
                        model.connect(row.browser)
                    }
                }
                .padding(.vertical, 10)
            }

            // what's for each password manager, under the same tile as on the intro and in the extension
            ProviderHeading(provider: .apple)
                .padding(.bottom, -10)
            Card {
                SettingRow(
                    symbol: model.words.symbol, tint: model.words.tint, title: model.words.row,
                    detail: model.words.problem,
                    open: model.touchIDOn ? { SystemSettings.open(.accessibility) } : nil
                ) {
                    if !model.words.isPossible {
                        EmptyView()
                    } else if model.touchIDOn {
                        AllowedLabel()
                    } else if model.agentStatus == .requiresApproval {
                        Button("Allow in Login Items…") { SMAppService.openSystemSettingsLoginItems() }
                    } else {
                        Button("Turn On") { model.turnOnTouchID() }
                    }
                }
                Divider()
                SettingRow(
                    symbol: "envelope.fill", tint: .blue, title: "Email suggestions",
                    open: model.emailsOn ? { SystemSettings.open(.contacts) } : nil
                ) {
                    if model.emailsOn {
                        AllowedLabel()
                    } else {
                        Button(model.contactsDenied ? "Open System Settings" : "Turn On") { model.turnOnEmails() }
                    }
                }
            }

            ProviderHeading(provider: .bitwarden)
                .padding(.bottom, -10)
            // no permission of its own, so a state, not "Allowed": the switch per account is in the
            // extension, and the agent it needs is Apple's too (Login Items would turn off both)
            VStack(alignment: .leading, spacing: 6) {
                Card {
                    SettingRow(
                        symbol: model.words.symbol, tint: model.words.tint, title: model.words.row,
                        detail: model.words.isPossible ? nil : model.words.problem
                    ) {
                        if !model.words.isPossible {
                            EmptyView()
                        } else if model.bitwardenTouchIDOn {
                            Label("On", systemImage: "circle.fill")
                                .labelStyle(StatusLabelStyle(color: .green))
                                .foregroundStyle(.secondary)
                        } else if model.agentStatus == .requiresApproval {
                            Button("Allow in Login Items…") { SMAppService.openSystemSettingsLoginItems() }
                        } else {
                            Button("Turn On") { model.enableAgent() }
                        }
                    }
                }
                Text("Turn it on for each account in the extension's popup.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .padding(.leading, 2)
            }

            // nothing to turn on here: the extension asks the app to connect it
            if model.strongboxInstalled {
                VStack(alignment: .leading, spacing: 6) {
                    ProviderHeading(provider: .strongbox)
                    Text("Add it in the extension, in each browser.")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .padding(.leading, 2)
                }
            }

            if let error = model.lastError {
                Text(error).foregroundStyle(.red).font(.callout)
            }

            HStack {
                Button("Remove Setup…") { confirmingRemoval = true }
                Spacer()
                Button("Done") { NSApp.keyWindow?.close() }
                    .keyboardShortcut(.defaultAction)
            }
        }
    }

    /// Before anything else: the app has to be in Applications, where browsers and macOS find it.
    var move: some View {
        Screen(
            title: "Move to Applications",
            subtitle: "Better Passwords runs from your Applications folder.",
            note: moveError,
            secondary: PageAction("Quit") { NSApp.terminate(nil) },
            primary: PageAction("Move to Applications") {
                Task {
                    do {
                        try await AppLocation.moveToApplications()
                        NSApp.terminate(nil)
                    } catch {
                        moveError = error.localizedDescription
                    }
                }
            }
        ) {
            Image(nsImage: NSApp.applicationIconImage)
                .resizable()
                .frame(width: 80, height: 80)
        }
    }
}
