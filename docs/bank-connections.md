# Bank connections (Plaid and similar)

Some sites connect your bank through a service such as Plaid. The service opens its own window inside the page, an iframe from `cdn.plaid.com`, and asks for your bank's login there: "Log in to PayPal" on app.useorigin.com (#65). That form is on a third site. It isn't the page's site and it isn't the bank's, so autofill has nothing to offer. Without what's described here, you'd have to search for the bank's login in the popup and choose Fill Anyway (see [view-all.md](view-all.md)).

The extension knows a short list of these services. In a frame from one of them, it notices which bank you picked. The popup then offers that bank's logins and fills them into the service's frame.

## What's trusted, and why

- **The frame's origin decides.** A bank is taken only from a frame whose exact origin is on the list, as the browser reports it. A page can draw a lookalike window, in its own document or in a frame from its own server, but not from that origin, so nothing is offered there.
- **Only that frame is filled.** The page around it can't read it. The service gets the password, as it would if you typed it.
- **What the frame says is a hint.** A bank only decides which sites are looked up. A login shows only if an account has one saved for such a site.
- **Popup only.** The page draws the inline menu of frames inside it, so a hostile page could cover or move a menu over a real Plaid window, and a lured click would connect your bank to its account. No page can cover the popup.

Filling doesn't ask first, unlike Fill Anyway: the bank was named by the service's own frame, not by the page.

Plaid marks its fields to be left alone by 1Password, LastPass, Proton Pass and Bitwarden (`data-1p-ignore` and the like). Those would offer the page's login or ask to save the bank's for the page's site. We do neither, and fill only on a click in the popup, so the marks aren't followed.

## Services

Each service is one file in `src/bank-connections/services/`, the only place that knows its origins and markup (`BankConnectionService` in `src/bank-connections/types.ts`):

- **`origins`:** the exact origins of its frames, HTTPS only.
- **`watch(document)`:** runs in its frame (`entrypoints/bank-connections.content.ts`) and answers which bank's sign-in is showing: a name, and a website if the service showed one.
- **`smallestField`:** only if its design shrinks empty fields. Our fill takes fields under 2 pixels for hidden ones and skips them.

`services/index.ts` lists them, and nothing else names a service. A new service is a file and a line there. A service that moves or changes its markup changes in its own file, with its recorded frames in `test/fixtures/`.

The background (`src/background/bank-connections.ts`) finds the frames, asks them, looks up the logins and fills. Before filling it checks again that the frame is still on the service's origin, still shows that bank's sign-in, and that the login is one of that bank's.

## Plaid

Checked against its sandbox in December 2026 (Link 2.0.3236), in the US in English and in Germany in German:

| Step | What its frame shows |
|---|---|
| Bank search, and Germany's list | The bank's name and website ("PayPal", "www.paypal.com") |
| The popular banks in the US, and a bank's group | The name only, for the popular ones just as their logo's `alt` |
| Signing in | A heading with the bank's name ("Log in to PayPal", "Bei Platypus Embedded SCA Bank anmelden"), the username and the password. Empty fields are 1 by 1 pixel in the US design. |

The wording comes from Plaid's server in the user's language, the page's `lang` stays `en`, and Plaid's events name the bank only once its window closes. So no sentence is parsed: the watcher remembers the entry the user picked, and reports it while a heading over a password field contains that name.

Banks that sign in on their own site (OAuth) open that site, where autofill works as usual.

## Name to sites

`src/bank-connections/bank-sites.ts`, shared by every service. A website is looked up as it is, and as its registrable domain. A name alone becomes a few sites: a country tag is dropped ("ING (DE)"), the words are joined with nothing and with dashes ("Bank of America": `bankofamerica`, `bank-of-america`), and each is tried on `.com` and on the page's own ending, eight sites at most. Of a name with a dash, the part before it is tried first. The part after it is never tried alone ("First Platypus Bank - OAuth" isn't `oauth.com`).

## Cases

| Situation | What the popup shows |
|---|---|
| No account unlocked | The unlock card. The bank shows once one is unlocked. |
| Logins saved for the bank, in one account or several | "PayPal, in the Plaid window" over them, above the page's own under This Site. Badges when several accounts are unlocked. |
| None saved, or the site can't be told from the name | "No PayPal login saved." Search still finds it, to copy. |
| Plaid's window closed, or back on its bank list | Nothing extra |
| The window moved on between opening the popup and the click | Nothing is filled. "The page changed. Try again." |
| A window that isn't from a listed origin | Nothing extra |
| Plaid changed its markup | Nothing extra. Search and copy still work. |
| Plaid's window was open before the extension was installed or updated | Nothing until a bank is picked again |

## Not in this

- Verification codes in the service's window, and saving a login typed there.
- Returning users, whom Plaid shows their saved banks after a phone number: not tested.
- Other services (Tink, TrueLayer…), until someone records their frames.
