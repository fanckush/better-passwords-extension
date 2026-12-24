# Threat model

What we protect: the user's passwords, in Apple Passwords or Bitwarden, and whatever can read them: Apple's paired session, and Bitwarden's unlocked vault key.

## Trust boundaries

| Component | Trusted? | Notes |
|---|---|---|
| Apple's helper and macOS | yes | Verified by macOS code signing. We never modify or wrap it. |
| The Bitwarden server the user signs in to | partly | Trusted to store the vault and check the sign-in, never to read the vault: it only ever gets it encrypted. See [Bitwarden](#bitwarden). |
| Our background worker, popup and setup page | yes | The only code that holds Apple's session key or Bitwarden's vault key. |
| Web pages and their scripts | **no** | Never talk to the background; only receive values the user chose to fill, and passkey results for their own origin (see [passkeys](passkeys.md#security)). |
| Other extensions | **no** | Messages from other extension IDs are refused. |
| The local user account | mostly | Anything running as the user can already reach Apple's helper the same way we do. |

## What we rely on

- **The pairing code proves the user is present.** It appears only on the Mac's screen, and SRP turns it into a key without ever sending it. We never store it.
- **Apple's session key stays in memory** in the background worker (a non-extractable WebCrypto key plus SRP state). It is never written to storage, and it is gone when the browser quits or the user locks.
- **The last used login per site** is kept in `storage.local` as SHA-256 hashes of the site and the login's ref, one entry per site and no history ([last-used.md](last-used.md)). The hashes aren't salted, so they keep the list from being readable at a glance but don't make it secret.
- **Server proof.** Pairing completes only after the helper proves it derived the same key (`HAMK`, compared in constant time).

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| A page tricks a fill into a hidden field, or onto another origin | Fills only on a click in our UI, only into the active tab's page, its own-origin iframes, or a frame of the page's site right inside it (same registrable domain by the public suffix list, HTTPS), only if the origin still matches. Hidden, zero-size and transparent fields are skipped. |
| Clickjacking the inline menu (making it transparent or covering it, or moving it under the pointer, then luring a click; DOM-based extension clickjacking, Tóth 2025) | Layered checks:<br>(1) Chromium: the menu tracks its own visibility with IntersectionObserver v2 and ignores clicks unless it has been really visible for 300 ms. IntersectionObserver v2 doesn't count masks, so (2) checks those.<br>(2) Before filling, the content script checks (for a field in an iframe, the page's content script, which draws that frame's menu) that the menu is open in the top layer, that no other top-layer element of the page's is open above it (popover, modal dialog or fullscreen element; the ones open when the menu entered the top layer are below it, until they close or open again), that it and its ancestors are fully opaque with no filters, blend modes, masks, clip paths or hidden content (`visibility`, `content-visibility`), and that hit-testing at its centre and corners lands on it.<br>(3) The content script runs those checks every frame while the menu is open, and fills only if the menu passed them without a break, and without moving, for the last 300 ms. A page that reveals a hidden menu once the click lands is refused, and so is a menu made to follow the pointer (by moving the field, or the iframe holding it). `e2e/clickjacking.spec.ts` tries each technique; `e2e/framed-login.spec.ts` tries them on a menu the page draws for a frame. |
| The page frames its own copy of `menu.html` | Chromium serves `menu.html` only at a per-session address (`use_dynamic_url`), which pages never learn. In every browser, the background issues each menu's nonce to the tab's content script, which keeps it in a closed shadow root, and answers `menu.html` only with a nonce it issued to that tab. A copy with any other nonce can't list logins, fetch a password, change a setting or call iCloud. |
| A report of a page carries something personal, or is forged | Sent only on a click in our popup, which lets the user leave the page out. The inline menu and a field's context menu can only open that screen. The copy is built from a list of what it may have (`src/report/clean.ts`): no values, queries or scripts, with email addresses, long numbers and ids replaced. The Worker takes posts from extensions only (a web page can't fake that; a program can), limits them, and rebuilds each report from the fields it knows. Whatever reads one treats it as a stranger's text. See [reports.md](reports.md). |
| The page reads usernames or the typed code | The menu is a cross-origin extension iframe inside a closed shadow root. The content script never receives usernames. |
| A page gets the user to fill a login saved for another site (phishing) | Logins match by site, so a page is offered only its own. Logins of other sites are reached only through the toolbar popup's search, which no page can frame or cover, and filling one asks every time, naming both sites ("This password is saved for my-bank.de, not klarna.com."). It fills only the page that question named, and its own-origin iframes, never a frame of another site. See [view-all.md](view-all.md). |
| A page draws a fake Plaid window to be offered a bank's login | A bank is taken only from a frame on a listed service's exact HTTPS origin, as the browser reports it, and only that frame is filled, on a click in the popup. The inline menu never offers a bank's logins. Fields down to 1 by 1 pixel are filled only in such a frame. See [bank-connections.md](bank-connections.md). |
| A page shows a QR code to plant its own verification code in a login, or to have a good one replaced | It's read only when the user is in a code field or opens the popup, only from the tab's own origin, and offered only for that site's logins. Adding takes a click in a menu that is genuinely visible, and replacing a code asks first. The code is filled in only after it's saved, or after the user says it is. The key stays in memory (`storage.session`) for ten minutes at most, and the menu gets only the names. See [adding-codes.md](adding-codes.md). |
| A login of another site stays offered after it was filled | It's linked to that tab and that page's site only, in memory, and forgotten when the tab closes or moves to another site, or when any account locks. The inline menu offers it there without asking again, as it's the sign-in the user just chose it for. Sending that form never saves it for the page's site. |
| A copied password stays on the clipboard | The background clears the clipboard 90 seconds after a copy, by writing an empty one (Chromium: an offscreen document, with `clipboardWrite`; Firefox: `clipboardWrite` too, but optional, asked for on the first copy). It can't read the clipboard first, so the clear also wipes whatever was copied after ours. Only the toolbar popup can read a found password for copying, never a page or one of our pages opened in a tab. |
| A page or other extension asks the background for passwords | `runtime.onMessage` accepts only our own extension pages (same ID and our extension URL). |
| Plain-http pages leak a filled password | Only `https:` pages (and `http://localhost` for development) are filled, plus local-network http hosts the user allowed one at a time from the toolbar popup, through the browser's own permission prompt. Public http sites can't be allowed. On an allowed host the menu says the page isn't secure, nothing fills without the user choosing a login, and cards are never offered or saved. A local address isn't unique, so another network's device at the same address is offered the same logins: the user is told this page isn't secure, and Stop Filling Here (or removing the browser permission) ends it. See [local-http.md](local-http.md). |
| A longer-lived session widens the window of exposure | Sessions end on browser quit or "Lock". The optional "lock when my Mac locks" setting covers a walked-away Mac. Sensitive items still trigger macOS's own Touch ID prompt when read. |
| The setup script is tampered with | It is plain, short shell. It writes only one JSON file per browser, pointing at Apple's signed helper, and needs no admin rights. Read it before running. |
| A future macOS change in Apple's helper | Fail closed: unknown replies and protocol versions are rejected. |
| A page reads a generated password | It's generated in the background and shown only in our menu frame. The page gets it only when the user picks it, into that page's own new-password fields. The menu's copy button acts only on a trusted click while the menu is visible. After a fill, the menu can read the password back only in the same tab, on the site it was filled on. |
| A generated password is filled but never saved | macOS asks before saving, and the user may decline. Until Apple Passwords lists the login, the password stays in memory, shown in the popup for the session. |
| Hide My Email needs icloud.com's Origin on our requests | Off until the user opts in. While on, a session-only rule sets Origin and Referer only on requests to iCloud that our extension starts outside any tab: our background's own. Both conditions matter: a website's service worker belongs to no tab either, so the rule also requires our extension as the initiator (tested end to end). Websites' requests to iCloud are never touched, so no page can borrow icloud.com's identity. Turning it off removes the rule. |
| Hide My Email uses an undocumented iCloud web service | Background only; the menu and pages never talk to iCloud. It relies on the user's icloud.com sign-in in that browser and stores no iCloud credentials. If Apple changes the service, the feature fails visibly and nothing else is affected. |
| Our hint runs in Apple's sign-in form | The content script reads no field and fills, clicks and sends nothing: it looks at which step shows and whether "Keep me signed in" is ticked. It is its own kind of caller in the background, accepted only from `https://idmsa.apple.com` in a frame of `https://www.icloud.com`, with one question answered yes or no. The hint is in a closed shadow root and takes no clicks. |
| Apple's Hide My Email sheet, from the companion app | Opened only for a known, validly signed browser, after a click in our menu, one at a time. The site name comes from the tab, never from the page, and is checked to be a hostname. Nothing is created until the user clicks Use in Apple's window. The address is filled only if the same menu is still open and genuinely visible on the same origin. It uses private macOS classes, kept in a process of their own that ends with the sheet. |
| A page fakes a sign-up to trigger save prompts | Only a password we filled can be saved, and only with a user-visible macOS prompt. A page can at worst cause an extra prompt. |

## Bitwarden

Bitwarden has no app on the computer to ask, so the extension is a Bitwarden client: it holds the account's tokens and encrypted vault, and the key that decrypts it while unlocked. That makes it as sensitive as Bitwarden's own extension. Protocol details are in [bitwarden.md](bitwarden.md).

- **The master password** is typed only into our own extension pages: the setup tab, and the popup (or a small window of its own, when the popup can't open). Never into the inline menu, which lives inside a web page: the menu's unlock row opens the popup instead, so no page can overlay, frame or imitate the field. The password is used to derive the keys and dropped (the setup tab keeps it in its own memory between sign-in steps, until a code is entered). It's never stored or sent; the server gets a hash derived from it, as with Bitwarden's own apps.
- **The vault key** (the user key) is kept in `storage.session` while unlocked: memory only, cleared when the browser quits, and closed to content scripts. It survives the background worker restarting, so MV3's worker lifecycle doesn't lock the vault. Locking, the account's lock time passing, or removing the account forgets it.
- **On disk** (`storage.local`): the email, the server's address, the KDF settings, the server's tokens, the user key wrapped with the master password's key, and the vault as the server sent it, encrypted. None of it opens the vault without the master password.
- **Touch ID** (Mac, with the companion app, off until turned on in the popup): a second copy of the user key on disk, wrapped with a random 64-byte key that the companion app keeps in the login keychain and hands out only after Touch ID. Neither half opens the vault alone. A SHA-256 of the user key goes with the copy, so a copy that no longer matches the account (key rotation, another account signed in) turns Touch ID off instead of opening the wrong vault. See [companion.md](companion.md#bitwarden-touch-id).
- **Decryption checks the MAC first.** Every encrypted value (EncString) is authenticated with HMAC-SHA256 before it's decrypted, so a tampered value is refused, not decrypted.
- **Cards** are listed in the menu by name, network, last four digits and expiry only. The number and code are read only once a card is chosen in a menu that has been genuinely visible, then filled into the visible fields of that payment form, on an HTTPS page (or localhost). Hidden fields never get any part of it. Like other password managers, any site's payment form can be offered the cards: they belong to no site. A card typed into a payment form is read only when the user sends the form (a trusted event), kept in the background's memory until the page moves on, and saved only after the user says so in the page card, which shows its last four digits only. A card or password whose save waits for its account to be unlocked stays in memory as long as that card is open (two minutes at most). A page's script can't make it save a card: the card's Save button takes trusted clicks only, and the most a page can do is make the user be asked about a number it typed itself.
- **Passkeys** (see [passkeys.md](passkeys.md)): with an account's passkeys on, a small script runs in each page's own world to pass `navigator.credentials` requests on. It holds nothing and decides nothing: the background takes the origin from the frame's URL as the browser reports it (top frames only), checks the site's rpId against it, builds the client data itself and signs only that. A passkey is used only after a trusted click in our card or menu (extension pages with their own nonce), never because a page says the user chose it. The private key is decrypted only to sign, inside the adapter. A page can find out that the extension's script is there, and whether a passkey was offered (a card shows); it learns nothing else it wouldn't from the browser's own prompt. With every account's passkeys off, the script is unregistered and pages don't get it.
- **Saving** encrypts the login on the device before it's sent. The extension asks first, with its own card in the page (Bitwarden doesn't ask by itself, unlike macOS). The card is an extension page framed like the menu, with its own nonce, and only its Save button saves. It saves only to an account it names, and the background accepts only an account the card offered: a save is never sent to another account because the named one is locked (see [saving](saving.md)).

| Risk | Mitigation |
|---|---|
| Malware or another person reads the browser profile | It gets the encrypted vault and the server's tokens, as it would from Bitwarden's own extension. The vault can't be opened without the master password, or, with Touch ID on, without the companion's key, which takes a fingerprint. The tokens let it reach the account through the server's API until they expire or the user signs out the device in Bitwarden (Settings → Security → Devices). |
| A page phishes the master password with a fake unlock field | We never ask for it inside a page, so a field in a page asking for it is never ours. |
| A page triggers the save card | Only a login the user filled or typed is offered, and only the card's own Save saves it. At worst a page causes an extra card the user dismisses. |
| Someone on the network watches a self-hosted server on plain `http://` | Allowed only for an address the user types, after the browser asks for access to that one server. On such a connection the tokens and the password hash can be read on the way; the vault itself stays encrypted. Use `https://` wherever the server is reachable by others. |
| Code injected into an extension page sends data out | `connect-src` allows `https:` and `http:`, since a self-hosted server can be anywhere. It used to list only Apple and Bitwarden's cloud. What keeps foreign code out is `script-src 'self'`: no remote, inline or eval'd scripts. `'wasm-unsafe-eval'` lets our own bundled WebAssembly (Argon2id, `hash-wasm`) compile; it doesn't allow JavaScript eval. |

## Strongbox

Strongbox's Mac app holds the vault; the extension asks it through Strongbox's own AutoFill host, afproxy, which the companion app registers for our extension. Protocol details are in [strongbox.md](strongbox.md).

- **Nothing of the vault is kept.** No password, key or entry is stored: each list, fill or code asks Strongbox again, and a password is read only when a login is chosen. The extension keeps whether Strongbox was added and its databases' names.
- **Unlocking is Strongbox's**, in its own window. No master password, key file or YubiKey ever goes through the extension, and the inline menu only asks Strongbox to show its window.
- **The host is Strongbox's own program.** The companion writes our manifest only for a program Strongbox's own manifest names, signed by Strongbox's developer team, and only for the browser that asked.

| Risk | Mitigation |
|---|---|
| Another program asks Strongbox for passwords | Strongbox's local API doesn't check who asks: any program running as the user can start afproxy, or connect to its socket, and read what unlocked AutoFill databases hold. That is Strongbox's design and is the same with its own extension; we add no new way in. The user limits it with Strongbox's per-database AutoFill switch and its lock settings. |
| A fake afproxy is registered under Strongbox's name | The companion follows Strongbox's manifest only to a program inside an app bundle that satisfies Strongbox's team requirement. Anything else is treated as "AutoFill off". |
| A page triggers the save card, or reads a changed password | Only a login the user typed is offered; only the card's own buttons act, on trusted clicks. The new password goes to the card on that page (the one that typed it) only when the account can't update it, and only onto the clipboard after a click there. |

## Known gaps

- The clickjacking checks cover the known ways to hide or move the menu (`apps/extension/test/e2e/clickjacking.spec.ts`). A new CSS feature that hides content while it still takes clicks could get past them until it's added; there is no complete protection inside a page. The fullscreen case isn't tested, as headless browsers can't enter fullscreen. Users who want no such risk can turn off suggestions when signing in and fill from the toolbar popup, which no page can cover.
- On Firefox (no IntersectionObserver v2), an overlay with `pointer-events: none` placed in the page's own *closed* shadow root and in the top layer could evade the content script's checks, which rely on hit-testing. Overlays that take clicks, transparency and revealing the menu only as the click lands are caught.
- A page can see that our menu element exists. From that it can tell the extension is installed, and, when the menu opens, whether this site has a saved login or the session is locked. While the user types in a username field, the menu narrows its logins to those starting with the typed text and hides when none do, so the menu's size tells the page whether a saved username starts with what was typed. It reacts only to the user's own keystrokes, never to text the page puts in the field. It never sees usernames, passwords or the code. Other password managers' inline menus have the same property.
- Logins in iframes of other sites are not offered, except a login the user picks for another site ("Fill Anyway" in the popup), which also fills an HTTPS frame of any site directly inside the page: the page can't read a cross-origin frame, and the user chose that login for that page on purpose; and except a bank's in a listed service's window, from the popup ([bank-connections.md](bank-connections.md)): that trusts the service with the password, as typing it there does. A frame on another host of the page's site is, which trusts every host of that site as much as the page: a site that frames a host it doesn't control (a user-content subdomain) could have that host offered its logins. Apple's helper already matches logins across a domain's hosts, so a host of the site could reach them as a page of its own anyway. The menu of a field in such a frame (or in an iframe of the page's own origin) is drawn by the page around it, which can't draw past an iframe's edges otherwise: the page sees no more of it than of its own menus (a closed shadow root around a cross-origin frame), and only a page that frame is filled under (same origin, or same site) ever draws it.
- Bitwarden's server picks the KDF settings it tells the client to use. A malicious or impersonated server (a plain-`http://` self-hosted one, say) could ask for weak ones, making the password hash it receives cheap to guess. Bitwarden's own clients refuse settings below their minimums; ours doesn't check yet.
- Firefox can't tell when the Mac locks (its idle API never reports "locked"), so "Lock when your Mac locks" is Chromium-only. On Firefox the session ends when Firefox quits or you press Lock.

## Touch ID companion

Reading the code automatically needs Accessibility access. That permission lives in the separate companion app, never in the browser. The app:
- requires Touch ID (or the login password) before every read
- reads only windows of Apple's signed helper that the asking browser launched
- returns only the six digits
- accepts XPC connections only from its own signed native host

For Bitwarden it keeps one random key per browser and account, behind Touch ID alone (no password instead), and never sees the vault's key.

The full design is in [companion.md](companion.md).

| Risk | Mitigation |
|---|---|
| Another program asks the agent for the code | The XPC connection must come from our signed host (team ID in releases, exact cdhash in development builds), and the user must confirm with Touch ID. |
| A fake window shows a code | Only windows of processes signed by Apple as the helper, and launched by the asking browser, are read. A wrong code would fail the SRP handshake anyway. |
| The companion is used to read other apps | It reads nothing but the helper's windows, and it returns only a 6-digit code, never other text. |
| A tampered update, or an appcast pointing elsewhere | Sparkle installs only disk images signed with our EdDSA key, verifies them before unpacking, and requires the appcast to be signed by the same key. The update is offered, never installed without asking (unless the user turns that on). |
| The update check leaks something | The agent fetches the appcast with no cookies or cache, at most once a day. The request carries the app's version and nothing else, and it can be turned off in the app. |
| A program runs our native host itself, to reach the agent | That passes the XPC check, since it's our signed host. So the agent also requires the host's parent to be running Apple's signed helper, which macOS lets only browsers start, before it reads the code or the contact card. Otherwise any program could read the "Me" card's emails without Contacts permission. For Bitwarden's keys, where Apple's helper needn't run, the parent must be a browser we know, validly signed with that browser's identifier, and every read needs a fingerprint, in a prompt that names the browser. |
| Someone adds their fingerprint to unlock Bitwarden | Each key is kept with the fingerprints' state from when it was kept. When fingerprints are added or removed, the key is forgotten and the extension asks for the master password. |
| Malware that reads the browser profile also asks for the Bitwarden key | It would need the user to approve a Touch ID prompt for a browser they didn't use. This is the same exposure as Bitwarden's desktop app, which unlocks its extension the same way. |

## Windows code reader

Optional (`setup-windows.ps1 -CodeReader`). The reader:
- asks for Windows Hello before every read, and reads nothing where that isn't set up
- answers only the toolbar popup, never the inline menu, a page, or one of our pages in a tab
- reads only windows of a helper signed by Apple, started by the same browser for the same extension
- returns only six digits, from the front one of those windows
- runs for one request, never writes the code anywhere, and makes no network request

| Risk | Mitigation |
|---|---|
| Another program runs the reader | It asks for Windows Hello first. That guards against a person at the PC, not against malware: Windows lets any program of the same user read that window by itself. |
| A fake window shows a code | Only Apple's signed helper is read. A wrong code would fail the SRP handshake anyway. |
| Another program of the same user replaces the script | It's in the user's own folder, like the host manifests, which such a program could already change. |
