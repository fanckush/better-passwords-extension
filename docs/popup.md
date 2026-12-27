# The toolbar popup

What it's for, in order: filling the page's login, copying its code, unlocking, and only then settings. So home has the page's items and nothing else, and everything else is one step away.

## The frame

A browser sizes the popup's window to the page in it. When the page grows after it's shown, the window jumps: it used to open as a 25px line, then become 600px tall. So:

- **The size is in the stylesheet** (340 × 520, `src/ui/pages.css`), and it's there before any script runs. Nothing drawn later changes it: long content scrolls inside.
- **A short window** (the browser is low on the screen) gives the popup less than it asks for. `fitFrame` then makes the frame as short as that, once, so the bar at the bottom stays in sight.
- **A small window of its own** (`popup.html?…`, where the popup can't open) has the window's size instead.

Home's title, search and bar are drawn as soon as the accounts are known. The page's logins come in when they're listed. Codes get 150 ms to come with them, and otherwise join after, below the logins, so no login moves under the pointer.

## Home

From the top:

1. The site, or "Better Passwords" where there's none.
2. Search ([view-all.md](view-all.md)), while something is unlocked.
3. What needs attention: an update, a fixed report, a fill that did nothing, a Bitwarden server without access.
4. A verification code the page is setting up ([adding-codes.md](adding-codes.md)).
5. The page's logins, then its codes. A row to unlock each account that's still locked, where the page has nothing in the others.
6. "Add a Verification Code…", once an account is unlocked, and "Something not working here?" ([reports.md](reports.md)).

**The bar** (`src/ui/dock.ts`) stays in place under all of it: a tile for each account, in colour while unlocked and grey while not, then Lock and Settings. Two accounts of the same password manager carry the first letter of their emails.

| A tile, while the account is | Opens |
|---|---|
| Unlocked | Its page |
| Locked | Its unlock, in the middle of home. The same tile, or Back, closes it |
| Signed out, not set up, not available | Its page, with the way to fix it |

**Lock** locks every account. The tiles go grey, and the popup closes: drawing home again would ask Apple Passwords for a new code right away. One account is locked from its page, and the popup stays.

## Pages

`src/ui/pages.ts` keeps a stack of pages over home. Each slides in from the end side, already drawn, and Back slides it out and puts the focus back on what opened it. With reduced motion they switch without sliding.

| Page | What's in it |
|---|---|
| Settings | Automatic or Minimal, What to suggest, Browser's own suggestions, the accounts and Manage…, where new logins are saved, the Better Passwords app |
| What to suggest | Passwords, codes, cards, strong passwords and emails, Hide My Email, email suggestions |
| Browser's own suggestions | Its passkey and address lists, its password manager |
| An account | Lock or Unlock, Touch ID or Mac password unlock, when it locks, passkeys (Bitwarden), Open |
| Report, setup key | See [reports.md](reports.md) and [adding-codes.md](adding-codes.md) |

A new password manager needs a tile, and a page with the settings it has. Home doesn't change.

**The settings in a tab.** "Open Settings in a Tab", or the browser's own "Extension options", opens `options.html` (`entrypoints/options/`). It has the popup's rows, from the same functions in `entrypoints/popup/settings.ts`, put together by what they're about (`entrypoints/options/pages.ts`):

| Page | What's in it |
|---|---|
| Autofill | Automatic or Minimal, as on the setup page, what to suggest, email addresses |
| Saving | Where new logins, cards and passkeys are saved. Not listed while there's nothing to choose |
| Accounts | Each account with its Lock or Unlock, and Manage…; its passkeys, Open |
| Security | How each account unlocks without its password or code, when it locks, the Better Passwords app |
| Browser | As "Browser's own suggestions" |
| Help | Email, GitHub, the version |

A new row in the popup has to be added to one of these too. The search goes over the rows of all of them (`src/popup/settings-search.ts`). Unlocking still happens in the popup.

**A row says one thing.** A second line is there only when it adds something the name doesn't say: what a switch needs, or what it does. It starts with a capital.

**One switch for two settings.** "Hide passkeys and addresses" sets `hidePasskeyList` and `hideAddressList` together. If they differ from before, it's half on, and the next click sets both. Firefox has only passkeys, and in minimal mode neither is hidden, so the switch isn't there.

## Cases

| Situation | What happens |
|---|---|
| One account, locked | Home opens to its unlock, which can't be closed: there's nothing under it |
| Several accounts, all locked | A row for each. The one being unlocked is remembered when the popup closes and opens again |
| An account locks or unlocks elsewhere while a page is open | The page is drawn again. Home waits until it's back on screen, so no code is asked for unseen |
| A setting is changed on a page | The same: home follows once it's back |
| A page holds something typed or chosen (a report, a setup key) | It's never drawn again while open |
| A page is opened twice, or another before the first is drawn | Only the last one opens |
| A setting can't be saved | The page is drawn again as things are, with the error at the top |
| The first setup, a question from a site, an error | Takes the whole frame, without the bar |

## Where else it's shown

These don't follow by themselves when the popup changes:

- **The website's demo** draws its own copy: `demoPopup` in `apps/site/assets/kit.js`, styled in `shared.css`. The site's questions also say where to find some settings.
- **The README's picture** is taken from the real popup ([store-media.md](store-media.md)).

## Checked

The unit and page tests cover the cases above (`test/unit/popup-screens.test.ts`, `test/integration/popup.test.ts`). The size was measured in Chromium's real toolbar popup: the first frame it lays out is 340 × 520, and stays that. Firefox's popup hasn't been measured.
