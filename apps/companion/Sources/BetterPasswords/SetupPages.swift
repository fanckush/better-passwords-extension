import AppKit
import CompanionCore
import ServiceManagement
import SwiftUI

/// The setup window's screens. Each says one thing, shows it, and has one main button.
extension SetupView {
    /// Step 0: only Apple Passwords needs this app, so it asks first.
    var intro: some View {
        Screen(title: "Which password manager do you use?") {
            Image(nsImage: NSApp.applicationIconImage)
                .resizable()
                .frame(width: 80, height: 80)
        } content: {
            HStack(spacing: 12) {
                ProviderCard(provider: .apple) { go(.browsers, animated: false) }
                ProviderCard(provider: .bitwarden) { go(.bitwarden, animated: false) }
            }
        }
    }

    /// Not a dead end: someone using both goes on to Apple Passwords from here.
    var bitwarden: some View {
        Screen(
            back: PageAction("Back") { go(.intro) },
            title: "Bitwarden doesn't need this app",
            subtitle: "The extension does it all on its own.",
            secondary: PageAction("I Also Use Apple Passwords") { go(.browsers) },
            primary: PageAction("Quit") { NSApp.terminate(nil) }
        ) {
            ProviderTile(provider: .bitwarden, size: 80)
        }
    }

    var browsers: some View {
        Screen(
            back: PageAction("Back") { go(.intro) },
            step: 1,
            title: "Connect your browsers",
            subtitle: model.installedBrowsers.isEmpty
                ? "No supported browser found." : "Pick the ones you use Apple Passwords in.",
            primary: PageAction("Connect", disabled: picked.isEmpty) {
                model.connect(picked: picked)
                go(.touchID)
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
            title: "Unlock with Touch ID",
            subtitle: waiting
                ? (needsLoginItems
                    ? "Allow Better Passwords in Login Items." : "Turn on Better Passwords in Accessibility.")
                : "No more typing the code from your Mac.",
            note: model.touchIDOn ? nil : "macOS asks for Accessibility, used only to read that code.",
            secondary: model.touchIDOn ? nil : PageAction("Not Now") { go(.emails) },
            primary: model.touchIDOn
                ? PageAction("Continue") { go(.emails) }
                : waiting
                    ? PageAction("Open System Settings") {
                        if needsLoginItems {
                            SMAppService.openSystemSettingsLoginItems()
                        } else {
                            SystemSettings.open(.accessibility)
                        }
                    }
                    : PageAction("Turn On") {
                        askedForTouchID = true
                        model.turnOnTouchID()
                    }
        ) {
            CodeScene()
        }
    }

    var emails: some View {
        Screen(
            back: PageAction("Back") { go(.touchID) },
            step: 3,
            title: "Suggest your email addresses",
            subtitle: "On sign-up forms, from your contact card.",
            note: model.emailsOn ? nil : "Optional. macOS asks for Contacts.",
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

            // everything below is Apple Passwords': the same tile as on the intro and in the extension
            ProviderHeading()
                .padding(.bottom, -4)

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

            Card(title: "Features") {
                SettingRow(
                    symbol: "touchid", tint: .pink, title: "Touch ID unlock",
                    open: model.touchIDOn ? { SystemSettings.open(.accessibility) } : nil
                ) {
                    if model.touchIDOn {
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
