# Saving logins and cards

Where a save goes, and when the user is asked, for every kind of item (logins, payment cards) and every set of accounts: one account or several, Apple Passwords next to Bitwarden or two Bitwarden accounts, some locked. The decision is made in one place (`apps/extension/src/saving/plan.ts`); the save card on the page only shows it and runs what the user picks (`src/saving/save-cards.ts`, `entrypoints/save/`).

## Rules

1. **Nothing is written to an account the user didn't see named on the button they clicked.** A save never falls back to another account: a locked one is unlocked first, one that can't be used in this browser says so, and the user may pick another one explicitly ("Save to … instead"). What's written is checked again right before writing; if that changed (it locked, a sync brought the item), the card asks again.
2. **An item saved as is needs nothing.** One saved with something else is updated where it is. Otherwise it's new, for the kind's default account.
3. **Each kind of item has its own default account**: "Save new logins to", "Save new cards to" (settings `saveNewLoginsTo`, `saveNewCardsTo`; `SAVE_TO_SETTING` in `src/accounts/save-to.ts`). It's shown in the setup page and the popup only when two or more accounts can take that kind; until the user picks one, it's the first in their order, and the card always names it. A picked account that can't be used in this browser stays picked, listed as "not available here".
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

- A password sent with no username (a password-only step) while an account is locked isn't offered: which saved login it belongs to can't be told, and saving it as a new login without a username could duplicate one.
- Of two cards saved with the same number in one account, the one changed last is updated.
- The card lives in the page. A sign-in that redirects (or reloads) again after the card showed takes it along: for 15 seconds after it first shows, a card still asking shows again on each page its tab loads on the same site (#73). Past that, on another site, or once answered, a navigation leaves it gone: an unanswered one ends after 2 minutes, and one already told to "Unlock & Save" still saves once unlocked, without a card to say so. It doesn't follow longer, so it never trails the user around the site.
