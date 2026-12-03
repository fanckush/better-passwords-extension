# Filling our own sign-in forms

A password manager's master password, and the two-step code that goes with it, are often saved in another password manager already: a Bitwarden account's in Apple Passwords, or a work Bitwarden's in a personal one. Our own forms that ask for them offer what the user's other accounts keep, the way a website's login form does, so nobody has to type them or open another app.

Our pages (the setup page, the popup) are no website: no content script runs on them, and their address says nothing about whose sign-in they ask for. So the form names it, and the background looks it up like a page's logins (`src/ui/sign-in-fill.ts`, the `sign-in-*` requests in `entrypoints/background.ts`).

## Whose sign-in it is

Nothing here names a provider. A form says where the login it asks for is saved (`SignInFor` in `src/messages.ts`):

- **A site**, when the form knows it: a new Bitwarden account's form knows its server, so it names that server's web vault (`vault.bitwarden.com`, `vault.bitwarden.eu`, or the self-hosted address once it's a valid one).
- **An account**, when it exists already: its adapter says where it signs in (`Account.signInSite`; Bitwarden: its server's web vault). An adapter without it (Apple Passwords, which unlocks with a code) never gets this.

A form for an account that exists (signing in again, unlocking) names both: the site, and the account, which is never offered its own logins. Another adapter (1Password, say) gets the same by adding `signInSite` and calling `offerSignInLogins` from its sign-in form.

## Where it shows

| Form | Field | Choosing a row |
|---|---|---|
| Sign in (a new account) | Email, Master password | Fills both |
| Sign in again (signed out) | Email, Master password | Fills both; the account's own email is listed first |
| Unlock with the master password (popup) | Master password | Fills it; the account's own email is listed first |
| Two-step code from an authenticator app | Verification code | Types it in, which sends it, as typing does |

Codes Bitwarden emails (two-step by email, a new device) are never offered: no password manager keeps those.

## Cases

| Situation | What shows |
|---|---|
| Another unlocked account has logins for the site | The list opens when the field gets focus, the inline menu's rows: the username, its site, and the account it's from as a badge |
| Nothing saved for it in any unlocked account | Nothing |
| The account that may keep it is locked | Nothing. Locked, it can't tell whether it has one, so nothing is promised. |
| Two accounts of the same provider | Each offers the other's: only the account the form is for is left out |
| Typing in the email field | Only the logins starting with what's typed; none: the list goes away |
| The server changes (bitwarden.com, .eu, self-hosted) | The next time the list opens, it's that server's |
| A self-hosted address not typed in full | Nothing (nowhere to look yet). One mistyped matches nothing saved, so nothing shows either. |
| An account unlocks or locks elsewhere while the field has focus | The list is asked for again |
| Escape, or a row chosen | The list stays shut until the field is clicked or ↓ is pressed |
| macOS asks for Touch ID, and the user cancels | Nothing is filled, and nothing is said. Choosing again replaces the first read. |
| The account locks between listing and choosing | The form's error line says so |

## Security

- Only our own pages may ask: the inline menu (a frame on a website, which a website can frame itself) is refused, like for every request about master passwords (`notFromMenu`).
- The page names where the login is saved, never where it's sent: the master password goes into the form, and from there only to the background that signs in, as if typed.
- The account the form is for is checked again when a password or code is asked for, not only when listing (`Accounts.signInCredential`).
- Nothing new is kept: logins are looked up when the list opens, from accounts that are unlocked.
