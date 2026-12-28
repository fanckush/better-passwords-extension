# Store listings

The text and answers behind the [Chrome Web Store](https://chromewebstore.google.com/detail/better-passwords/ocongmkplhijgajnipnhhggfcjfdilgj) listing (ID `ocongmkplhijgajnipnhhggfcjfdilgj`) and the [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/better-passwords/) listing (`better-passwords`). A release doesn't send any of this except Chrome's name and short description, which come from the manifest. When a feature changes what's written here, update this file and both listings.

Reviewer build and testing instructions: [reviewer-build.md](reviewer-build.md). Screenshots and promotional art: [store-media.md](store-media.md).

## Name

| | Title | Limit |
|---|---|---|
| Chrome Web Store | Better Passwords – Autofill for iCloud Passwords | 75 |
| Firefox Add-ons | Better Passwords – iCloud Passwords Autofill | 45 |

Both come from `STORE_TITLE` and `FIREFOX_STORE_TITLE` in `apps/extension/src/config.ts`. Apple Passwords is the headline: it's what people search for and why they install. Bitwarden's trademark guidelines don't allow its name in another product's name, so it's named only in descriptions, as compatibility. The same goes for its logo: the extension's Bitwarden tile is an original shield glyph. Don't imply that Apple made or endorses the extension.

## Short description

Chrome (132 characters max; also the manifest's `description`, `STORE_SUMMARY`):

> Fill logins from Apple Passwords (iCloud Keychain) right in login fields, with Touch ID on a Mac. Works with Bitwarden too.

Firefox summary (250 max):

> Fill and save logins from Apple Passwords (iCloud Keychain) right in login fields, with strong passwords, verification codes, Hide My Email, and Touch ID on a Mac. Works on Windows, and with Bitwarden too.

## Detailed description

The same on both stores, as plain text, one file per language the extension speaks: [store-descriptions](store-descriptions). [en.txt](store-descriptions/en.txt) is the original. When it changes, the others have to change with it. Chrome and Firefox both take a description per language.

The translations use the words of the extension's own messages and the website. No native speaker has read them.

## Chrome Web Store: privacy practices tab

**Single purpose:** Help users sign in and sign up on websites with the logins in their password manager (Apple Passwords or Bitwarden), and optional iCloud Hide My Email.

**Permission justifications:**

| Permission | Why |
|---|---|
| `host_permissions` `https://*/*`, `http://localhost/*`, `http://127.0.0.1/*` | To show login suggestions in login fields on any site the user visits, and to fill the login the user picks. Also how the extension reaches the Bitwarden server the user signs in to, which may be bitwarden.com, bitwarden.eu or the user's own server at any address. |
| `optional_host_permissions` `http://*/*` | Asked for only when the user signs in to a self-hosted Bitwarden server on plain `http://` (a home server, say), or allows filling passwords on a local-network address such as a router or NAS, and only for that one address. |
| `declarativeContent` | Marks the toolbar icon on local-network http sign-in pages, so the user can find where to allow filling there. The browser checks the page's address and password field itself; the extension runs no code on those pages. |
| `nativeMessaging` | To talk to Apple's password helper built into macOS or iCloud for Windows (and, if installed, the companion app, which enters the 6-digit code and unlocks Bitwarden with Touch ID or the Mac's password). Not used for Bitwarden. |
| `privacy` (optional) | Asked for only when the user chooses to turn off the browser's own password manager, on the setup page or in the toolbar popup. It sets `passwordSavingEnabled` to false and touches no other privacy setting. Turning it back on in the popup gives the permission back. |
| `offscreen`, `clipboardWrite` | When the user copies a username or password from the toolbar popup's search, to clear it from the clipboard 90 seconds later. The extension's background has no page to write the clipboard from, so a hidden offscreen page does it. The clipboard is never read. |
| `activeTab`, `scripting` | To fill the chosen login into the current tab when the user picks it from the toolbar popup, and to read the form's structure (never what's typed) when the user reports a page that doesn't fill right. |
| `contextMenus` | Adds one item, "Report a problem with this field", when right-clicking a field. It opens the extension's report screen; nothing is sent until the user chooses what to send there. |
| `storage` | To remember the user's settings. |
| `alarms` | To keep the connection to Apple's password helper alive, so the user isn't asked for a new code. While the opt-in Hide My Email feature is on, also to renew the user's icloud.com sign-in before it runs out, if they chose "Keep me signed in". |
| `idle` | To lock when the computer's screen locks, if that's turned on (it is by default on Windows). |
| `declarativeNetRequestWithHostAccess` | Only for the opt-in Hide My Email feature: iCloud's web service accepts requests only with icloud.com's Origin, so while the user has it on, a session rule sets that header on the extension's own requests to iCloud. Websites' requests are never modified. |

**Remote code:** No. All code ships in the package. `'wasm-unsafe-eval'` in the CSP lets the bundled Argon2id WebAssembly (`hash-wasm`) compile, for Bitwarden accounts that use Argon2id; no code is downloaded.

**Data usage:** **Authentication information** (also the Bitwarden account's email, password hash, tokens and encrypted vault, sent to and from the user's Bitwarden server), **Personally identifiable information** (email addresses), **Web history** (site addresses, also saved encrypted with Bitwarden logins), and **Website content** (the structure of a page's forms, only when the user sends a report with "Report this page"). Data goes only to the services the user connects (Apple's helper, the user's Bitwarden server, iCloud); the developer gets only the reports users send. Tick **Website content** in the draft before submitting the first version with reports. Certifies that data is not sold, not used for unrelated purposes, and not used for creditworthiness.

**Privacy policy URL:** `https://github.com/fanckush/better-passwords-extension/blob/main/PRIVACY.md`

## Firefox Add-ons

- **Data collection:** required `authenticationInfo` and `browsingActivity` cover Apple's local helper and Bitwarden: the account's email, password hash, tokens and vault, and saved logins' site addresses. Optional `personallyIdentifyingInfo` and `websiteContent` are Hide My Email's; `websiteContent` is also asked for on the first "Report this page" that includes the page's form. A report with just the user's note sends no website content, versions or usage data, so it doesn't ask. Neither does one about unlocking too often, which leaves out how sessions ended there.
- **Platforms:** macOS, Windows and Linux. Apple Passwords needs macOS or Windows; Bitwarden works anywhere.
- **Payment requirement:** discloses that the optional Hide My Email feature needs an Apple iCloud+ subscription; the extension itself is free.
- **Source code:** the build bundles code, so each version uploads the sources zip (`bun run zip:all` makes `better-passwords-<version>-sources.zip`). It includes the workspace packages and root lockfile; run the reviewer commands from its root.
- **Notes for reviewers:**
  > Built with Bun 1.3.14 and WXT 0.21.4. To reproduce: `bun install --frozen-lockfile --ignore-scripts && bun run --filter @app/extension build:firefox`. The output is `apps/extension/.output/firefox-mv3`. The extension uses native messaging to reach Apple's PasswordManagerBrowserExtensionHelper, which ships with macOS and with iCloud for Windows. Testing needs a Mac signed in to iCloud and the setup in scripts/setup-mac.sh, or Windows with iCloud for Windows and scripts/setup-windows.ps1.
  >
  > Bitwarden: the extension is a Bitwarden client (packages/bitwarden; protocol notes in docs/bitwarden.md). To test, choose Bitwarden in the setup tab and sign in to a bitwarden.com account. The master password is used only to derive keys locally; Bitwarden's server gets a hash, as with Bitwarden's own clients.
