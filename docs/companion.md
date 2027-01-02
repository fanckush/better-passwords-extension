# Companion app

The companion is an optional Mac app (`apps/companion`, Swift). With it, the extension unlocks Apple Passwords with Touch ID or your Mac's password instead of asking you to type the 6-digit code, and Bitwarden without the master password. What it's called on screen follows the Mac: see [How the Mac checks it's you](#how-the-mac-checks-its-you). Without it, password filling and generation still work: through the setup script for Apple Passwords, on its own for Bitwarden. Contact email suggestions also need the companion; the agent reads the contact card only for a browser running Apple's helper.

Neither can replace the code in Apple's protocol: the code is the pairing password. Instead, after macOS checked it's you (the first time in a browser and after locking; [unasked](#connecting-without-asking) otherwise), the companion reads the code off Apple's own window and hands it to the extension. That needs the Accessibility permission, which the companion holds so that the browser never needs it.

## Pieces

```
extension ── sendNativeMessage ──► better-passwords-host      (launched by the browser)
                                        │ XPC, both sides check code signatures
                                        ▼
                                   BetterPasswords --agent      (launched by launchd on demand)
                                        │ macOS's check, then Accessibility
                                        ▼
                                   Apple's helper window (the browser's own copy)
```

| Part                      | What it does                                                                                                                |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `BetterPasswords` (setup) | The app you open. Connects your browsers (writes host manifests), turns on the agent, and asks for Accessibility.           |
| `BetterPasswords --agent` | Same executable, started by launchd when the host connects. Holds the Accessibility permission. Quits after a quiet minute. |
| `better-passwords-host`   | The native-messaging host the browser launches. No permissions; it only relays to the agent.                                |
| `CompanionCore`           | Everything testable: framing, code parsing, process checks, manifests.                                                      |

The setup window and the agent are one executable with one signature. That's why the Accessibility permission you grant in setup also covers the agent, and why System Settings lists it as "Better Passwords".

## Why the agent can't be pointed at the wrong window

The host sends no arguments. The agent works everything out from what the kernel tells it:

1. **Who is asking.** The XPC connection must come from our signed host.
   - Release builds require our Developer ID team.
   - Ad-hoc development builds pin the host's exact cdhash, which `scripts/bundle.sh` writes into `Info.plist`.
   - With neither, the agent refuses every connection.
2. **Which browser.** It looks up the browser as the parent of the connecting host process.
3. **Which helper.** It accepts only processes that:
   - are children of that browser,
   - run from Apple's helper path, and
   - satisfy `anchor apple and identifier "com.apple.PasswordManagerBrowserExtensionHelper"`.
4. **You.** It requires Touch ID or your Mac's login password, whichever macOS asks for. Not when [connecting without asking](#connecting-without-asking), which is stricter about the browser instead.
5. **What it returns.** It returns only six digits, and only if exactly one code is visible. It re-checks the helpers on every read.

Steps 1 to 3 also guard the contact card: the agent reads it only for a browser running Apple's helper. Any program can run our signed host itself and so pass step 1, but macOS lets only browsers start Apple's helper, so step 3 stops it. Without that, any program could read the "Me" card's emails without Contacts permission.

The host checks the agent too: release builds require our team, and development builds require our identifier. The host sends nothing secret to the agent. A fake agent could at worst supply a wrong code, which fails the SRP handshake.

## Connecting without asking

Apple's helper forgets the pairing whenever its connection closes: the browser quit, the last window of a Chrome profile closed, the extension updated. Asking for Touch ID or the Mac's password each time wears people out, and Safari doesn't: it fills for whoever uses the unlocked Mac, and macOS asks for Touch ID at the fill if the Mac has it and that's on. We do the same. The user confirms once, then the app enters the code unasked.

**When.** `QuietConnect` (`src/accounts/apple/quiet.ts`) decides, and asks as before unless all of this holds:

- The user confirmed with Touch ID or the Mac's password once in this browser profile, for the app to enter the code. Typing the code doesn't count.
- The user didn't lock, and neither did "Lock when your Mac locks". That's remembered on disk, so closing the browser doesn't get around it. The next unlock asks, and clears it.
- The app is new enough (protocol version 12), and the browser is a known one, signed as that browser, as for unlock keys.

It happens when the popup opens, when the menu's Unlock row is clicked, or right after the extension restarted for an update while Apple Passwords was unlocked ([architecture.md](architecture.md)), never because a page loaded or focused a field. It's the same on every Mac. Without Touch ID, macOS doesn't ask at the fill either, so there anyone at the unlocked Mac can fill a login, as in Safari; Lock and "Lock when your Mac locks" are for who doesn't want that. If it fails, a code is shown to type, and it isn't tried again by itself.

**The code window.** The helper has no way to pair without showing it. The extension first sends `watch-code`; once the agent is watching, it has the code shown, then gets it with a quiet `read-code`. The agent hides the helper as soon as it has a window (it can't be hidden before), which leaves the window on screen for about 10 to 20 ms. Afterwards the helper is shown again, so a code meant to be typed is never hidden.

**What it trusts.** The app can't check for itself that the user confirmed before, or didn't lock: it takes the extension's word.

## Updates

Few people open the app again after setup, so the agent updates it (`BackgroundUpdate` in `UpdateCheck.swift`). Once a day, when it has been quiet for a minute and is about to quit, it runs Sparkle without a window: look, download, verify, replace the app. Then it quits, and launchd starts the new version for the browser's next request. macOS knows the agent by our team's signature, so it stays registered and keeps its permissions.

**Update Automatically**, in the app's menu, is the one setting. It writes both of Sparkle's (`SUEnableAutomaticChecks` and `SUAutomaticallyUpdate`), so off means the app doesn't look either. **Check for Updates…** works in both cases.

| Situation | What happens |
|---|---|
| A request comes in during the update | It's answered, and the agent quits after it |
| The app's window is open | Sparkle's installer waits and replaces the app once it's closed |
| This user may not replace the app | The version is kept (`latestVersion`), and the popup's home and the app offer it |
| "Automatically download and install updates" unticked in Sparkle's window | The same: it's offered, not installed |
| Offline, or the download fails | It tries again after an hour |
| Update Automatically is off | It doesn't look, and nothing is offered |
| The app is too old for the extension (`OLDEST_WORKING_VERSION` in `companion.ts`) | The popup's home asks for the update, whatever the setting |
| A development build, or an app outside Applications | It never updates |

## Building and trying it

Sign local builds with an Apple Development certificate and install them in /Applications:

```sh
cd apps/companion
swift test
scripts/bundle.sh --sign "Apple Development: Your Name (XXXXXXXXXX)"
ditto "dist/Better Passwords.app" "/Applications/Better Passwords.app" && rm -rf dist/*.app
open "/Applications/Better Passwords.app"
```

Why both:

- **The certificate:** macOS ties the background agent's registration and the Accessibility and Contacts permissions to the app's signature. A team-signed build keeps them across rebuilds. An ad-hoc build (`scripts/bundle.sh` without `--sign`) is a new app every time: the old registration then fails with "Launch Constraint Violation", and the permissions must be granted again.
- **/Applications:** a single copy in a fixed place. Replacing an app in place, or having two copies with the same identity, can leave macOS checking the agent against an older build.

In the window:

1. Pick **Apple Passwords** or **Bitwarden**.
2. Pick your browsers and click **Connect**. This writes the bridge manifest (the same one as `scripts/setup-mac.sh`) and the companion's manifest for each one. Browsers you leave out aren't connected later on their own.
3. Click **Turn On** for **Enter the 6-digit code automatically** (Apple Passwords), or for Touch ID unlock, Mac password unlock on a Mac without Touch ID (Bitwarden). This registers the background agent (macOS may ask you to allow it in Login Items). For Apple Passwords it also asks for Accessibility; Bitwarden doesn't need it, and its setup ends here.
4. Apple Passwords only, optionally: click **Allow** for email suggestions. The extension then suggests the emails on your contact card ("Me") in email fields. They are read when the extension asks, kept in the extension's memory for ten minutes, and never stored.

Once set up, the app opens on an overview where you can change each of these.

Reload the extension. Its popup now unlocks Apple Passwords this way, and so does the inline menu. For Bitwarden, click its tile at the bottom of the popup while unlocked, and turn on **Touch ID unlock** or **Mac password unlock**.

To see the app as on another kind of Mac, open it with `--check` and a state from the table below, like `--check password`. Only words and pictures change, not what macOS asks for.

To go through the setup steps again without removing anything, quit the app and open it with `--intro`: `open -a "/Applications/Better Passwords.app" --args --intro`. Each step still does what it says (Connect writes manifests, Turn On registers the agent).

If the agent won't start, `launchctl print gui/$(id -u)/io.github.fanckush.betterpasswords.agent` shows why. "Launch Constraint Violation" in a crash report means a stale registration: click **Remove Setup**, then set up again. A rebuilt app also re-registers by itself when its window opens.

Signed releases: `scripts/bundle.sh --version 1.2.3 --sign "Developer ID Application: …"`, then notarize. See [release.md](release.md).

## How the Mac checks it's you

Not every Mac has Touch ID, and one that does can't always use it. The agent says which it is now (`UserCheck`, `userCheck` in `hello` since protocol 11), and both the app and the extension name and draw unlocking after it (for Apple Passwords the setting is always "Enter the 6-digit code automatically", as that's what the app does):

| `userCheck` | The Mac | Words |
|---|---|---|
| `touch-id` | a fingerprint is enrolled and the sensor works | Touch ID unlock, fingerprint icon |
| `touch-id-away` | has Touch ID, but the lid is closed, its keyboard is disconnected, or it's locked after failed tries | Touch ID unlock, and that it isn't available right now |
| `password` | no Touch ID, or no fingerprint enrolled | Mac password unlock, lock icon, no word of Touch ID |
| `none` | the user has no login password | nothing to unlock with: the code or the master password |
| missing | no app, or one from before protocol 11 | "Touch ID or your Mac's password" |

macOS doesn't always tell a closed lid from a Mac without a sensor. So the agent remembers that Touch ID worked on this Mac model (`touchIDSeenOn`), and takes "not available" there as away. The state changes while running, so the extension asks again when the popup opens and before it unlocks.

Apple Passwords and passkeys of accounts that allow it take whichever macOS offers. Bitwarden's fingerprint-only keys don't:

## Bitwarden without the master password

Bitwarden's vault opens with the user key, which the master password unwraps. The companion gives the extension a second way to it, without ever holding it:

1. **Turning on** (the switch on the account's page in the popup, while unlocked): the extension makes a random 64-byte key `K` and sends it with `keep-unlock-key`. The agent has macOS check it's the user, then keeps `K` in the login keychain (`io.github.fanckush.betterpasswords.unlock`, named `<browser bundle ID>/<account id>`) with the fingerprints' state (`evaluatedPolicyDomainState`), or a mark that the Mac's password does too. The extension stores the user key encrypted with `K` (EncString type 2) and a SHA-256 of the user key, in the account's record.
2. **Unlocking** (`unlock-key`): the agent asks for what the key takes, and returns `K`. The extension decrypts the user key, checks its hash, and opens the vault.
3. **Turning off**, or removing the account: the extension drops its copy and sends `forget-unlock-key`.

The rules:

- **A key takes a fingerprint only, unless the user allowed the Mac's password** (`macPassword` in `keep-unlock-key`). On a Mac with Touch ID that's a second switch, "Also allow Mac password"; without Touch ID it's the only way, "Mac password unlock". Both say that anyone who knows the Mac's password can open the vault, and neither is ever preselected.
- **Never silently**: a key kept for a fingerprint doesn't start taking the password when Touch ID goes away. Changing the switch keeps a new key, after macOS's check.
- **"Use Master Password"** in macOS's prompt goes back to the extension's box. A fingerprint-only key while Touch ID can't be used answers `no-biometrics`. A key the keychain won't save answers `keychain`.
- **Fingerprints changed**: the agent forgets a fingerprint-only `K` and answers `touch-id-changed`. The extension turns it off and asks for the master password. A key that takes the password stays: adding a finger needs that password anyway.
- **The copy no longer matches** (Bitwarden key rotation, another account signed in, a key from another profile): the hash check fails, and it turns itself off. Signed out by Bitwarden and in again to the same account, it stays on.
- **Which browser**: the agent names keys by the host's parent, which must be a browser in our list and pass `anchor apple generic and identifier "<its bundle ID>"`. The extension never says which browser it is. Apple's helper needn't run, unlike for the pairing code.
- **Only the agent can read the keys**: the login keychain trusts the app that made an item (by its designated requirement, so updates signed by our team keep access). The data-protection keychain would need a provisioning profile for Developer ID builds.
- **Old and new together**: the extension asks an app from before protocol 11 for fingerprint keys only. An app from before it that finds a key with the password's mark sees other fingerprints than its own, and forgets it.

Right after signing in on the setup page, a Mac that can do this asks how Bitwarden should unlock (`src/ui/bitwarden-unlock.ts`). Touch ID is recommended there when the Mac has it; the Mac's password never is. It turns on if the app is ready; otherwise a step explains the app with a diagram, links to it (download, open, or update, by state) and turns it on once the app answers.

In the popup, a button (a fingerprint, or a lock) sits next to Bitwarden's master password. With it on, it unlocks. With the app ready but it off, it says one password unlock turns it on, and that unlock does. Without the app (or with it not set up, or old), it opens a panel in place with the one step to take, and the diagram under "How It Works" for whoever asks; "Don't Show Again" hides the button until the app is ready (`companionTouchIdHint`).

What the extension shows, by the companion's state (`Companion.unlockKeysState`, from `hello`):

| State | Means | Popup |
|---|---|---|
| `ready` | agent on, protocol ≥ 6, macOS can check it's the user | the switches (greyed while locked and off: they need the open vault) |
| `cant-check` | the Mac has no login password | switch greyed: set a password for the Mac first |
| `unsupported-browser` | the agent won't give keys to this browser (unknown, or not validly signed, like a self-built Chromium) | switch greyed: "doesn't work in this browser" |
| `outdated` | an app from before this, or one from before protocol 11 on a Mac without Touch ID | switch greyed, **Update Available…** |
| `needs-setup` | installed, agent off | greyed, **Finish Setting Up** |
| `not-installed` | no host registered | greyed, **Get the App** |
| `unavailable` | not a Mac | nothing |

`hello` asks the agent about the calling browser too (`browserSupported`), so the switch is only offered where a key can be given.

The switches show whether the account keeps its copy, and what its key takes, not a stored setting: a copy dropped by itself (fingerprints changed, signed in to another account) shows as off. Once on, it can be turned off in any state, even without the app: that drops the copy, and asks the app to forget its key if it's there.

With it on but the app gone or its agent off, the account simply unlocks with the master password; the copy stays, and works again once the app is back.

Turning on makes the copy first, then has the app keep the key, then saves the copy. If the account was removed or replaced while macOS asked, or saving fails, it asks the app to forget the key again, so the keychain isn't left with one nothing uses.

## Hide My Email

`create-hide-my-email` (protocol 8) shows Apple's own Hide My Email sheet, with the Mac's iCloud account, and returns the address. It needs neither Accessibility nor Touch ID: the user decides in the sheet.

- **A process of its own.** The sheet's classes are private to macOS (`AKPrivateEmailContext` and `AKPrivateEmailUIProviderImp`, in AuthKit and AuthKitUI). The agent starts its own executable again with `--hide-my-email <hostname>` for each request, so a failure in Apple's code can't take down the agent. Every class is looked up before use.
- **Whether it's offered.** `hello` says `hideMyEmail: true` when the classes are there and the Mac has an iCloud account (`--check-hide-my-email`, about 0.1 s). On macOS 27.0, AuthKit doesn't name the account to other apps, so its ID is read from Apple's diagnostic tool, `otctl status --json`. If that stops working, the extension offers the icloud.com sign-in only.
- **Who may ask.** A browser in our list, validly signed, as for unlock keys. One sheet at a time (`busy`). It closes after five minutes, or when the browser or the host goes away.
- **The name in iCloud.** Apple's server refuses dots, so `example.com` is listed as `example-com`, and a real dash is doubled (`my-site.com` is `my--site-com`). The extension finds the address again by that name once signed in to icloud.com. `HideMyEmail.label(for:)` and the extension's `sheetLabel` must agree.
- **Dismissed or failed.** Apple gives the same error for a cancelled sheet and for an alert dismissed inside it. Both answer `cancelled`, and the menu goes back to its rows.

Seen working on macOS 27.0.1. Not tested on 27.3, on older systems, or without iCloud+.

## Known limits

- macOS reports Apple's helper at its real location (`/System/Volumes/Preboot/Cryptexes/…`), behind the `/System/Cryptexes` link. Both are accepted; the code-signature check is what matters.
- The agent finds the browser through its parent process. A browser that launches native hosts through an intermediate process would not work. Chromium browsers and Firefox launch hosts directly.
- **Remove Setup** in the app removes the browser connections, the agent, and the Accessibility and Contacts permissions (through `tccutil reset`).
