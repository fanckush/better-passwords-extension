# Adding verification codes

What's marked *tested* was tried with the real apps on 2026-12-20; what hasn't been is listed under [Not tested yet](#not-tested-yet).

Turning on two-factor sign-in means getting the site's QR code into a password manager, then typing the first code back into the site. Today that's copying the setup key, opening the app, finding the login, editing it and pasting. Here the menu on the site's own code field does it: choose the login, and the code is added and filled in.

## Rules

1. **Nothing is added without the user choosing the login**, by name and account, as with saving ([saving.md](saving.md)).
2. **The site's field is filled only after the code is saved.** Confirming it turns two-factor sign-in on: a code that was never saved would lock the user out. Where we can't tell (Apple Passwords), the user says so with a click.
3. **A code already there is never replaced silently.** It may be the only way into the account.
4. **The page is read only when asked.** We look for a QR code when the user focuses a code field or opens the popup, never in the background.
5. **The setup key is a secret as valuable as the password.** It isn't written to disk, shown, or logged.

## What each account can do

| | Bitwarden | Apple Passwords (Mac) | Strongbox |
|---|---|---|---|
| Add a code to a saved login | Yes, directly | Its app does, after the user picks the login there | No: its AutoFill can't change entries |
| Know that it was added | Yes | **Not for a login that existed already** (below) | No |
| Know the login has one already | Yes, unlocked | Yes, unlocked, with the same gap | Yes, unlocked |
| Replace one | Yes, after asking | No: the app greys the login out | No |
| Works while locked | No: unlock first | Yes: the request needs no pairing | No |
| What we offer | **Add Verification Code** | **Add in Apple Passwords…**, which opens the app | **Copy Setup Key** |

On Windows, Apple Passwords gets Copy Setup Key too, until adding there is tried.

### How Apple Passwords takes one

*Tested* with the real helper and app in a VM, macOS 27.3 beta 3, in Helium, with throwaway logins.

Command 13 with `setUpTOTPURI` opens the Passwords app on "Choose a password to add this verification code". The user clicks the login, then Add Code, and the app shows the login with its code. If the app is locked it asks for the password first, and then shows the sheet.

- **The issuer decides what's suggested, not the page.** The helper ignores `setUpTOTPPageURL`. Matching logins are listed first, under Suggested:

  | Issuer in the link | Login saved for | Suggested |
  |---|---|---|
  | `GitHub` | github.com | Yes |
  | `github.com` | github.com | Yes |
  | `Acme Corp` | example.com | No |
  | `accounts.three.example` | three.example | **No** |
  | `three.example` | three.example | Yes |
  | none | github.com | No |

  So we set the issuer to **the site the login is saved for**. While Apple Passwords is locked we don't know it, and use the page's registrable domain (`example.com` for `accounts.example.com`).
- **The username isn't used:** with two logins for a site, both are suggested and neither is selected.
- **Without a saved login**, the sheet's + opens an empty form: no username, no site. Saving it adds the login and the code together.
- **A running helper doesn't notice a code added to an existing login.** It isn't listed, `cmd` 17 gives no digits for it, and `cmd` 15 never comes. Asking again (every 200 ms, every second, or once), or listing logins, changes nothing. A new helper lists it at once. A new login with a code does show up in a running helper.

That last one probably affects codes added by hand in the app too (not tried). If so, it exists today: a new code isn't offered until the browser restarts or Apple Passwords is locked and unlocked.

## Finding the setup

In the frame with the code field, or from the popup in the page and its own frames:

1. A link to `otpauth://` ("Open in your authenticator app").
2. A QR code in an `<img>`, `<canvas>` or `<svg>` that's roughly square and visible.
3. Popup only: a picture of the visible tab, which covers images from other sites and QR codes drawn another way. It's taken when the page has an image we can't read, or on a click on Add a Verification Code….
4. Popup only: a key or link the user pastes.

**An image is never requested again.** Some sites make a new key for each request, so the copy we'd read wouldn't be the one on screen. Only pixels the page already shows are used. An image from another site can't be read from the page; that's what the popup's picture is for.

Decoding uses one library in every browser, so it behaves the same everywhere: Chromium's built-in `BarcodeDetector` was there in Helium on the Mac, but we can't count on it in every browser we support. It's `qr` (MIT or Apache-2.0, no dependencies, 17 KB compressed for decoding). It's put in the page only when there's something to read (`entrypoints/code-setups.ts`), so other pages never load it.

Only `otpauth://totp/` with a valid secret is accepted (`parseOtp`). Counter-based codes (`hotp`) and Google Authenticator's export (`otpauth-migration`) are ignored.

## Where it shows

**The menu on the code field**, when a setup is found on the page. The setup page's field is already recognized as a code field.

| Accounts | The menu |
|---|---|
| A login for the site, Bitwarden unlocked | "Add Verification Code", the username under it, and the account's badge |
| A login for the site, Apple Passwords unlocked | "Add in Apple Passwords…", the username under it |
| Several logins | A row for each. The one the QR code names comes first; none is chosen for the user |
| The login has a code already, Bitwarden | "Replace Verification Code…", which asks first |
| The login has a code already, Apple Passwords | "Remove Code in Apple Passwords", which opens it |
| No login, Bitwarden | "New Login in Bitwarden", with the QR code's username and no password, as for passkeys |
| No login, Apple Passwords | "Add in Apple Passwords…" |
| Bitwarden locked | "Unlock Bitwarden to Add a Code" |
| Apple Passwords locked | "Add in Apple Passwords…": no unlock needed |
| Strongbox | "Copy Setup Key" |
| A Bitwarden login that asks for the master password again | "Copy Setup Key": we don't fill or change those |
| No account set up, or none available here | Nothing |

Codes already saved for the site stay in the list, below these rows (above them when this setup is in a login already). On a page without a setup, nothing changes.

**The popup** shows the same rows for the current page, for setups where the QR code and the field are on different steps, plus **Add a Verification Code…**, which reads the picture of the tab and otherwise asks for the key. That link waits until an account is unlocked; a setup found on the page is offered while locked too.

Both follow the "Verification codes" setting.

## After choosing

**Bitwarden**

1. Save the login with the new `login.totp`, everything else kept, with `lastKnownRevisionDate` and `encryptedFor`.
2. Once the server has accepted it, fill the field with the current digits.
3. On an error nothing is filled, and the menu says why, with the same rows to try again. If the login was edited elsewhere: sync, check again that it has no code, then try once more.

**Apple Passwords**

1. Send the link. The Passwords app comes to the front.
2. Back on the page, the menu shows **Added in Apple Passwords? Fill Code**, and Open Apple Passwords Again.
3. The click fills the digits, worked out from the setup we still hold, since the helper can't give them.
4. Until Apple Passwords is unlocked again, the menu on that site's code field, and the popup, offer "Unlock Again to See New Codes" while the helper doesn't list the new one.

The digits are worked out at the moment of filling. Nothing presses the site's button.

## Other cases

| Case | What happens |
|---|---|
| The page shows a new QR code after one was added | It's another setup: the rows start over |
| The same setup is already in that login | No row to add it there: its saved code comes first |
| The user cancels in the Passwords app | We can't tell. The row stays as a question, so nothing is claimed |
| The site turns the digits down | The menu still offers Fill Code, with new digits |
| The field is on the next page of the same site | The held setup is offered there |
| The account locks before the save | Nothing is written; the row turns into unlocking |
| Two setups on one page | Each gets its own rows, named by the QR code's issuer and username |
| The code is wanted in two accounts | After the first, the rows for the others stay |

## Security

- **What a page can do:** show a QR code of its choosing. It's only ever offered for that page's own logins, and added only by a click in our menu. The worst case is a wrong code on that site's own login, which is why replacing one asks first.
- **Names from a QR code** are shown as text, shortened, next to the site's real address, never instead of it.
- **Where the setup key is held:** `storage.session`, which stays in memory, for that tab and site. It's dropped when the tab closes or leaves the site, when any account locks, and after 10 minutes. One we saved ourselves is dropped as soon as its code is filled; one handed to an app stays, as the site may ask for another code. The menu's frame gets the names only.
- **The popup's picture of the tab** is decoded and dropped in the popup. It's never stored or sent.
- **Another site's frame** can't offer a setup: only a frame of the tab's own origin is read.
- **Reports** ([reports.md](reports.md)) leave out images, canvases and SVGs, and replace setup keys in text.

## In the code

Codes have an optional `adding` part next to `OneTimeCodes` (`src/accounts/types.ts`), as logins have `saving`, so the menu never asks which provider it is:

- `"direct"`: it saves and reports back (Bitwarden)
- `"in-app"`: it hands over and can't tell (Apple Passwords)
- none: Copy Setup Key (Strongbox)

Reading a page is `src/codes/`, what's held and what each account can do with it is `src/background/code-setups.ts`, and the rows both the menu and the popup draw are `src/codes/rows.ts`. `test/unit/code-setups.test.ts` goes through every mix of accounts, logins, locks and existing codes; `test/e2e/add-code.spec.ts` reads each kind of QR code.

## Decisions

| Question | Decided |
|---|---|
| Apple Passwords can't confirm the code was added. Fill anyway? | Ask: "Added in Apple Passwords? Fill Code" |
| New Apple codes don't show until the next unlock | Say so on that site. Don't lock by ourselves: without the companion app, that means typing a pairing code again |
| Replace an existing code in Bitwarden? | Yes, after asking |
| No saved login in Bitwarden | Offer a new one without a password |
| Right-click to scan an image (in #78) | Left out: the menu and the popup cover it, and it needs another permission |

## Not tested yet

- Apple Passwords on macOS 27.0.1, the released version when this was written, and whether its helper misses new codes too
- The finished feature with the real Apple Passwords app: the app's side and the menu's were each tried, but only with a stand-in between them
- Windows: the helper says it supports setups (`scanForOTPURI`). Not offered there until it's tried
- Real sites' setup pages: how many show a QR code we can read from the page
- The popup's picture of the tab, in each browser
- A login saved for a subdomain (`accounts.example.com`), with that as the issuer
- Saving a code to a real Bitwarden account, a shared one the user can't edit, and whether Bitwarden's free plan limits codes
