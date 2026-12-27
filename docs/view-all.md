# Searching all passwords

Some sites ask for a login that's saved for another site. Klarna, Sofort, Tink and Plaid ask for your bank's login on their own pages, so the page's logins are the wrong ones and autofill offers nothing. The popup's search finds a login wherever it's saved, fills it into the page after asking, or copies it.

Search is in the popup only. The popup is the browser's own UI, which no page can frame, cover or imitate. The inline menu lives inside the page, so it lists only the logins for the page's site (and a login linked to this tab, below).

## What each account can find

An account says how it searches (`Logins.search` in `src/accounts/types.ts`):

- **Any text (Bitwarden).** The whole vault is readable while it's unlocked, so a query matches any part of a login's name, username or saved sites, case ignored. That covers logins saved without a site, too.
- **A full site (Apple Passwords).** Apple's helper lists logins only for an exact site, and the extension keeps no list of sites of its own. So it's asked only once the query is a site. The rest is in [What Apple's helper finds](#what-apples-helper-finds).

A query counts as a site when it reads as a hostname with a dot, once the scheme, path, port and spaces are stripped (`siteQuery` in `src/accounts/search.ts`). That means `my-bank.de`, `www.my-bank.de` and a pasted `https://www.my-bank.de/login` all count. `my-bank` doesn't, and neither does `bank`.

When the query isn't a site, or nothing is found, the popup shows an **Open Passwords** row while an account that finds only full sites (Apple) is unlocked. It opens Apple's Passwords app with its search box ready, where the app's own search finds anything. The app can't be opened on the query itself: given a full site (`https://github.com`) it searches for it, but anything else (`https://github`) leaves the search box empty. A full site is a query our own lookup answers already.

## The popup

The search box is always at the top while an account is unlocked.

- **Empty:** the page's logins, as before.
- **Typing:** results from every unlocked account, under **This Site** and then **Other Sites**. Each row shows the username, the site it's saved for, and its account's badge when more than one account is unlocked.

A result is under This Site when autofill offers it on this page anyway: one of the page's own logins, or the login linked to the tab (below). The page's own logins are matched by username too, since Apple Passwords finds only sites typed in full. They fill as autofill does, without asking.

A result under Other Sites asks first, in the row, every time:

> This password is saved for my-bank.de, not klarna.com.
> **Cancel** · **Fill Anyway**

A login saved without a site says "This password isn't saved for klarna.com." There's no "don't ask again": the question is the check against phishing that matching by site normally does.

Each result also has **Copy Username** and **Copy Password**. A copy is cleared from the clipboard 90 seconds later (see [Copying](#copying)).

## Filling

- **The page first, then the frames in it.** Fills go to the page and its own-origin iframes, then to an HTTPS iframe on another host of the page's site. Fill Anyway also reaches an HTTPS iframe of any other site directly inside the page (a bank box from tink.com on klarna.com). The question names the page, not the iframe. For a known service's window, such as Plaid's, there's no need to search: the popup offers the bank's logins for it by itself (see [bank-connections.md](bank-connections.md)).
- **The site that was asked about.** The background fills only if the tab is still on the hostname the question named. `fillCredentials` then checks the origin again in the page.
- **Multi-step sign-ins.** A username-only step gets the username, and the password waits for the step that asks for it, as autofill does.

## Linked to this tab

After Fill Anyway, the login is linked to the tab for that page's site. On every later step of the same sign-in (the password page, the code page), the inline menu and the popup offer it first, with its site, and fill it without asking again. Its verification codes are offered too: the codes saved for the login's site and username.

A link is kept only in memory and ends when:

- the tab closes,
- the tab moves to another site,
- any account locks (with the other remembered logins),
- or another Fill Anyway in the tab replaces it.

The same site in another tab isn't linked, so the user searches again there.

Sending the form doesn't offer to save the login for the page's site: it's saved already, for its own. A form sent with another username in that tab is offered as usual. The sign-in still counts as with that login, so the code step lists its codes first.

## Copying

The popup writes the copy itself, since the click allows it. The inline menu (a generated password) and the save card do the same. The background then clears the clipboard after 90 seconds by writing an empty one:

- **Chromium:** through an offscreen document, with the `offscreen` and `clipboardWrite` permissions. `clipboardWrite` shows a warning ("Modify data you copy and paste"), so the update that added it (2.4.0) disabled the extension until the user accepted it.
- **Firefox:** from the background page, with `clipboardWrite`. It's an optional permission, asked for by the first copy's click (Firefox asks only while handling one), so an update never stops on a new permission prompt. Without it, copying works and nothing is cleared. The menu and the save card are frames on a web page, which can't ask for it.

The clipboard isn't read first, which would need the "read data you copy and paste" permission. So a clear also wipes anything copied after ours within those 90 seconds. A newer copy of ours starts its own 90 seconds.

Apple asks for Touch ID before a password is read, and the Touch ID dialog closes the popup. Copy Password then works like copying a verification code: it waits for the popup to get focus back, or asks for a click.

## Cases

| Situation | What shows |
|---|---|
| No account unlocked | The unlock card, without the search box |
| An empty query | The page's logins |
| A query that's a site | Apple's logins for that site. Bitwarden's matches for the text. A login found both ways shows once. |
| A query that isn't a site | Bitwarden's matches, and the Open Passwords row while Apple is unlocked |
| Only Apple unlocked, and the query isn't a site | Just the Open Passwords row |
| Nothing found | "No matching passwords." The Open Passwords row shows while Apple is unlocked. |
| A Bitwarden login that asks for the master password again | It's listed. Filling or copying its password says "This login asks for your master password first. Use it from Bitwarden." |
| The tab isn't a page that can be filled (a browser page, a PDF, plain http not allowed, see [local-http.md](local-http.md)) | Results with Copy only |
| The page moves to another site between the question and Fill Anyway | Nothing is filled. "The page changed. Try again." |
| The form is only in another site's iframe | Fill Anyway fills it if the iframe is HTTPS and directly inside the page. Otherwise "No login form on this page.", and Copy still works. |
| Touch ID dismissed | Nothing is filled or copied, and nothing is said. Choosing again replaces the first read. |
| An account locks while results are shown | The popup shows what's there now, as it does for any lock |
| An older query's results arrive after a newer one's | They're dropped |

## What Apple's helper finds

Checked against the real helper on macOS 27 (December 2026), with command 4, "ghost search" (`ACT: 5`) and search (`ACT: 2`) alike:

| `URL` sent | Result |
|---|---|
| `github.com`, `www.github.com` | The site's logins |
| `git`, `github`, `com`, `*`, `.` | No results |
| `https://github.com` | No results |
| `""`, or no `URL` at all | The helper quits, which ends the session (a new code is needed) |

Opening the Passwords app (command 13) with `searchQueryURL` searches for it only when it's a full site: `https://github.com` fills the app's search box, `https://github` leaves it empty.

So the client never sends an empty hostname (`getLogins` and `getPassword` refuse one). A listing's entries carry a `PWD` field that isn't the password: it's the 12-character placeholder "Not Included". Passwords still come only from command 5, after Touch ID.
