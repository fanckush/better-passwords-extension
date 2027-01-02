# Architecture

Better Passwords is a browser extension that fills and saves logins from the password managers the user adds to it:
- **Apple Passwords** (iCloud Keychain) on macOS and Windows. It stores no passwords: every request goes to Apple's own helper program, which ships with macOS 14 and later, and with iCloud for Windows.
- **Bitwarden** (bitwarden.com, bitwarden.eu or a self-hosted server). Bitwarden has nothing on the computer to ask, so the extension is a Bitwarden client: it signs in, keeps the encrypted vault, and decrypts it in memory while unlocked. See [bitwarden.md](bitwarden.md).

No server of ours ever gets what's in them. The only thing sent to one is a report of a page we get wrong, when the user sends it: see [reports.md](reports.md).

```
popup · inline menu (our extension pages)      autofill content script (on login pages)
   │ runtime messages                              │ one read-only question: "show a menu here?"
   ▼                                               ▼
background worker ─── Accounts: every connected password manager
   │                       ├─ AppleAccount ─── Session: one connection, kept open all browser session
   │                       └─ BitwardenAccount (one per Bitwarden account) ─── fetch ──▶ Bitwarden's server
   │ runtime.connectNative(host)
   ▼
Apple's PasswordManagerBrowserExtensionHelper   ← launched by the browser itself
   │ Apple's private APIs
   ▼
Apple Passwords / iCloud Keychain
```

## Packages

| Path | What it is |
|---|---|
| `packages/protocol` | Client for the helper's protocol: SRP-6a pairing, the AES-GCM channel, login and password queries. Pure TypeScript with no browser APIs, so it is unit-tested directly. |
| `packages/fake-helper` | A test double of Apple's helper. Used in-process by unit tests and as a real native-messaging host by the e2e tests. |
| `packages/bitwarden` | Bitwarden client: the KDFs (PBKDF2, Argon2id through `hash-wasm`), EncStrings, sign-in with its code steps, sync, saving, and Bitwarden's URI matching. Pure TypeScript with `fetch` passed in. |
| `packages/fake-bitwarden` | An in-memory Bitwarden server, for unit tests and (through Playwright's routing) e2e tests. |
| `packages/otp` | Verification codes (TOTP, `otpauth://`, Steam), shared by Bitwarden and the fake helper. |
| `packages/webauthn` | The WebAuthn protocol for passkeys: client data, authenticator data, attestation (CBOR), COSE keys, signatures, rpId rules. No browser or provider code. See [passkeys](passkeys.md). |
| `apps/extension` | The WXT extension: background worker, popup, the page-fill function, and the browser packages. |
| `apps/companion` | The optional companion Mac app (Swift). See [companion.md](companion.md). |
| `scripts/setup-mac.sh` | One-time browser setup on macOS (see below). |
| `scripts/setup-windows.ps1` | The same setup on Windows (see [Windows](#windows)). |
| `scripts/windows-code-reader.ps1` | Optional: reads Apple's pairing code on Windows (see [Code reader](#code-reader)). |

## Accounts

The extension doesn't talk to Apple Passwords directly: it talks to *accounts* (`src/accounts/`). An account is one connected password manager, an instance of a provider: Apple Passwords (`src/accounts/apple/`, at most one) and Bitwarden (`src/accounts/bitwarden/`, one per Bitwarden account). Nothing outside an adapter knows which provider an account is, so another provider can be added without touching the rest.

- `src/accounts/types.ts` is what an account is: a core, plus one part for each kind of item it holds.
  - **The core** is what every password manager has: its status in provider-neutral words (`needs-setup`, `unavailable`, `offline`, `locked`, `unlocking`, `unlocked`), how it unlocks (`pairing-code` for Apple, `password` for Bitwarden; the screen to show depends on this), connecting and locking, and opening its app (`openApp`, for those that have one).
  - **The parts** are `logins` (every account; with `saving` for accounts that save), `oneTimeCodes`, `cards` and `passkeys`. Only accounts whose provider has a kind of item have its part: Apple Passwords and Bitwarden both have codes, only Bitwarden has cards and passkeys ([passkeys](passkeys.md)). An account without a part doesn't offer it and is never asked for it. There are no flags to keep in step with the parts: pages get a summary worked out from them (`capabilitiesOf`).
  - Each adapter maps its provider's quirks onto that. For Apple, that covers the helper's states, the stand-in tab its lookups use, and the companion app entering the code.
  - **A new kind of item** (a note, an identity) is a new optional part there, a merged read in the registry, and the pages that offer it. Providers add the part when they have the kind; nothing else changes for the ones that don't.
- `src/accounts/registry.ts` (`Accounts`) holds the accounts. The accounts are kept in the user's order (`order`). Reads go to every unlocked account that has that part and are merged in that order. Each login, code or card carries a `ref` naming its account and its id there, so filling it goes back to that account. Where a save goes is decided in one place, for every kind of item (`src/saving/plan.ts`, described in [saving](saving.md)): an item saved somewhere is updated there, a new one goes to the kind's default account ("Save new logins to", "Save new cards to"), and never anywhere the user didn't see named. `src/accounts/save-to.ts` is the same default for pages to show. Per-account settings (`lockOnScreenLock`, `touchId`, `macPassword`) are kept under `accounts` in local storage. Older versions kept them in `settings`, and they're moved over once.
- Pages get `Status.accounts` and show whatever unlock screen each account's `unlock.kind` calls for. With one account, they show no account names; with more, each login carries a small badge of its provider.
- The accounts themselves are a list in local storage (provider and id), managed from the setup page (`entrypoints/setup/`): add one from the provider picker (it goes after the accounts in use), put them in order by dragging a row's handle or with the arrow keys on it, pick the one new logins go to, sign in again, or remove one, which forgets everything kept for it. Existing installs start with Apple Passwords, as before.
- An account that signs in with a password says where that login is saved (`signInSite`; Bitwarden: its web vault), so our own sign-in and unlock forms offer what the user's other accounts keep for it, its two-step code too. The whole set of cases is in [sign-in fill](sign-in-fill.md).
- `apps/extension/test/support/memory-account.ts` is a second kind of account (password unlock, real item ids), used only by unit tests to keep the registry honest.

Email aliases are separate from accounts (`src/aliases/`): they work with any password manager. Hide My Email is the one `AliasProvider` so far (`src/aliases/icloud/`).

## Saving to accounts that don't ask

macOS asks before Apple's helper saves anything, so for an unlocked Apple account the extension just hands the login over. Bitwarden saves whatever it's sent, so for Bitwarden the extension asks first, with a card in the page (`entrypoints/save/`, framed by the content script like the menu, with its own nonce). The card also asks when the account a save goes to is locked (Apple included: macOS can't ask until it's unlocked), offering to unlock it, or to save to another account the user picks. Which one happens depends on the account's `logins.saving.asksFirst` and state, not its provider (`offerSave` in `src/saving/offer-save.ts`). The whole set of cases is in [saving](saving.md).

## The browser's own password manager

Browsers offer to save and fill passwords too, over our menu. The user can turn that off (`src/browser-passwords.ts`) in a step of the first setup, which can be skipped, or with a switch in the toolbar popup (Settings, "Browser's own suggestions"). If the browser fills a login form anyway, the inline menu ends with a line leading to the same step, until it's followed or dismissed once (`src/autofill/browser-fill.ts`).

It's the browser's own switch (`privacy.services.passwordSavingEnabled`), behind the optional `privacy` permission ("Change your privacy-related settings"), which is asked for by that click and given back with turning it on again. Removing the extension also gives the browser its setting back. Firefox then stops filling too. Chromium only stops offering to save: it still lists the passwords it already has, on a click and as the user types. So while it's off the content script keeps that list closed on login fields, with the field read-only for the moment of the click and right after each typed character (`listsSavedPasswords` in `src/autofill/browser-lists.ts`). The background tells the content scripts through `Settings.browserPasswordsOff`, which it copies from the browser. Chromium browsers other than Brave also go on filling those passwords as a page loads, which only deleting them stops, so the step links to them there.

## Payment cards

Cards belong to no site, so any page's payment form may take one. `src/autofill/card-fields.ts` finds a card form's fields: marked with `autocomplete` (`cc-number`, `cc-exp`, `cc-csc`…), or named and labelled for a card part. A field counts only when its form (or the box around it, outside forms) also asks for a card number, so a "Name" or "Month" field elsewhere is never taken for a card's. Fields that are a card's are checked before any other kind, as a security code is sometimes a password field. The menu offers:
- the cards of the unlocked accounts that keep them, each with its name, network, last four digits and expiry (never the number or code), when there's at least one
- unlocking, when none of those is unlocked and a locked one has cards saved: Bitwarden can tell from the encrypted vault, whose item types aren't encrypted (`Cards.anySaved`)
- nothing otherwise, as with codes: most people pay with cards they never saved

Choosing a card is checked like a code: the menu must be genuinely visible, then the card is read and filled by the content script into the visible fields of that form only (`fillCard` in `src/fill.ts`). The expiry is written the way the field shows it (`MM / YY`, `MM/YYYY`, separate month and year inputs or selects), and a field that throws a set value away gets it typed. Nothing is submitted. The "Payment cards" switch in the popup shows only once an account keeps cards.

A card typed into a payment form is offered for saving like a sent login (`src/autofill/sent-card.ts`): it's read as the form is sent (submit, Enter, or a click on a button, outside forms in the box with the card number), only if the number passes the Luhn check, and kept in the background's memory until the page moves on (the number field goes away, or the tab loads a new page). Then, if an account keeps cards (`Cards.saving`), it's offered like a login (see [saving](saving.md)): "Save Card to Bitwarden?" for a new one, "Update Card" for a saved one (same number) whose expiry, holder or code changed; nothing for a card saved as is, such as one just filled. The prompt gets the card's title and last four digits only. "Never for This Site" is kept apart for cards (`neverSaveCardSites`), so a shop whose checkout the user never saves from still gets its login saved. The "Payment cards" switch turns saving off too.

Payment fields inside a payment provider's own iframe (Stripe, Adyen, Braintree…) aren't filled or saved yet: those frames are another site's, where the content script doesn't run.

## Unlocking Bitwarden

A Bitwarden account unlocks with its master password, typed in the popup (or in a small window of its own where the popup can't open, as on Firefox from the menu). The inline menu never takes it, since it lives inside a web page: its unlock row opens the popup. Once unlocked, the vault key is kept in `storage.session`, so a restarted background worker stays unlocked, and the account locks after its idle time, on Lock, or when the browser quits. The vault syncs on unlock and, when it's been a minute, the next time it's used. See the [threat model](threat-model.md#bitwarden).

## One identity, separate browser packages

Better Passwords uses its own extension identity whether installed from a browser store or loaded unpacked from GitHub. Both use `io.github.fanckush.betterpasswords.bridge`, registered once by `scripts/setup-mac.sh` or the optional companion app. The manifest points at Apple's unmodified helper; the browser still launches that helper directly.

macOS's preinstalled `com.apple.passwordmanager` manifest allows only Apple's extension IDs. Better Passwords does not reuse those IDs or alter Apple's registration, and can be installed alongside Apple's extension.

Chromium builds carry the Chrome Web Store's public key, so unpacked builds get the same extension ID as the store version. Firefox has its own add-on identity and manifest format. Both are Manifest V3, so the user can choose which sites the extension may access ([site-access.md](site-access.md)). Build output lives in `chrome-mv3` and `firefox-mv3`; GitHub and store distribution do not select different runtime behavior. The companion host allows only Better Passwords' own browser identities.

## Why the browser has to launch Apple's helper

The helper's code signature has *parent launch constraints*: macOS kills it unless an approved browser is its parent process. So a helper of ours cannot sit between the browser and Apple's helper. The extension always talks to Apple's helper directly. Native code of ours, such as the [companion app](companion.md), runs beside it, never in front of it.

## First run

A fresh install that can't reach Apple's helper yet opens `setup.html`, which asks which password manager the user has. Bitwarden's setup is its sign-in. Apple's is below.

Until the bridge is registered, connecting fails with the browser's "host not found", and the extension treats that as "not set up yet", not as an error. A fresh install that can't reach the helper opens `setup.html`; password fields offer "Set Up Better Passwords", which opens the same page; and the popup shows the same flow (`src/ui/setup.ts`). It offers the companion app or the setup command, retries the connection every 1.5 seconds while on screen, and says when it worked. That is said once, even if the popup closed while the user ran the command: the background remembers that setup was pending until the user sees it or unlocks. Once connected, unlocking waits for a button, since it brings up macOS's code window. On the setup page, Touch ID through the companion app unlocks right there; the code itself is typed in the popup, because macOS's window opens centred on the screen and always on top, so it would cover a box in the page. That popup is opened for just the code box and closes once the code is right (the `only` popup intent, used once: opened again, the popup is its usual self), and the setup page carries on. On Windows it offers the PowerShell command instead (there's no companion app). On anything else, it only says that a Mac or a PC is needed.

## Windows

iCloud for Windows (a Microsoft Store package) ships the same helper as `iCloudPasswordsExtensionHelper.exe`, and registers it as `com.apple.passwordmanager` for Apple's own extension IDs only. `scripts/setup-windows.ps1` writes our manifests to `%LOCALAPPDATA%\Better Passwords\` and registers them under `HKCU\Software\<browser>\NativeMessagingHosts`, pointing at the package's app execution alias (`%LOCALAPPDATA%\Microsoft\WindowsApps\iCloudPasswordsExtensionHelper.exe`). The package's own folder is renamed with each iCloud update; the alias isn't. Firefox refuses to start a host whose path is a link, which the alias is, so Firefox's manifest points at a one-line `.bat` next to it that starts the alias through `cmd.exe` (as Chromium does for every host).

Windows has no launch constraints, so no browser is blocked. A helper that quits as it starts means iCloud for Windows was removed or its alias turned off, and the setup flow says that instead. The companion app is Mac only: off a Mac, it's never asked or offered (`unavailable` in `src/companion.ts`). Apple's Windows helper never asks for Windows Hello before giving out a password or a code, so on Windows the session ends when the PC locks unless the user turns that off (`appleDefaultSettings` in `src/accounts/apple/account.ts`), and the code screens don't say "Confirm with Touch ID". What's different in the helper's protocol is in [protocol.md](protocol.md#windows).

### Code reader

Optional, and off unless the setup is run with `-CodeReader`:

```powershell
& ([scriptblock]::Create((irm https://github.com/fanckush/better-passwords-extension/raw/main/scripts/setup-windows.ps1))) -CodeReader
```

It installs `scripts/windows-code-reader.ps1` as a second native host. Once the toolbar popup has asked Apple's helper for a code, it asks the background to enter it (`enter-shown-code`, `src/windows-code-reader.ts`): the host asks for Windows Hello, then reads the six digits off Apple's window through UI Automation, and the background verifies them. The popup never gets the code, and needn't be open by then: Windows Hello's prompt can close it. When it's dismissed, the popup comes back with the box to type in. Without the host, or on a PC without Windows Hello, the box waits for the user to type, as before. The inline menu never asks for it: its code is still typed. What it may read is in the [threat model](threat-model.md#windows-code-reader).

## Sessions

Apple's helper keeps the pairing key only in its own memory. When the native port closes, the helper exits and the key is gone, and the next connection needs a new 6-digit code. Apple's extension lets that happen whenever its background worker goes idle, which is why it asks so often.

Our background worker keeps the port open. Chrome keeps an extension's worker alive while it has an open native-messaging port (Chrome 105+), and a 30-second `chrome.alarms` fallback is armed while unlocked. The result is one pairing per browser launch. Optionally, the session also ends when the computer locks (`idle.onStateChanged`).

The helper usually answers its first message in a fraction of a second. It waits for macOS services while it starts, though (the Keychain's `secd`, among others), and stays silent for as long as one of them is stuck. So that first answer may take up to 30 seconds, always on one connection, which is closed if it never comes: left open, each try would leave another helper running. Pages and menus don't wait that long. After 1.5 seconds the status says `connecting`, and `Session.reach` lets them go on; only unlocking, and "Try Again", wait for the end (`Session.connect`). The popup says "Connecting…", and shows its box for the code only once the helper can show one.

## Updates

The browser installs a downloaded version only once the extension is idle, and ours never is while the port is open, so updates would wait for a browser restart. Instead the background worker restarts itself (`runtime.reload()`) when that ends nothing: as soon as `runtime.onUpdateAvailable` fires while locked, and otherwise the moment the session ends (Lock, the Mac locking with that setting on, the helper going away). While unlocked, the popup offers the update, warning that the code is needed again. A version waiting a day ends the session at the user's next break: the screen locking, or an hour without input (Firefox on macOS doesn't report screen locks). After an update Chromium leaves open tabs without the content script, so the worker injects it again; the old copy notices the new one and steps aside. A local build with `WXT_SIMULATE_UPDATE=<version>` pretends that version arrived at the first unlock, to try this flow.

## The inline menu

When a login field gets focus, the content script asks the background one question: show logins, offer to unlock, offer the setup (before this browser can reach Apple's helper), or stay out of the way. That answer is all it learns; it never sees usernames or passwords.

To show the menu, the content script opens a top-layer popover holding a closed shadow root with an iframe of our own `menu.html`. The menu page is an extension page, so:
- the web page can't read the usernames in it
- the web page can't listen to keys typed into it, which includes the pairing code, typed inline when locked

The popover goes at the end of `<html>`, except when the field is inside something the page itself put in the top layer: a modal `<dialog>` or an open popover. Then it goes inside that element (`apps/extension/src/autofill/top-layer.ts`). A modal dialog makes everything outside it inert, so a menu outside it would draw on top but let clicks through to the dialog (#40). A page's `popover="auto"` closes on any click outside it, which would close a sign-in dropdown. Inside, the menu still shows above the page's element, unaffected by its opacity, filters or transforms. It closes when that element does, and Escape closes the menu alone, not the dialog around it. Field icons and the save card are placed the same way. The save card has no field, so it goes into the page's open modal dialog, if there is one, and moves when that changes. Ours always stays in the document's own tree, never inside a page's shadow root, where events and hit-tests would see the page's element instead. For a web component's dialog, ours goes into the page's element that is slotted into it.

The menu is up to 320px tall, and shorter where the window has less room on both sides of the field: it never runs past the window's edge, where the visibility check would refuse to fill. A longer list scrolls inside it. A press in the menu never moves the list: only the keyboard's way in (↓ in the field) focuses the first item.

Every menu gets a random nonce, issued by the background with its answer to the content script, and passed in the menu's URL fragment. The fragment is invisible to the page, because the shadow root is closed. The menu sends its nonce with every request, and the background answers `menu.html` only with a nonce it issued to that tab, so a copy of `menu.html` framed by the page can't ask anything. (Chromium also serves `menu.html` only at a per-session address.) When the user picks a login, the menu asks the background, which fetches the password and relays it to the content script with the nonce. The content script then:
1. refuses nonces that aren't its current menu's,
2. refuses unless the menu has been genuinely visible for the last 300 ms (see the [threat model](threat-model.md)); it stays where it is from the press until the fill, so what the page does on losing focus doesn't count as moving it,
3. fills around the field the menu was opened on, within that field's form.

The content script runs in the page, in iframes of the page's own origin with only that origin around them, and in HTTPS iframes on another host of the page's site right inside the page (Schwab's sign-in on `sws-gateway-nr.schwab.com` inside `www.schwab.com`, Apple's on `idmsa.apple.com` inside `appstoreconnect.apple.com`). Such a frame can't read the page's address, so the background checks the site: the same registrable domain by the public suffix list, private part included, so two `github.io` sites stay apart (`isSameSiteFrame` in `apps/extension/src/same-site-frame.ts`). Once that frame asks for the menu, the tab is filled and saved for the frame's host until a field of the page's own origin asks. The toolbar popup fills such a frame too, after the page's own origin and its same-origin frames (`sameSiteFrames` in `background.ts`), including a login the user chose for another site ("Fill Anyway"). A login the user chose for another site ("Fill Anyway") also goes into an HTTPS frame of any site right inside the page, since a portal may show another site's sign-in (a `hypovereinsbank.de` form inside a `unicreditgroup.eu` portal). Other fills and the inline menu never go to a frame of another site. Logins in iframes of other sites are otherwise never filled, except from the popup into the window of a service that connects banks, such as Plaid ([bank-connections.md](bank-connections.md)).

### Menus for fields in iframes

A popover can't draw past its iframe's edges, so a frame's own menu would be cut off by any frame shorter than the menu (Schwab's sign-in frame is 65px tall, #47). So the page draws the menus of the frames inside it, over the iframe, and each frame keeps everything else:

- **The frame** (`InlineMenu` in `apps/extension/src/autofill/inline-menu.ts`) owns the menu: its field, its nonce (issued to that frame), what the menu page is told, and the fill. It tells the page where its field is, in its own viewport, whenever that changes.
- **The page** (`HostedMenus` in `apps/extension/src/autofill/hosted-menus.ts`) only draws it, with the same `MenuHost` as for its own fields: it adds the iframe's position (each iframe's, for frames nested in frames of the page's origin), places the menu, follows the iframe as the page scrolls or moves it, and runs the visibility checks. The frame asks it whether the menu is trustworthy before it fills.
- **Which iframe:** the frame posts a random token to the page, and the page finds the iframe whose window posted it (a trusted message event's source can't be forged). The same token comes through the background with what to draw, which the background passes on only for a nonce it issued to that frame. Only the token goes through `postMessage`, never the nonce.
- **Focus and closing:** a click or focus elsewhere on the page closes it; focus leaving the frame closes it unless it went into the menu. From the menu, focus goes back to the iframe first and then to the field, as a frame can't take focus from another one without the user's click.
- **Without the page:** if the page doesn't answer (its content script isn't there yet), the frame draws the menu itself, as before.

`MenuHost` (`apps/extension/src/autofill/menu-host.ts`) draws; it knows a box to go under, not fields or nonces.

## The browser's own lists (Chromium)

Chromium shows two lists of its own on top of our menu: passkeys on a login field whose `autocomplete` has the `webauthn` token, and saved addresses on an email field (their emails, Brave's "New Email Alias"). `browser-lists.content.ts` hides both from the start of the page, and keeps the page's value to put it back (`apps/extension/src/autofill/browser-lists.ts`). Our own field detection reads the page's value (`pageAutocomplete`).
- **Passkeys** setting (on by default): the `webauthn` token comes out. The site's own passkey request is untouched.
- **Addresses** setting (on by default): `autocomplete` becomes `off` on fields of type `email` or with an `email` token. That works only if the field has it when the browser first reads the form, which is why it starts with the page. No permission needed.

The browser opens its list only for a real click in the field, which no script can make. So we put the page's value back at the right moment, on the capture `mousedown` of a click in the field, before the browser looks at it (a `click` handler is too late: the browser decided at mousedown and focus):
- a click on the icon at the field's end (the passkey icon, else the address icon) opens the browser's list with that click, and closes our menu
- "Use a Passkey" in our menu (for keyboards and screen readers) gives the browser the next click in the field
- after the browser's turn, a click on the field's text is ours again: our value is back before the browser sees it

Leaving the field hides the lists again. We can't tell whether the user has a passkey for the site, or saved addresses: the browser doesn't say.

The address list goes back only one way. Once the browser has seen the field as an email field (after the icon's click), `off` no longer hides its addresses there, only its email history, until the page loads again. From then on, both lists show on that field. Checked by hand in Chrome for Testing 156 and Brave 1.100; Playwright can't see the browser's lists, so `e2e/address-autofill.spec.ts` checks the attribute.

Neither applies in a frame we don't run in, like Apple's sign-in on `idmsa.apple.com` inside `www.icloud.com` (another site): there the browser's lists show as usual.

## Icons in fields

An icon of ours at the end of a field is a `FieldIcon` (`apps/extension/src/autofill/field-icon.ts`), placed by the pure `fieldIconLayout` (`field-icon-layout.ts`). Both are generic: the content script decides which field gets an icon and what a click on it does. The passkey and address icons (one per field) and minimal mode's icon use it.
- **Clicks pass through** (unless it `takesClicks`, see Minimal mode). The icon has `pointer-events: none`, so a click on it is the user's click on the field. The content script's capture `mousedown` asks `hits()` and acts before the browser handles the click. The page has nothing of ours to click, cover or fake clicks on.
- **Layout follows the field:** size from its font and height (14–20 px), inside its border and padding, clear of rounded corners, centred vertically, at the left end in a right-to-left field, in the field's text colour, faded. One icon per field so far: a second one would need an offset in `fieldIconLayout`. The layout cases are unit tested in `field-icon-layout.test.ts`, and measured on real fields in `e2e/passkey-list.spec.ts` with `e2e/pages/passkey-fields.html`.
- **The field's frame, not just the input.** Many sites draw a field as a box around a bare, thin input (a floating label above the text, the site's own × or eye over the end). `field-frame.ts` is the one place that guesses at that: `fieldParts(input)` returns the element that draws the field (`frame`) and the page's controls inside it. The icon is laid out on the frame, then moved past those controls (`shiftPast`, pure), and the menu opens under the frame. Everything else only gets rectangles. When unsure, or on any error, `fieldParts` answers with the input itself and no controls, which is the placement from before frames; `FIELD_FRAMES = false` turns it all off the same way. A frame must draw a box (border, shadow or background), wrap the input tightly (at most 1.25× its width, 40 px taller, 96 px in all), and have its vertical middle on the input. The rules are unit tested in `field-frame.test.ts`; `e2e/pages/field-frames.html` measures them on Miles & More- and Airbnb-like fields. The ideas follow Proton Pass's `findInputBoundingElement` and `computeIconShift` (GPL-3.0); no code is taken from it.
- **Hidden where a click wouldn't reach the field:** off screen, too small, a control of the page's it can't get past, or something else of the page's on top at the icon's spot. An icon whose clicks pass through needs the input itself on top there. One that takes its clicks may sit over the field's own parts (its label, its frame's padding). If the frame's spot doesn't work, the icon tries the input's own box before hiding.
- **The menu's visibility check must know about it.** The icon is in the top layer, which the check reads as the page covering the menu, so `MenuHost` takes our own top-layer elements (`ours`) to ignore. Pass any new icon's element there too. The icon also hides its popover's `::backdrop`: unseen, but as large as the window, and above the menu when the icon shows after it, so Chromium's IntersectionObserver v2 would report the menu as covered and its clicks would be ignored.

## Minimal mode

An opt-in setting (`minimalMode`, off by default) for people who don't want a menu on every field. It's a mode rather than one more switch: the setup page asks for it once the first password manager is ready (two cards, each playing a small demo, automatic recommended), and the popup's Settings open with a switch between the two (`apps/extension/src/ui/modes.ts`). The menu never opens by itself then. Every field that would get one shows the extension's icon (the toolbar's) at its end instead, and a click on it (or ↓ in the field) opens the menu. Another click on the icon closes it. The icons are `MenuIcons` (`apps/extension/src/autofill/menu-icons.ts`).
- **Same answer, asked up front.** The content script asks the background which of the page's fields would get a menu (`menu-icons`, the same check as `autofill-status` without issuing nonces), again whenever the page's fields change, and again when the settings change. Settings changes apply to open pages right away.
- **The icon takes its own clicks.** Unlike the passkey icon, its element has `pointer-events: auto`, and the content script's capture `mousedown` takes trusted presses on it and focuses the field by script. The click never reaches the field, so the page doesn't hear of it and the browser shows no passkey list for it.
- **A click in the field is the browser's.** The browser's passkey and address lists aren't hidden in minimal mode (`browser-lists.content.ts`), so the passkey and address icons and "Use a Passkey" don't appear. A click in a passkey field closes our menu, since the browser's list shows there.
- **A click on the icon closes the browser's list.** The icon's press keeps focus in the field, so a browser list opened by an earlier click in the field (passkeys, saved passwords) would stay open over our menu. When the field was clicked since it got focus, the icon takes focus off the field and gives it straight back, which closes the list; focus by script doesn't reopen it (`browser-dropdown.ts`). Only then, since the page sees that blur and focus.
- **Cheap to keep around.** Icons show only for fields in view (an `IntersectionObserver`). They follow their fields every frame only for a second after something changes (scroll, resize, page changes, animations, input), and otherwise check once a second.

## Filling (popup)

How the popup is laid out, and what it shows when, is in [popup.md](popup.md).

1. The popup asks the background for the active tab's logins.
2. The background reads the tab URL itself (granted by `activeTab` when the user opens the popup) and refuses anything that is not `https:` (or `http://localhost`, or a local http host the user allowed: see [local-http.md](local-http.md)).
3. On click, the background first injects `fillCredentials` without the password. On a username-only step of a multi-step sign-in, that fills the username and nothing else: no password is read, so no Touch ID. The background remembers the choice for that site (only the username, for 10 minutes, until it's used, or until locking): the sign-in's next step in that tab lists that login alone, the others a click away, and a password reset on that site saves for it (see below).
4. On a form with a password field, the background fetches the password from the helper (macOS may ask for Touch ID here) and injects `fillCredentials` again with it, with the expected origin. If the page navigated elsewhere in the meantime, nothing is filled.
5. The fill function skips hidden and zero-size fields, and fills the username field from the password field's own form.

The inline menu fills the same way, through the content script.

## Pages in other languages

Which kind of field a field is (`src/autofill/fields.ts`, `card-fields.ts`) is read from the page's markup first, which says the same in every language: `autocomplete`, input types and modes, how many password fields a form has, a code split into one box per digit, where a forgotten-password link goes. Words only decide what markup leaves unsaid, like a sign-in button's label or a code field's placeholder.

Those words are in `src/autofill/lexicon/`, one file per language, each filling in what it knows of `Lexicon` (sign-up, sign-in, username, verification code, card number…). Every language is matched on every page: pages often don't say their language, or say it wrong, and mix them (English names and ids, translated labels). Page text and entries are folded the same way before matching: lowercase, no accents on Latin letters, no Arabic vowel marks or Hebrew points, Arabic and Persian letter variants as one, full-width and half-width forms unified. Words that mean two things are settled in one place. German's and Dutch's word for signing in also signs up ("Kostenlos anmelden"), so sign-in words inside sign-up wording don't count. A Chinese captcha ("图形验证码") is no verification code. `test/languages.test.ts` runs the same pages in each language.

These are words read on pages, not the extension's own copy, and they never go in `_locales`: the extension's language follows the browser's, while a page's can be any.

## The extension's own words

Everything the extension says (its pages, the inline menu, errors, the store title and summary) is a message in `public/_locales/<language>/messages.json`, read with the browser's i18n API (`src/i18n.ts`). That API works in the worker, the pages, content scripts and the framed menu alike, synchronously, so nothing is loaded at run time. The language is the browser's; there's no picker. English is the default and has every message, and a message missing from another language falls back to it. The languages: Arabic, Brazilian Portuguese, Dutch, French, German, Italian, Japanese, Korean, Polish, Simplified Chinese, Spanish, Traditional Chinese, Turkish.

- `t("key", { name: value })` fills placeholders by name. The browser fills them by position, so a placeholder's `content` is its place in alphabetical order (`$1` for the first name), whatever the order in the text, and translations can move them.
- `tn("key", count)` is for counted messages, kept as plural forms (`key_one`, `key_other`, and `key_few`, `key_many`… where a language has them) and picked with `Intl.PluralRules` in the messages' own language (the `locale` message).
- `tNodes` is for a sentence with a link in it: the link goes where its placeholder is.
- Sentences are whole messages, never put together from pieces, and names (Mac or PC, an account, a site) are placeholders.

Arabic is read right to left: `localizePage()` sets the page's direction, and the CSS follows with logical properties (`margin-inline-start`, `text-align: start`), never `left` and `right`. Pictures (the connection drawing, the mode previews) stay as drawn. Usernames, addresses and card numbers get `dir="auto"`. Copy is longer in most languages than in English, so labels have to be able to wrap.

Errors from packages say what they say in English; the extension passes Bitwarden's a translation (`setWords`, `src/accounts/bitwarden/words.ts`), and Apple's helper's few the user sees (a mistyped code) are put in words in `src/accounts/apple/session.ts`. A problem report stays in English, for the developer. `test/unit/i18n.test.ts` checks every language's messages against English, that every message is used, and the store's length limits.

## New passwords (sign-up and change-password forms)

Password fields on sign-up and change-password forms get a menu with two generated passwords: Apple's style (`xxxxxx-xxxxxx-xxxxxx`) and one without special characters. Both follow the field's `minlength`, `maxlength` and `passwordrules`. When those limits make a password weaker than usual (a short `maxlength`, digits only), it's still offered, since anything the user makes up instead would be weaker: it's called Suggested Password, with a yellow or red badge that says which rule held it back (`src/passwords/generate.ts` counts how many passwords the rules leave). Only rules no password can meet, or that leave too few passwords to keep one secret, get no suggestion, and the menu says so in one line. The alternative without special characters is left out when the site requires one. They are generated in the background worker, and shown masked until the user hovers the eye. Next to the eye, a button copies the password, for a form that doesn't take it in every field; once it's filled, the field's menu still has the button.

The password goes into every new-password field of the form. A confirmation the page marks `current-password` by mistake (JYSK's) counts as one when it comes right after the new password and its name or id says it repeats it (`passwordConfirm`).

Like Safari, the chosen password is filled right away, and Apple Passwords is asked to save it once the page moves on with it. Apple's helper shows macOS's "Save password?" prompt but never reports the outcome, so the background then looks the login up until it appears.

"Moves on" means the tab navigates or changes URL (watched by the background, so leaving the page can't lose it), or the password field goes away: a dialog closes, or a multi-step form moves on (`src/autofill/submission.ts`). An invalid or rejected form keeps the field and the URL, so nothing is asked then. Otherwise, asking once too often beats missing a save: the prompt has Not Now, and it's asked only once per generated password.

The username is the one in the form, tracked as the user types, or the last username or email typed on the page (multi-step sign-ups). A form with no username or email field at all (a password reset, or a change of password) gets a guess: the login just chosen on that site (say, in its "forgot password" form, even in another tab, since reset links open a new one), or the site's only login. The menu shows it ("For bob@example.com"), and macOS's own prompt confirms the update. A remembered choice is forgotten once a password is saved with it, after a completed sign-in on that site, after 10 minutes, or on locking; no guess is better than a stale one. A sign-up's email field, even empty, means no guess. Without a username, macOS asks for it in its dialog, and the new login that appears tells us which name was saved.

Until Apple Passwords confirms a new login, the password is kept in memory and listed in the popup with a Save button for the rest of the session. An update to an existing login can't be confirmed (the list looks the same), so it is assumed and kept listed too.

## Your email addresses (with the companion app)

Below Hide My Email, email fields list the emails on the user's own contact card ("Me" in Contacts), as Safari does. The extension can't read Contacts; the companion app can, once the user allows it in the app's setup window. It answers the extension's `my-emails` request through its native host, but only for a browser running Apple's helper (see the [threat model](threat-model.md)); the extension connects to the helper first, which needs no pairing. Without the app, the menu shows a hint pointing to it, with a ✕ to dismiss it for good.

## Hide My Email (opt-in)

Email fields get a menu that offers Hide My Email: a sign-up's, and any other that isn't part of a sign-in (a newsletter, a contact form). A lone field named for the account (`name="username"`, a forgot-password form) or in a form that signs in gets saved logins instead. Until the user turns it on, it's a hint with a ✕ that dismisses it for good (the popup can still turn it on). Once on, the menu shows the address made for this site before, or creates one: "Hide My Email…" proposes a random address ("Try Another" for a new one), and choosing it reserves it with the site as its label, then fills it in.

Apple's helper has no Hide My Email, so this uses icloud.com's web service with the browser's icloud.com sign-in (`src/aliases/icloud/`, background only). That service accepts only icloud.com's Origin. While the feature is on, a session rule sets Origin and Referer on requests to iCloud that our extension starts outside any tab, which means our background's own. Turning the feature off removes the rule. See the [threat model](threat-model.md).

The menu offers to sign in only when iCloud says this browser is signed out. iCloud answers a request without its Origin with the same status (421) as a missing sign-in, so the reply's text tells them apart, and the rule is set again. When the service refuses a sign-in that was checked up to five minutes ago, it's checked once more first. A sign-in still waiting for its two-factor code counts as signed out: not all of the account's services are listed yet, so it would look like one without iCloud+. Anything else (no connection, iCloud down) isn't a sign-out, as signing in wouldn't help: the menu offers to create an address as usual, and shows an error only if that fails.

How long that sign-in lasts depends on how it was made (measured 2026-12-12). A passkey never offers "Keep me signed in" and ends with the browser. A password with that box ticked lasts 30 days, and every check starts the 30 days again. So the extension helps people to the lasting kind, and keeps it:

- **What it remembers** (`session-record.ts`): whether the last sign-in was a kept one, from iCloud's own reply, and when it was last checked. Nothing else, and it's deleted when the feature is turned off.
- **A tip on the menu's sign-in row**, unless the last sign-in was a kept one.
- **A hint in Apple's sign-in form** (`icloud-sign-in.content.ts`), only in the tab that row opened, for ten minutes. It points at the email field while a passkey is offered, then at the checkbox until it's ticked. It takes no clicks and never ticks the box. If Apple changes the form, it shows nothing.
- **A renewal**: a daily alarm, only while the feature is on, checks a kept sign-in that hasn't been checked for a week.

A site that has addresses is offered those first, newest at the top, and "Create Another Address…" after them: a second account, or an address that gets spam, needs a new one, but an equal row would invite duplicates. One that is already listed as a saved login isn't listed again.

The menu offers **one way to make an address, and we pick it**. The row reads the same whichever it is:

| | Companion app that shows the sheet | Older app, no app, Windows |
| --- | --- | --- |
| Signed in | In the menu | In the menu |
| Signed out | Apple's own sheet | "Sign In to iCloud" |
| iCloud doesn't answer | Apple's own sheet | In the menu, trying iCloud again |

icloud.com comes first, as only it lists the addresses a site already has. The [sheet](companion.md#hide-my-email) needs neither. The price: signed out, we can't tell that a site has an address.

- **Turning it on** from the hint goes straight to a new address, unless the site has one.
- **If the sheet closes without an address**, the menu adds "Sign In to iCloud" below. An alert in the sheet (about iCloud+, say) looks the same to us as Cancel, so this is what keeps someone from going in circles: once signed in, iCloud's reply says what's missing.
- **The popup** has the same sign-in under the Hide My Email setting, while signed out.
- **On a Mac without the app**, the menu suggests it next to the sign-in it would spare, instead of for the contact card: one suggestion at a time, dismissed together.

`email-menu-states.test.ts` runs the menu in every mix of app, iCloud, settings, contacts and logins, and checks these rules.

An address from the sheet is filled in under the same checks as any other, and kept in `storage.session` for its site, so the menu can offer it again until the browser quits, even if the page was gone by the time it was made.
