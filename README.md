# Better Passwords

[![CI](https://github.com/fanckush/better-passwords-extension/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/fanckush/better-passwords-extension/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/fanckush/better-passwords-extension?filter=extension-v*&label=GitHub%20release)](https://github.com/fanckush/better-passwords-extension/releases/latest)
[![Chrome Web Store](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Ffanckush%2Fbetter-passwords-extension%2Fbadges%2Fchrome.json)][chrome-web-store]
[![Firefox Add-ons](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Ffanckush%2Fbetter-passwords-extension%2Fbadges%2Ffirefox.json)][firefox-addons]
[![License: MIT](https://img.shields.io/github/license/fanckush/better-passwords-extension)](LICENSE)
[![macOS 14+](https://img.shields.io/badge/macOS-14%2B-informational)](#setup)
[![Windows 10+](https://img.shields.io/badge/Windows-10%2B-informational)](#on-windows)
[![Sponsor](https://img.shields.io/badge/Sponsor-%E2%9D%A4-ea4aaa?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/fanckush)

**Better password autofill for Chromium and Firefox based browsers. Works with Apple Passwords, Bitwarden and Strongbox (beta).**

## Why

I am honestly sick of seeing this all the time

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/apple-autofill-prompt-dark.png">
  <img src="docs/images/apple-autofill-prompt-light.png" width="340" alt="Apple's extension asking again: Enable Password AutoFill. Click here to allow iCloud Passwords to AutoFill your passwords.">
</picture>

also, Apple's extension **doesn't** suggest passwords when signing up!

Better Passwords started as a fix for that, and now brings the same inline menu, password generation and code filling to Bitwarden too. Use one password manager or several at once.

## Demo

Visit [betterpasswords.app](https://betterpasswords.app) for an interactive dummy form

[Chrome Web Store][chrome-web-store] · [Firefox Add-ons][firefox-addons] · [Website](https://betterpasswords.app) · [Setup](#setup)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/screenshot-dark.png">
  <img src="docs/images/screenshot-light.png" width="856" alt="Better Passwords suggesting saved Apple Passwords and Bitwarden logins under a sign-in field, with its toolbar popup open">
</picture>

## Features

- ✏️ login suggestions
- 🔐 password generation on sign-ups
- ⏱️ fill OTP codes
- 💳 fill and save payment cards (Bitwarden)
- 💾 asks to save/update new logins you type (obviously)
- 🗂️ Apple Passwords, Bitwarden and Strongbox (beta, Mac), even several at once
- ✨ NO MORE 6 DIGIT CODES!! (Apple Passwords) *
- ☁️ generate Hide My Email in email fields (needs iCloud+)
- 👤 suggest your email addresses from your contact card *

\* Needs [companion Mac app](docs/companion.md)

## Setup

- **Chrome, Arc, Brave, Edge, Vivaldi and other Chromium browsers:** [Chrome Web Store][chrome-web-store]
- **Firefox and Zen:** [Firefox Add-ons][firefox-addons]

Or manually download `better-passwords-<version>-chrome.zip` from the [latest release](https://github.com/fanckush/better-passwords-extension/releases/latest), unzip it, open `chrome://extensions`, turn on **Developer mode** and choose **Load unpacked**. Manual installs don't support auto updates (similar steps for FF)

Once installed, a setup tab opens and asks which password manager you use. You can add more later from the toolbar popup (Settings, then **Manage…**).

### Apple Passwords

[Download the optional companion Mac app](https://betterpasswords.app/companion) ([how it works](docs/companion.md)), move it to Applications, open **Better Passwords.app**, and choose **Connect**. It also enters Apple's 6-digit code for you, unlocks Bitwarden with Touch ID or your Mac's password, and suggests the email addresses on your contact card, once you allow the permissions these need.

Or run the setup script without the companion app:

```sh
curl -fsSL https://github.com/fanckush/better-passwords-extension/raw/main/scripts/setup-mac.sh | sh
```

The script writes one small file per browser that lets the extension reach Apple's built-in password helper, and nothing else. [Read it](scripts/setup-mac.sh), or add `-s -- --dry-run` after `sh` to see what it would write without changing anything. To undo, use `-s -- --uninstall`.

The setup connects Chrome, Brave, Brave Origin, Edge, Vivaldi, Arc, Dia, Helium, Crest, Ardia, Yab, Stedding, Cra, ego lite, Phi, Comet, Aside, ChatGPT, Search, Orion, Chromium, Firefox and Zen. Yab, Stedding, Cra and ChatGPT can't use Apple Passwords yet: macOS stops them from starting Apple's helper. They'll work as soon as that changes. Using another browser? [Ask for it](https://github.com/fanckush/better-passwords-extension/issues/new?template=browser.yml).

#### On Windows

Install [iCloud for Windows](https://apps.microsoft.com/detail/9PKTQ5699M62) from the Microsoft Store, sign in and turn on Passwords. Then run this in PowerShell:

```powershell
irm https://github.com/fanckush/better-passwords-extension/raw/main/scripts/setup-windows.ps1 | iex
```

The script lets the extension reach the password helper that comes with iCloud for Windows. You can find it [here](scripts/setup-windows.ps1). To undo, download it and run `powershell -ExecutionPolicy Bypass -File setup-windows.ps1 -Uninstall`. It connects Chrome, Edge, Brave, Chromium and Firefox; other Chromium browsers usually read Chrome's setup. The companion app is Mac only, so on Windows you type the 6-digit code once per browser session, unless you add the [optional code reader](docs/architecture.md#code-reader), which enters it for you after Windows Hello. Apple's Windows helper doesn't ask for anything before filling, so Better Passwords locks when your PC locks (you can turn that off in the popup). Firefox doesn't tell extensions when the PC locks, so there it stays unlocked until you click Lock or quit Firefox.

### Bitwarden

Choose **Bitwarden** in the setup tab, pick your server (bitwarden.com, bitwarden.eu, or self-hosted with its address) and sign in with your email and master password. If your account uses two-step login, enter the code from your authenticator app or email. Other two-step methods aren't supported yet.

After that, unlock with your master password from the toolbar popup. On a Mac with the companion app, you can turn on Touch ID or your Mac's password instead, on the account's page there. Better Passwords keeps your vault encrypted on your device, like Bitwarden's own extension does, and locks when you quit the browser or your computer locks (you can change both on the account's page in the popup). Firefox doesn't tell extensions when the computer locks, so there it stays unlocked until you click Lock, quit Firefox, or the lock time you set runs out. What it sends to your Bitwarden server is in [PRIVACY.md](PRIVACY.md), and how it keeps your vault key safe is in the [threat model](docs/threat-model.md#bitwarden).

### Strongbox (beta)

On a Mac with [Strongbox](https://strongboxsafe.com) Pro, turn on **Browser AutoFill** in Strongbox's settings, and **AutoFill** for each database you want to use. Then choose **Strongbox** in the setup tab: the [companion Mac app](https://betterpasswords.app/companion) connects this browser to Strongbox. Each database shows as its own account.

Strongbox stays in charge: you unlock in its own window, it locks by its own settings, and nothing of your vault is kept in the browser. New logins are saved to Strongbox; a changed password can't be updated from the browser, so you copy it and paste it in Strongbox. This is new and hasn't been tried with every Strongbox setup yet: if something doesn't work, please [open an issue](https://github.com/fanckush/better-passwords-extension/issues). How it works is in [docs/strongbox.md](docs/strongbox.md).

Using another password manager? [Ask for it](https://github.com/fanckush/better-passwords-extension/issues/new?template=password-manager.yml).

## Support

Better Passwords is free. If it's useful to you, you can support it on [GitHub Sponsors](https://github.com/sponsors/fanckush).

## Contributing

Contributions are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers setup (Bun), tests, and how to try changes against the real helper. Please report security issues privately, as described in [SECURITY.md](SECURITY.md).

## Credits

Thanks to the authors of the following projects for inspiring me to build this:

- [Open Passwords](https://github.com/ManiForoughi2/open-passwords) fills from Apple Passwords in Chrome and Edge. It showed that keeping the connection to Apple's helper open means far fewer six-digit codes.
- [iCloud Hide My Email](https://github.com/dedoussis/icloud-hide-my-email-browser-extension) by Dimitrios Dedoussis showed how to use Hide My Email from a browser.

## License

[MIT](LICENSE). The protocol knowledge builds on earlier Apache-2.0 projects, credited in [NOTICE](NOTICE).

<!-- Store listings: apps/site/assets/browser.js links the same pages. -->

[chrome-web-store]: https://chromewebstore.google.com/detail/better-passwords/ocongmkplhijgajnipnhhggfcjfdilgj
[firefox-addons]: https://addons.mozilla.org/firefox/addon/better-passwords/

> Not affiliated with or endorsed by Apple Inc., Bitwarden, Inc. or Strongbox. "Apple" and "iCloud" are trademarks of Apple Inc. "Bitwarden" is a trademark of Bitwarden, Inc. "Strongbox" is a trademark of its owner.
