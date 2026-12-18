# Store listings for 2.0 (draft)

What the listings in [store-listing.md](store-listing.md) become when 2.0 (Apple Passwords and Bitwarden) ships. Nothing here is live yet. When 2.0 is submitted, move this into store-listing.md and delete this file.

Apple Passwords stays the headline: it's what people search for ("iCloud Passwords", "Apple Passwords", "iCloud Keychain") and why they install. Bitwarden, and later other password managers, come in as "also works with", in the summary and description only.

## Name

| | Title | Limit |
|---|---|---|
| Chrome Web Store | Better Passwords – Autofill for iCloud Passwords | 75 |
| Firefox Add-ons | Better Passwords – iCloud Passwords Autofill | 45 |

Both come from `STORE_TITLE` and `FIREFOX_STORE_TITLE` in `apps/extension/src/config.ts`. Bitwarden's trademark guidelines don't allow its name in another product's name, so it's named only in descriptions, as compatibility ("works with Bitwarden"), never as part of the product. The same goes for its logo: the extension's Bitwarden tile is an original shield glyph.

## Short description

Chrome (132 characters max; also the manifest's `description`, `STORE_SUMMARY`):

> Fill logins from Apple Passwords (iCloud Keychain) right in login fields, with Touch ID on a Mac. Works with Bitwarden too.

Firefox summary (250 max):

> Fill and save logins from Apple Passwords (iCloud Keychain) right in login fields: strong passwords for sign-ups, verification codes, Hide My Email, and Touch ID on a Mac. Works on Windows too, and with Bitwarden.

## Detailed description

> Use your Apple Passwords (iCloud Keychain) in your browser, on your Mac or on Windows with iCloud for Windows. Better Passwords is an alternative to Apple's iCloud Passwords extension that stays out of your way: pair once per browser session instead of typing a new code again and again, or unlock with Touch ID on a Mac.
>
> • Suggestions in login fields: click a field, pick your account
> • Or Minimal mode: suggestions open only from a small icon in the field
> • Strong passwords suggested right in sign-up forms
> • Save new logins and changed passwords after you sign in
> • Fill two-factor verification codes saved in Apple Passwords
> • Use Hide My Email in email fields (optional; requires iCloud+)
> • Suggest the email addresses from your contact card (Mac app)
> • Fill from the toolbar button
> • Lock any time; on Chromium browsers, optionally lock when your computer locks
>
> Touch ID: the optional, free Mac companion app connects your browsers to Apple Passwords in one click and enters the pairing code for you after Touch ID.
>
> Password lookup and saving use Apple's password helper locally on your computer, over encrypted pairing. Requires macOS 14 or later, or Windows with iCloud for Windows, and a one-time setup (the companion app, or a setup command).
>
> Also works with Bitwarden: sign in to bitwarden.com, bitwarden.eu or your own server, and unlock with your master password. Use it on its own, or next to Apple Passwords, with logins from both in one menu. Your vault stays encrypted on your device, like with Bitwarden's own extension, and your master password is never sent or saved.
>
> The project runs no backend and includes no analytics or advertising. The extension talks only to Apple's helper on your computer, to the Bitwarden server you sign in to, and to iCloud if you turn on Hide My Email.
>
> Setup and details: https://betterpasswords.app
>
> Free and open source (MIT). Not affiliated with or endorsed by Apple Inc. or Bitwarden, Inc. Apple, iCloud and Touch ID are trademarks of Apple Inc. Bitwarden is a trademark of Bitwarden, Inc.

On Firefox, the lock bullet reads “Lock any time from the toolbar popup.”

## Chrome Web Store: privacy practices tab

**Single purpose:** Help users sign in and sign up on websites with the logins in their password manager (Apple Passwords or Bitwarden), and optional iCloud Hide My Email.

**Permission justifications** (changes from today's; the rest stay as in store-listing.md):

| Permission | Why |
|---|---|
| `host_permissions` `https://*/*`, `http://localhost/*`, `http://127.0.0.1/*` | To show login suggestions in login fields on any site the user visits, and to fill the login the user picks. Also how the extension reaches the Bitwarden server the user signs in to, which may be bitwarden.com, bitwarden.eu or the user's own server at any address. |
| `optional_host_permissions` `http://*/*` | Asked for only when the user signs in to a self-hosted Bitwarden server on plain `http://` (a home server, say), or allows filling passwords on a local-network address such as a router or NAS, and only for that one address. |
| `declarativeContent` | Marks the toolbar icon on local-network http sign-in pages, so the user can find where to allow filling there. The browser checks the page's address and password field itself; the extension runs no code on those pages. |
| `nativeMessaging` | To talk to Apple's password helper built into macOS or iCloud for Windows (and, if installed, the companion app for Touch ID). Not used for Bitwarden. |
| `privacy` (optional) | Asked for only when the user chooses to turn off the browser's own password manager, on the setup page or in the toolbar popup. It sets `passwordSavingEnabled` to false and touches no other privacy setting. Turning it back on in the popup gives the permission back. |
| `offscreen`, `clipboardWrite` | When the user copies a username or password from the toolbar popup's search, to clear it from the clipboard 90 seconds later. The extension's background has no page to write the clipboard from, so a hidden offscreen page does it. The clipboard is never read. |

**Remote code:** No. All code ships in the package. `'wasm-unsafe-eval'` in the CSP lets the bundled Argon2id WebAssembly (`hash-wasm`) compile, for Bitwarden accounts that use Argon2id; no code is downloaded.

**Data usage:** Same categories as today: **Authentication information** (now also the Bitwarden account's email, password hash, tokens and encrypted vault, sent to and from the user's Bitwarden server), **Personally identifiable information** (email addresses), and **Web history** (site addresses, now also saved encrypted with Bitwarden logins). Data goes only to the services the user connects (Apple's helper, the user's Bitwarden server, iCloud); none to the developer. Certifies that data is not sold, not used for unrelated purposes, and not used for creditworthiness.

## Firefox Add-ons

- **Data collection:** unchanged in the manifest. Required `authenticationInfo` and `browsingActivity` cover Apple's local helper and Bitwarden: the account's email, password hash, tokens and vault, and saved logins' site addresses. Optional `personallyIdentifyingInfo` and `websiteContent` stay Hide My Email's.
- **Platforms:** macOS, Windows and Linux. Apple Passwords needs macOS or Windows; Bitwarden works anywhere.
- **Notes for reviewers** (add to today's):
  > Bitwarden: the extension is a Bitwarden client (packages/bitwarden; protocol notes in docs/bitwarden.md). To test, choose Bitwarden in the setup tab and sign in to a bitwarden.com account. The master password is used only to derive keys locally; Bitwarden's server gets a hash, as with Bitwarden's own clients.
