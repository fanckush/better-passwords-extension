# Passkeys

Signing in with passkeys saved in Bitwarden, and saving new ones there, in every browser the extension runs in. Apple Passwords' helper has no passkeys, so Apple passkeys stay the browser's.

Apple Passwords keeps passkeys too, but its helper doesn't hand them out: the browser gets them from macOS itself, so for Apple nothing changes. We hide the browser's passkey list and give it back ([architecture.md](architecture.md), "Use a Passkey"), as today.

## How it works

A website asks for a passkey with `navigator.credentials.get()` (sign in) or `.create()` (save a new one). Browsers don't let an extension add passkeys to their own prompt, so we do what Bitwarden's and 1Password's extensions do: a script of ours in the page replaces those two functions before the page's own scripts run. It keeps the browser's originals, so any request can still go to the browser ("hand-off"), which then shows its own prompt as if we weren't there.

Tested 2026-12-11 with a throwaway probe in Chrome for Testing 1248 and Helium 0.22.7.1:

- A hand-off after a click in our extension frame (the menu closing or staying open), or after Enter in a page field, brings up the browser's real prompt. It's the same prompt a request gets without the extension, even when `document.hasFocus()` is false at that moment.
- **A page can run only one passkey request at a time.** Another one fails with "A request is already pending". The passkey list on a username field ("conditional" request) is such a request, open the whole time the page shows, so our script has to manage it (see [Requests](#requests)).

## Rules

1. **Only Bitwarden passkeys are ours.** Every other request goes to the browser as it came, without a prompt from us: Apple's, Google's, security keys, phones.
2. **Nothing changes for whoever has no passkey in Bitwarden.** Our script is in pages only while an account has the passkeys part turned on (Bitwarden, signed in), and it hands off at once when no account can answer.
3. **The browser's passkeys stay one click away.** Every prompt of ours ends with "Use Another Passkey", which hands the request to the browser.
4. **The page never decides anything.** It can call the functions however it likes. Which site a request is for comes from the browser (the tab's URL, as the background sees it), never from the page. What the user picks comes only from our own frames. We sign only data we build ourselves.
5. **Locked means "not yet", as for saving.** A locked Bitwarden can't tell which sites it has passkeys for (the site is encrypted). It can tell that it has passkeys at all.
6. **Nothing is written to an account the user didn't see named** ([saving.md](saving.md), rule 1). This covers new passkeys and the counter.

## What Bitwarden can tell

| | Unlocked | Locked |
|---|---|---|
| Any passkeys at all? | Yes | Yes: each login's `fido2Credentials` list is there, its fields encrypted |
| A passkey for this site? | Yes (`rpId`, exact match) | Can't tell |
| One of the passkeys the site names (`allowCredentials`)? | Yes (by credential ID) | Can't tell (the ID is encrypted) |
| Which username it's for? | Yes | Can't tell |

How Bitwarden keeps one, from its own clients (read for the format only, no code taken: they're GPL-3.0):

- A login holds at most one passkey, `login.fido2Credentials[0]`: `credentialId`, `keyType` "public-key", `keyAlgorithm` "ECDSA", `keyCurve` "P-256", `keyValue` (the private key, PKCS #8), `rpId`, `userHandle`, `userName`, `counter`, `rpName`, `userDisplayName`, `discoverable` ("true"/"false"). Each is an EncString; `creationDate` is plain.
- `credentialId` is a UUID, sent to sites as its 16 bytes. One imported from elsewhere is `b64.` + base64url.
- New passkeys start with counter 0 and keep it. A passkey with a counter above 0 (imported) gets +1 and is saved again on each sign-in.
- Passkeys are reported as synced (backup eligible and backed up), with attestation "none".
- Without `allowCredentials`, only discoverable passkeys are listed.

We'd keep all of this exactly, so a passkey saved by us works in Bitwarden's own apps and the other way around. **To check in phase 0:** a passkey made in Bitwarden's web vault or app, signed in with by us; and the other way.

## Requests

| The site asks | We do |
|---|---|
| Something that isn't a passkey (`password`, `federated`, no `publicKey`) | Hand off. |
| From a page that isn't https (or localhost) | Hand off: the browser refuses it. |
| From a frame that isn't the top one, or the same site as it | Hand off (see Known limits). |
| `get`, conditional (the passkey list on a username field) | Pass it to the browser at once, with an abort of our own, and offer our passkeys in the inline menu for that field. Picking one of ours aborts the browser's request first. The page's own abort ends both. |
| `get` or `create`, while the browser holds a conditional `get` we passed on | Abort that one first (the site's own code should have, but we started it). |
| `get` or `create`, any other | See the cases below. |

The two `get` flows are in the menu (a field) or in a card (no field: a "Sign in with a passkey" button). The card is our save card's frame, top right on the page, the same look.

## Signing in

| Situation | What shows |
|---|---|
| No account has passkeys at all | Nothing: hand off at once. |
| Unlocked, nothing for this site (or none of the IDs the site names) | Nothing: hand off at once. |
| Unlocked, one or more for this site | The card: one row per passkey (username, account as a badge if there are several), then "Use Another Passkey". |
| The site names passkeys and only one is ours | The card with that one row. Never signs in without a click. |
| Locked, and it has passkeys | The card: "Bitwarden is locked and may have a passkey for this site.", Unlock, "Use Another Passkey". Unlocked from there: as unlocked. |
| Several accounts | One card, the rows of all unlocked ones, and an Unlock row per locked account with passkeys. |
| The login asks for the master password again (`reprompt`) | Listed, marked locked: choosing it opens the popup for the master password. (Open question 4.) |
| The site wants the user verified (`userVerification: "required"`) | Open question 3. |
| Chosen | Signed, the card closes, the page gets its answer. With a counter above 0, it's saved first; if that fails, the card says so and keeps "Use Another Passkey". |
| "Use Another Passkey" | Hand off: the browser's prompt. |
| Escape, the card's ×, or no answer before the site's timeout | The page gets the browser's "not allowed" error, as when its own prompt is cancelled. |
| The page aborts, navigates, or asks again | The card closes. Asking again replaces the card. |
| It locks or a sync changes its passkeys while the card shows | The card shows the new state. |

### In the menu (username field)

The menu shows the field's Bitwarden passkeys as rows above the logins, with the passkey icon, and "Use a Passkey" at the bottom as today (it opens the browser's list). Only while the page has a conditional request: the field has the `webauthn` autocomplete token, and that's what pages set it for. Locked with passkeys, the menu's existing Unlock row covers it.

## Saving a new passkey

The site asks to create one (`create`, after the user asked it to on its page). Where it goes follows the saving planner ([saving.md](saving.md)) with its own default, "Save new passkeys to" (`saveNewPasskeysTo`). Only accounts with the passkeys part take part. Apple doesn't: macOS asks for its own when we hand off.

| Situation | What shows |
|---|---|
| No account takes passkeys, or the user turned it off | Nothing: hand off. |
| The site lists passkeys it has already (`excludeCredentials`), and one is in Bitwarden | The card: "This passkey is already saved in Bitwarden." The page gets "not allowed", as the spec asks. |
| The default account is unlocked | The card: "Save Passkey to Bitwarden?" for `userName` on the site, Save, "Save Another Way" (hand off), Not Now. |
| … it has a login for the site with that username and no passkey | Saved into that login. |
| … that login has a passkey already | "Replace the passkey saved for alice?" (a login holds one). Open question 6. |
| … no login matches | A new login: named after the site (`rp.name`, else the host), username `userName`, the site's address, no password. |
| The default is locked | "Save Passkey to Bitwarden? · Locked", Unlock & Save, "Save Another Way". |
| Several accounts take passkeys | "Save to … instead", as for logins and cards. |
| The site doesn't accept ES256 (`pubKeyCredParams` without -7) | Hand off: Bitwarden only makes P-256 keys. |
| The save fails (offline, edited elsewhere) | The card says so, to try again; nothing reaches the page until it's saved. |
| Not Now, Escape, the site's timeout | The page gets "not allowed". |

## Settings

- **Each Bitwarden account, "Passkeys"** (on by default, on the account's page in the popup): its passkeys are offered and new ones can be saved there. With it off on every account, the page script and its content script are unregistered: pages never get them.
- **"Save new passkeys to"**, like logins and cards, once more than one account keeps passkeys.
- **"Passkey fields"** (was "Passkeys"): hides the browser's passkey list on login fields behind an icon. Unchanged, only renamed so the two don't read alike.

## The code

Nothing outside the adapter names a provider, as for cards:

- **`Account.passkeys?: Passkeys`**, an optional part in `src/accounts/types.ts`. Having it is the capability (`capabilitiesOf` gets `passkeys`, and `savePasskeys` with `saving`).
  - `forSite(rpId)`: the passkeys for the site, without keys (id, credential ID, username, discoverable).
  - `signIn(id, request)`: the assertion for a request (rpId, challenge, origin, verified or not). The key never leaves the adapter; the counter is handled inside.
  - `anySaved()`: whether it has passkeys at all. Works while locked.
  - `saving`: `saved(credentialIds)` (for `excludeCredentials`) and `save(passkey)`.
- **`packages/webauthn`**, like `packages/otp`: the protocol and nothing else. Client data, authenticator data, the attestation object (CBOR), COSE keys, DER signatures, rpId checks, the JSON shapes of options and results. Tested against `@simplewebauthn/server` (a dev dependency only).
- **`packages/bitwarden`** (`passkeys.ts`): decrypting and encrypting `fido2Credentials`, in the vault model next to logins and cards.
- **The registry** merges `forSite` across the accounts whose passkeys are on, and the saving planner has a third kind, `passkey` (`src/saving/plan.ts`), so "where does it go" is the same code as for logins and cards.
- **`src/passkeys/`**:
  - `page.ts`: the page script's code (wrapping `get`/`create`, the JSON, building `PublicKeyCredential` objects with the browser's prototypes).
  - `requests.ts` (`PasskeyRequests`): every decision: hand off, the card, the menu, the save card.
  - `cards.ts` (`PasskeyCards`): the sign-in card's state, following account changes.
  - `scripts.ts`: registering the two scripts at run time.
- **Pages:** `entrypoints/passkeys-page.content.ts` (the page script), `passkeys.content.ts` (the relay), `passkey/` (the card), the passkey rows in the menu, and the popup's "Confirm It's You" screen for the master password check.

## Security

- The page script is the one new thing in every page. It's small, holds no secrets, and only passes requests on. The page can see it, call it, and break it: none of that reaches anything, by rule 4.
- The background works out the origin from the sender's tab and frame URL, checks the rpId against it (equal, or a registrable parent domain), builds the client data itself, and signs only its hash. A related-origin rpId (`/.well-known/webauthn`) is handed off.
- A choice comes only from our frames (the card, the menu), each with its nonce, as the menu does today. A page message saying "the user picked X" is never acted on.
- The private key is decrypted only for signing, inside the adapter, and dropped after.
- Nothing new is kept while locked: no list of sites with passkeys.
- threat-model.md gets the page-script surface.

## Known limits

- Passkeys in iframes from another site (embedded sign-ins) are handed off. They need the frame's permissions policy, which Bitwarden spent a lot of code on. Revisit when it's asked for.
- Related-origin rpIds are handed off.
- The browser's newer "signals" (`PublicKeyCredential.signalUnknownCredential` and similar, which tell a password manager a passkey was removed) go to the browser untouched.
- Only P-256 keys, like Bitwarden.

## Checked

1. Firefox (MV2, 161): `world: "MAIN"` scripts work from the manifest and from `scripting.registerContentScripts`, before the page's own scripts, under a strict CSP.
2. The browser hand-off (calling the browser's own `get`/`create`) shows the browser's prompt in Chrome for Testing 1248 and Helium 0.22.7.1, even when the page doesn't have focus.
3. What we give sites passes `@simplewebauthn/server` (unit tests and e2e), and `instanceof PublicKeyCredential`, `toJSON()` and `getClientExtensionResults()` on the page (e2e).
4. Not yet: a passkey made in Bitwarden's own apps used by us on a real site, and one made by us used in Bitwarden's apps.

## Decisions

1. **Locked, with passkeys:** the card offers "Unlock Bitwarden" next to "Use Another Passkey", only when the account has passkeys at all (`anySaved`). Without any, the request goes to the browser silently.
2. **Modal sign-in:** the card in the page's top right corner, like the save card. No new window.
3. **User verification:** a click in our card is "user present". When the site says "required", Touch ID or the Mac's password (companion, as the account unlocks) or the master password (the popup's "Confirm It's You") is asked first, and the result says "verified". Otherwise it says "not verified", which sites asking "preferred" accept.
4. **Logins with the master password re-prompt:** their passkeys are left out, as those logins and cards are (a known limit).
5. **The counter** of imported passkeys (above 0) is increased and saved before each sign-in, as Bitwarden does. Passkeys with 0 stay at 0.
6. **Saving when the site's login already has a passkey:** a new login next to it. A login with that username and no passkey gets the passkey added.
7. **The two settings:** the existing one is now "Passkey fields"; the new one is in each Bitwarden account's settings.
