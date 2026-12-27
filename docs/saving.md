# Saving logins and cards

Where a save goes, and when the user is asked, for every kind of item (logins, payment cards) and every set of accounts: one account or several, Apple Passwords next to Bitwarden or two Bitwarden accounts, some locked. The decision is made in one place (`apps/extension/src/saving/plan.ts`); the save card on the page only shows it and runs what the user picks (`src/saving/save-cards.ts`, `entrypoints/save/`).

## Rules

1. **Nothing is written to an account the user didn't see named on the button they clicked** (or, with [saving without asking](#saving-without-asking) on, in the settings). A save never falls back to another account: a locked one is unlocked first, one that can't be used in this browser says so, and the user may pick another one explicitly ("Save to … instead"). What's written is checked again right before writing; if that changed (it locked, a sync brought the item), the card asks again.
2. **An item saved as is needs nothing.** One saved with something else is updated where it is. Otherwise it's new, for the kind's default account.
3. **Each kind of item has its own default account**: "Save new logins to", "Save new cards to" (settings `saveNewLoginsTo`, `saveNewCardsTo`; `SAVE_TO_SETTING` in `src/accounts/save-to.ts`). It's shown in the setup page and the popup only when two or more accounts can take that kind; until the user picks one, it's the first in their order, and the card always names it. A picked account that can't be used in this browser stays picked, listed as "not available here". Logins can go to **all accounts** instead (`SAVE_TO_ALL`, see below).
4. **Locked means "not yet", not "no".** A locked account can't be looked into, so whatever depends on it is checked once it's unlocked, never guessed.
5. **"Saved" is said only once it's saved.** Apple's helper doesn't report a changed password; that's assumed (see `SaveOutcome`), and our card closes as macOS asks instead of saying anything.

## What each provider can tell

| | Bitwarden, unlocked | Bitwarden, locked | Apple, unlocked | Apple, locked | Strongbox, unlocked | Strongbox, locked |
|---|---|---|---|---|---|---|
| A login for this site and username? | Yes | Can't tell | Yes | Can't tell | Yes | Can't tell |
| The same password? | Yes | Can't tell | Not without Touch ID; macOS skips an identical one without asking | Can't tell | Yes | Can't tell |
| Any cards at all? | Yes | Yes (item types aren't encrypted) | Keeps no cards | Keeps no cards | Keeps no cards | Keeps no cards |
| This card, with the same details? | Yes (by number) | Can't tell | n/a | n/a | n/a | n/a |
| Can a saved login be changed? | Yes | Once unlocked | Yes (macOS asks) | Once unlocked | **No**: new logins only | No |

Nothing that would answer these while locked is kept: an index of sites or card numbers on disk would give away what locking protects.

## The plan

`Saving.plan(item)` looks at the accounts that keep that kind of item (set up in this browser), in the user's order:

| Situation | Plan | The page |
|---|---|---|
| No account keeps it (only Apple, on a payment form) | `none` | Nothing. |
| An unlocked account has it as is (also when another has it changed) | `saved` | Nothing. |
| An unlocked account has it with something else | `update` there; of several, the one it was filled from (`filledFrom`), the others offered | "Update Card in Bitwarden (work)?", with what changes ("Expiry 08/25 → 01/30", "New security code"), never a secret. |
| Nobody unlocked has it; the default is unlocked | `new` to the default, the others offered | "Save to Bitwarden?" + "Save to … instead". |
| … the default is locked (or all are) | `new` to the default, locked | "Save to …? · Locked", **Unlock & Save** (Apple: **Unlock**, as macOS then asks). |
| … the default can't be used in this browser | `new` to it, `unavailable`, the others offered; `none` if there are no others | "Apple Passwords isn't available in this browser" + "Save to … instead". |
| An unlocked account that can't change saved logins (Strongbox, `LoginSaving.updates: false`) has it with another password | `update` there, `to.updates: false` | "Change the password in Strongbox", with **Copy Password**: the user pastes it there. Nothing is written; a write asked anyway is refused. |
| … a locked account may have a card (it has cards) | `mayHave` | "Bitwarden (work) is locked and may already have this card." Never said for logins: a locked account can't tell which sites it has. |

An account is named by its label, with its email when another account has the same label ("Bitwarden (me@work.example)").

A provider that asks the user itself (macOS, `LoginSaving.asksFirst`) gets the item straight away when it's unlocked: no card from us, as two prompts for one save is one too many. Locked, it can't ask, so our card does, to unlock it.

## All accounts

"Save new logins to" offers "All accounts" when two or more save logins (#102): whoever picks it wants the same logins in each, so it asks more than the rest of this page does. It's for logins only: one card or passkey isn't meant to live in several places.

The plan is one `AllPlan`: a row per account that keeps logins, each worked out apart from the others. A row depends on what its account can do (`LoginSaving`: `asksFirst`, `updates`, `comparesPasswords`), never on which provider it is, so another provider, a third Bitwarden account or several Strongbox databases are only more rows.

| Row | When | Saving |
|---|---|---|
| Not saved yet (`new`) | Unlocked, doesn't have it | Adds it. |
| New password (`changed`) | Has it with another password | Updates it. Where it can't be updated (Strongbox): **Copy Password**, and nothing is written. |
| Has this login (`unsure`) | Has it, can't compare passwords (Apple Passwords) | Hands it over: macOS asks if the password differs, and skips an identical one. |
| Already saved (`same`) | Has it as is | Nothing. |
| Locked (`locked`) | Can't be looked into | **Unlock** first. |
| Couldn't save (`failed`) | Didn't answer, or the write failed | **Try Again**, for that account alone. |
| Not available in this browser (`unavailable`) | Apple's helper blocked, say | Nothing; it doesn't hold the others up. |

- **It asks** when any row is new, changed, locked or failed: also about a login only one account is missing, and at each sign-in while an account is locked. With nothing but `unsure` rows left, there's no card: the provider sorts it out.
- **Nothing is written before the user's answer.** "Save to All" waits until no row is locked. "Save to Unlocked Only" leaves the locked ones out.
- **Writing** goes one account at a time, those that ask the user themselves last. One failing doesn't stop the others. One that locked, or turned out to have another password, is asked about again.
- **The card stays** until every row is done or the user closes it. A password changed in Apple Passwords says "Sent to", as its helper never confirms one.
- **A generated password** stays in the popup's list until every account surely has it. Save there opens this card on the page, also on a site in "Never for This Site", as the user asked for it.
- **"Never for This Site"** is offered unless a row is `changed`. On such a site, accounts without the login are left out, and the card only shows for a known changed password.
- **Accounts changing meanwhile**: a removed one's row goes. With one account left, or one picked instead, the usual card takes over, or the card ends if something was saved already. "All accounts" stays picked for when another is added.

Every mix of two and three accounts (what they can do, their state, what they have) goes through the real plan and card in `test/unit/save-all.test.ts`.

## Saving without asking

"Save new logins without asking" (`saveWithoutAsking`, off by default) skips the question for one case: a **new login with a username**, for a default account that's **unlocked**. It's written at once, and the card only says "Saved". Everything else asks as before: a changed password, a login without a username, a locked account, a card, a passkey, "All accounts", and a write that failed or turned out not to be new. "Never for This Site" still holds.

A site gets 3 of these an hour, then the card asks: a page that keeps sending new logins can't fill the vault unseen. The switch is there only when the default account is one we ask for: macOS always asks for Apple Passwords.

## The card

```
ask ── Save, to an unlocked account ──▶ write ──▶ done: saved, updated, or already saved
 │                                         └──▶ ask again: saved there with something else
 │                                               (an update needs its own yes), or it locked
 ├── Save, to a locked one ──▶ waiting: the popup opens to unlock it ──▶ (unlocked) write as above
 └── Not Now, Never for This Site, no answer (2 minutes) ──▶ closed, nothing saved
```

While it asks or waits, the card follows the accounts (`SaveCards`): one locking turns its Save into Unlock & Save; one unlocking, from the card or anywhere else, works the plan out again. After an unlock:

- saved there as is: "Already Saved", nothing written
- saved with something else: it asks to update, saying so ("It's already saved there with a different password.")
- not saved: it saves, as the user said
- found in another account that's unlocked now (one Touch ID can unlock several): the plan for that account, asked again
- Apple: macOS asks, and our card closes

A failed write (offline, edited elsewhere) shows the error on the card to try again; Bitwarden syncs and tries once more by itself when the item was edited elsewhere. An account removed meanwhile ends the card.

The background tells the card it changed through the page's content script, which nudges the card's frame (`save-card-refresh`); the card then asks the background what it shows. The nudge carries nothing, so a page sending one only makes the card ask again.

## Kept apart

- "Never for This Site" is kept for logins and cards apart (`neverSaveSites`, `neverSaveCardSites`).

## Never for This Site

It's offered, and kept to, only for a new item going to an account we ask for (`offersNever` in `plan.ts`):

- **New items only.** An item saved there already, with something else now, is still asked about: a login the user keeps for the site stays up to date. The card for an update has no Never.
- **Not for a provider that asks itself** (macOS, for Apple Passwords). Unlocked, it gets the item straight away and asks in its own way; locked, our card asks to unlock it, without Never. A locked Apple Passwords can't tell a new login from a changed password, so a Never there could silently stop an update.
- A site on the list still gets a card where the plan is otherwise (an update, or a save to Apple Passwords).
- The "Payment cards" switch turns card saving off along with filling.

## Known limits

- Saving to all accounts relies on macOS skipping an identical password without asking (see the table of providers above). Saving on Windows isn't tested.
- A password sent with no username (a password-only step) while an account is locked isn't offered: which saved login it belongs to can't be told, and saving it as a new login without a username could duplicate one.
- Of two cards saved with the same number in one account, the one changed last is updated.
- The card lives in the page. A sign-in that redirects (or reloads) again after the card showed takes it along: for 15 seconds after it first shows, a card still asking shows again on each page its tab loads on the same site (#73). Past that, on another site, or once answered, a navigation leaves it gone: an unanswered one ends after 2 minutes, and one already told to "Unlock & Save" still saves once unlocked, without a card to say so. It doesn't follow longer, so it never trails the user around the site.
