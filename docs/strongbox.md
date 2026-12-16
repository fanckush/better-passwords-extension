# Strongbox

How Better Passwords talks to [Strongbox](https://strongboxsafe.com), a KeePass and Password Safe app for Mac (issue #59). Everything here was read from Strongbox's source (`macbox/autofill-proxy`: `AutoFIllRequestHandler.swift`, `AutoFillProxyClient.m`, the request and response models) on 2026-12-10. **Tried against the real app on 2026-12-16** (Strongbox 1.65.2 from the App Store, Pro trial): linking, the signature check and `status` through afproxy from a browser. The extension and its tests run against a fake built from the same source (`packages/fake-strongbox`), and Strongbox shows as **Beta** in the picker until users confirm it works. Points that matter and weren't checked are listed at the end.

Unlike Bitwarden, Strongbox has an app on the Mac that holds the vault, so the extension is only a client of its local API, as with Apple's helper. Strongbox decrypts, unlocks (its own window: password, key file, YubiKey or Touch ID), syncs and writes. The extension keeps no secret of it.

## What it needs

- Strongbox's **Mac** app (no Windows app exists). App Store, direct download and Setapp builds.
- **Strongbox Pro**, with **Browser AutoFill** turned on in its settings. Without it the app runs no server and removes its own native-messaging manifests.
- **AutoFill turned on for each database** to use (the database's settings in Strongbox). Only those are answered, and each one becomes an account here.
- The **companion app**, which registers Strongbox's host for the browser (below).

## The host

Strongbox's app ships a small native-messaging host, `Strongbox.app/Contents/MacOS/afproxy` (`afproxy-setapp` in the Setapp build), named `com.markmcguill.strongbox`. Its manifest lets only Strongbox's own extension start it (`allowed_origins: chrome-extension://mnilpkfepdibngheginihjpknnopchbn/`, `allowed_extensions: strongbox@phoebecode.com`).

The companion app writes one more manifest per browser, **under our name** (`io.github.fanckush.betterpasswords.strongbox`), pointing at the same program for our extension (`StrongboxLink.swift`):

1. It finds Strongbox through **Launch Services**, by its bundle identifiers (the universal App Store app `com.markmcguill.strongbox` and its `.pro`, `.business`, `.graphene` and `.scotus` editions, the Mac-only App Store apps `.mac` and `.mac.pro`, and `com.markmcguill.strongbox-setapp`), and takes afproxy from `Contents/MacOS`. It doesn't read Strongbox's own manifests: Strongbox writes them only for the browsers it knows, and reading another browser's folder makes macOS 27.3 warn about access to other apps' data.
2. It checks that program's code signature: Apple's App Store signature (`certificate leaf[field.1.2.840.113635.100.6.1.9]`) or a Developer ID with `certificate leaf[subject.OU] = "4326J8XDF2"` (Setapp), and in both cases the signature's **team identifier** must be `4326J8XDF2`. App Store code is signed by Apple, so its certificate names no developer: a check on the certificate's OU alone refuses every App Store copy, which is what companion 2.6.0 did. Checked on Strongbox 1.65.2 from the App Store (`StrongboxLinkTests`).
3. No Strongbox app: "not installed". An app whose afproxy doesn't pass: refused (`not-strongbox`). Whether Browser AutoFill is on isn't checked here: the extension asks Strongbox, opens it if needed, and says where to turn it on.
4. The manifest is written by the **native host itself**, for the browser that started it (its parent) and the browsers that read the same folder (`link-strongbox`, companion protocol 7). It doesn't go through the agent, so Strongbox needs neither Touch ID nor Login Items. A program running our host itself isn't a known browser, so nothing is written for it.
5. When the agent starts it checks again. A moved or Setapp Strongbox is followed, and a removed one takes our manifest with it. Remove Setup removes it too. Removing Strongbox in the extension doesn't: the manifest gives nothing without the extension asking.

## Messages

afproxy reads **one** length-prefixed native message, passes it to the app over a Unix socket in Strongbox's app group (`~/Library/Group Containers/group.strongbox.mac.mcguill/F` in the App Store build, which macOS doesn't let other apps list), writes the answer back and exits. So the extension uses `runtime.sendNativeMessage` (a process per message), not a port.

When nothing listens on the socket (the app is closed, Browser AutoFill is off, or, seen on 2026-12-16, the app is open but its server stopped, answering `[Connection refused]` until it's reopened), afproxy answers itself: `{"success":false,"error":"connect failed! [...]"}`. A message with a `launch` key opens Strongbox, hidden, and gets `{"success":true}` straight away. afproxy doesn't wait for the app to listen, and it ignores the `initiateUnlockDatabaseUuid` it may carry. It also refuses to pass on any answer containing 🔴, ✅ or ⚠️ ("would crash Chrome"), sending its own error instead. Some of the app's own errors contain 🔴, so those arrive as that error.

Each request, as JSON (`packages/strongbox/src/protocol.ts`):

```
{ "clientPublicKey": base64, "nonce": base64, "message": base64, "messageType": number }
```

and each answer:

```
{ "success": bool, "errorMessage": string?, "serverPublicKey": base64, "nonce": base64, "message": base64 }
```

`message` is a JSON request, sealed with libsodium's `crypto_box_easy` (X25519, XSalsa20-Poly1305) from the client's key pair to the server's public key. tweetnacl's `nacl.box` is the same construction, checked against libsodium's own test vector. Base64 is standard, with padding. The answer is sealed to `clientPublicKey`.

The server's key pair is made **once per app launch**. `status` (type 0) is the only request the app doesn't decrypt: it's sent with an empty `message` and answered with the key. A request sealed to an old key (Strongbox quit and opened since) fails with "Can't decode … from message JSON". The client then asks `status` again and retries **once** (`StrongboxClient`).

**No caller authentication.** Any program that can start afproxy, or reach the socket, gets the same answers: the encryption only keeps the bytes in the pipe private. This is Strongbox's own design and applies to its own extension too (see the threat model).

| Type | Name | Used | What |
|---|---|---|---|
| 0 | status | Yes | Server key; each database: `uuid`, `nickName`, `locked`, `autoFillEnabled`, … |
| 1 | search | Yes | `{query, skip, take}`, up to 64; entries of unlocked AutoFill databases |
| 2 | getCredentialsForUrl | Yes | `{url, skip, take}`, up to 24; entries matching the page, by Strongbox's own rules (subdomains per its setting) |
| 3 | copyField | No | Puts a field on the clipboard |
| 4 | lock | Yes | `{databaseId}` |
| 5 | unlock | Yes | `{databaseId}`: shows Strongbox's unlock window and waits up to **10 s**; `{success}` |
| 6 | createEntry | Yes | `{databaseId, title, username, password, url, groupId?}`; root group unless given; `{uuid?, error?}` |
| 7 | getGroups | No | |
| 8, 13 | getNewEntryDefaults(V2) | No | |
| 9, 11 | generatePassword(V2) | No | We generate our own |
| 10 | getIcon | No | |
| 12 | getPasswordStrength | No | |
| 14 | getFavourites | No | |
| 15 | copyString | No | |

Swift decodes with `Codable`, so every non-optional key must be there. An entry (`AutoFillCredential`) has `uuid`, `databaseId`, `title`, `username`, `password`, `url`, `totp`, `notes`, `customFields`, `tags`, `favourite`, `modified`, `icon`… `totp` is the **`otpauth://` setup**, not a code: we compute the code ourselves (`@app/otp`, which also reads Steam's). Passkey and TOTP fields are left out of `customFields` by Strongbox.

## Accounts

One account per database the user picked (`strongbox-<database uuid>`), labelled "Strongbox" with the database's name as its detail. Nothing is added by itself: a database becomes an account only once picked on the setup page's "Choose Databases", which lists every database Strongbox has (one with AutoFill off is shown but can't be picked until it's on, and the list follows Strongbox while it's open). The picks are kept in the link's record (`added`), so per browser profile: one profile can have the personal database and another the work one. "Add Another" offers Strongbox again once it's added, saying how many databases with AutoFill on aren't added here.

`syncStrongboxAccounts` keeps the accounts to the picks Strongbox still has, only when Strongbox answered: while it's closed, they stay as they were. A database gone from Strongbox loses its account (and gets it back if it's back). One whose AutoFill was turned off stays, saying so, and works again once it's on. Removing one removes only that database here; removing the last also unlinks Strongbox in this profile. Neither touches the companion app's manifest, which every profile of the browser shares.

| State | When |
|---|---|
| needs setup | The browser can't start the host (our manifest is gone): set it up again |
| offline, "Strongbox isn't open" | afproxy answers itself, or the database isn't listed (yet) |
| offline, "AutoFill is off for this database" | Strongbox lists it, with its AutoFill off |
| locked / unlocked | As Strongbox's status says, asked again before anything depends on it, at most once a second |
| unlocking | Strongbox's unlock window is up. After its 10 s wait, the status is asked every second for 2 minutes |

**Unlocking** happens in Strongbox, never in our pages. The menu's row and the popup's button send `unlock`, opening Strongbox first if it's closed (`launch`, then up to 15 s for it to answer). The database stays "unlocking" until Strongbox says it's unlocked. Nothing is typed into the extension.

**Locking** is Strongbox's: its own timers and settings. The extension locks a database only when the user asks (the popup's Lock). It never does so when the screen locks, before an update or when the account is removed (`Account.locksOnItsOwn`). None of the extension's lock options apply.

**Filling** asks `getCredentialsForUrl` for the page each time: the list shows usernames only, and the password is read again from Strongbox when one is chosen. The accounts of several databases share one request per page. **Search** (the popup) uses `search`: any text, Strongbox's own matching. **Codes** come from the entry's `otpauth://` setup.

**Saving** a new login uses `createEntry` (title = the site's hostname, url = `https://<hostname>/`, the database's root group), after our card on the page asks (Strongbox doesn't ask by itself). Strongbox has **no way to change an entry**. A changed password gets a card that says so, with **Copy Password**, to paste in Strongbox. The copy is cleared from the clipboard after 90 seconds, as the popup's copies are. The planner never writes an update to such an account (`LoginSaving.updates: false`, see [saving](saving.md)).

No cards (KeePass has no card type), no passkeys (Strongbox keeps its passkeys out of this API and serves them through macOS itself).

## Not verified

Against the real app, nothing has been tried. In particular:

- Swift's JSON details: whether `/` comes escaped (`\/`), the case of UUIDs (we send and compare them as given), the enum numbers above.
- afproxy's length prefix: its source writes the length of the UTF-16 string, which equals the byte length only for ASCII. Our base64 is ASCII; an error message with other characters may not be.
- The Setapp build's afproxy name and signing team, and the App Store build's signature satisfying the requirement above.
- Whether a sandboxed App Store afproxy starts from every browser (Firefox in particular).
- `launch`: how long Strongbox takes to listen, and whether a hidden launch shows the unlock window on `unlock`.
- How long requests take: each one starts a process.
- The OTP URIs Strongbox emits for its own TOTP fields (Steam, non-default digits and periods).
- What Strongbox's "subdomain matching" and URL rules send back for pages on other ports and local addresses.
