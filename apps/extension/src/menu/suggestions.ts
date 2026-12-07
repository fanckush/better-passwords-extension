// What the inline menu (entrypoints/menu/main.ts) offers, decided apart from drawing it: which
// logins are left for what's typed in the field, how they're grouped, and what an email field
// suggests (saved logins, Hide My Email, the user's own addresses).

import type { AccountView } from "../accounts/types.ts";
import type { EmailSuggestions, LoginsResult } from "../messages.ts";

export type Login = LoginsResult["logins"][number];

/** From this many logins saved for other sites, they wait behind a row while the page has its own. */
export const ELSEWHERE_COLLAPSED_FROM = 3;

const startsWith = (text: string, prefix: string) => text.toLowerCase().startsWith(prefix);
const prefixOf = (query: string) => query.trim().toLowerCase();

/**
 * The logins a login field's menu lists for what's typed in it: those whose username it starts.
 * None left (a new username, probably): the menu hides. On the password step after one where a
 * login was chosen, just that one (listed first), the others a click away (`others`, their count);
 * back on the username step the user may well be after another one: all of them.
 */
export function loginsFor(
  logins: Login[],
  query: string,
  step: { onPasswordField: boolean; chosen?: string | undefined; showOthers: boolean },
): { shown: Login[]; others: number } | undefined {
  const prefix = prefixOf(query);
  const matches = logins.filter(({ username }) => startsWith(username, prefix));
  if (matches.length === 0) return undefined;
  const focused =
    step.onPasswordField && step.chosen !== undefined && !prefix && !step.showOthers && matches.length > 1;
  return focused ? { shown: matches.slice(0, 1), others: matches.length - 1 } : { shown: matches, others: 0 };
}

/**
 * Logins grouped: the page's own (and the one chosen on the previous step), then under a line those
 * offered from a sibling subdomain or related domain. With none of its own (Google's sign-in, saved
 * for myaccount.google.com), they're the page's: no line. With `collapse`, many from other sites
 * wait behind a row (`collapsed`) unless the user asked for them (`showElsewhere`).
 */
export function loginGroups(
  logins: Login[],
  options: { chosen?: string | undefined; collapse: boolean; showElsewhere: boolean },
): { own: Login[]; others: Login[]; collapsed: boolean } {
  const own = logins.filter((login) => !login.elsewhere || login.ref === options.chosen);
  const others = logins.filter((login) => !own.includes(login));
  if (own.length === 0) return { own: others, others: [], collapsed: false };
  const collapsed =
    others.length > 0 && options.collapse && !options.showElsewhere && others.length >= ELSEWHERE_COLLAPSED_FROM;
  return { own, others, collapsed };
}

/** The account each login is from, for its badge. */
export function sourceAccounts(logins: { account: string }[], accounts: AccountView[]): Map<string, AccountView> {
  const ids = new Set(logins.map((l) => l.account));
  return new Map(accounts.filter((a) => ids.has(a.id)).map((a) => [a.id, a]));
}

/** What an email field's menu offers, by section. */
export interface EmailOffer {
  /** Something's typed: the hints step aside, and the addresses it starts come before Hide My Email. */
  typing: boolean;
  /** The site's saved logins whose username starts what's typed (`withLocked`: then the accounts still locked). */
  logins?: { hostname: string; logins: Login[]; withLocked: boolean };
  /** None can be listed until unlocked: unlocking is offered first. */
  unlock: boolean;
  /** The user's own addresses from their contact card, or what they need first. */
  contacts?: { emails: string[] } | "hint" | "needs-contacts";
  hideMyEmail?: { address: string } | "create" | "hint" | "signed-out" | "needs-icloud-plus" | { error: string };
}

/**
 * What an email field offers for `query`: first, like Safari, the logins saved for the site (it
 * may well be a sign-in); Hide My Email; and the user's own addresses (not again if saved). Typing
 * an address of one's own leaves only those it starts and doesn't already complete, with Hide My
 * Email after them for a change of mind (never on its own: that would keep a menu open with nothing
 * that matches).
 */
export function emailOffer(suggestions: EmailSuggestions, query: string): EmailOffer {
  const { hideMyEmail: hme, contacts, logins } = suggestions;
  const prefix = prefixOf(query);
  const typing = prefix !== "";
  const completes = (address: string) => startsWith(address, prefix) && address.toLowerCase() !== prefix;
  const offer: EmailOffer = { typing, unlock: !typing && logins?.state === "locked" };

  const usernames = new Set<string>();
  if (logins?.state === "ready") {
    for (const { username } of logins.logins) usernames.add(username.toLowerCase());
    const starting = logins.logins.filter(({ username }) => startsWith(username, prefix));
    offer.logins = { hostname: logins.hostname, logins: starting, withLocked: !typing };
  }

  let ownEmails: string[] = [];
  if (contacts.state === "ready") {
    ownEmails = contacts.emails.filter((email) => completes(email) && !usernames.has(email.toLowerCase()));
    offer.contacts = { emails: ownEmails };
  } else if (!typing && contacts.state === "hint") {
    offer.contacts = "hint";
  } else if (!typing && contacts.state === "needs-contacts") {
    offer.contacts = "needs-contacts";
  }

  if (hme.state === "hint") {
    if (!typing) offer.hideMyEmail = "hint";
  } else if (hme.state === "ready") {
    const { address } = hme;
    if (!typing || ownEmails.length > 0 || (address && completes(address))) {
      offer.hideMyEmail = address ? { address } : "create";
    }
  } else if (!typing && (hme.state === "signed-out" || hme.state === "needs-icloud-plus")) {
    offer.hideMyEmail = hme.state;
  } else if (!typing && hme.state === "error") {
    offer.hideMyEmail = { error: hme.message };
  }
  return offer;
}
