// What the inline menu (entrypoints/menu/main.ts) offers, decided apart from drawing it: which
// logins are left for what's typed in the field, how they're grouped, and what an email field
// suggests (saved logins, Hide My Email, the user's own addresses).

import type { AccountView } from "../accounts/types.ts";
import type { EmailSuggestions, HideMyEmailState, LoginsResult } from "../messages.ts";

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

/**
 * Which of the logins listed gets "Last used": the one last filled on the site, listed first by the
 * background. Only among two or more: with one there's nothing to pick from.
 */
export function lastUsedMark(shown: readonly { ref: string }[], lastUsed: string | undefined): string | undefined {
  return shown.length > 1 && shown.some(({ ref }) => ref === lastUsed) ? lastUsed : undefined;
}

/** The account each login is from, for its badge. */
export function sourceAccounts(logins: { account: string }[], accounts: AccountView[]): Map<string, AccountView> {
  const ids = new Set(logins.map((l) => l.account));
  return new Map(accounts.filter((a) => ids.has(a.id)).map((a) => [a.id, a]));
}

/** Hide My Email once it's turned on: the site's addresses, and one way to make a new one. */
export interface HideMyEmailOffer {
  /** Those made for this site, besides ones listed as a saved login: there may be none left. */
  addresses: string[];
  /**
   * How a new one is made: in the menu, with the icloud.com sign-in, or in Apple's own sheet. The
   * row looks the same either way. Undefined: not without signing in.
   */
  create?: "menu" | "sheet";
  /** The site has one already, so a new one is the second choice. */
  another?: true;
  /**
   * Signing in to icloud.com: "needed", there's no other way ("needed-lasting": suggesting the kind
   * that lasts); "instead", Apple's sheet was closed without an address.
   */
  signIn?: "needed" | "needed-lasting" | "instead";
  /** The companion app would spare them the sign-in: suggested in place of its other suggestion. */
  suggestApp?: true;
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
  hideMyEmail?: HideMyEmailOffer | "hint" | "needs-icloud-plus";
}

/**
 * What an email field offers for `query`: first, like Safari, the logins saved for the site (it
 * may well be a sign-in); Hide My Email; and the user's own addresses (not again if saved). Typing
 * an address of one's own leaves only those it starts and doesn't already complete, with Hide My
 * Email after them for a change of mind (never on its own: that would keep a menu open with nothing
 * that matches). `sheetClosed`: Apple's sheet was closed without giving an address. Whatever the
 * reason (an alert in it, about iCloud+ say, looks the same as Cancel), signing in is offered too.
 */
export function emailOffer(suggestions: EmailSuggestions, query: string, sheetClosed = false): EmailOffer {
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

  /** Those not listed above already, as a saved login's username. */
  const notSaved = (addresses: string[]) => addresses.filter((address) => !usernames.has(address.toLowerCase()));

  let ownEmails: string[] = [];
  if (contacts.state === "ready") {
    ownEmails = notSaved(contacts.emails.filter(completes));
    offer.contacts = { emails: ownEmails };
  } else if (!typing && contacts.state === "hint") {
    offer.contacts = "hint";
  } else if (!typing && contacts.state === "needs-contacts") {
    offer.contacts = "needs-contacts";
  }

  if (hme.state === "hint" || hme.state === "needs-icloud-plus") {
    if (!typing) offer.hideMyEmail = hme.state;
  } else if (hme.state !== "off") {
    const { addresses = [] } = hme;
    const create = createWith(hme);
    if (typing) {
      const completing = addresses.filter(completes);
      if (completing.length > 0) offer.hideMyEmail = { addresses: notSaved(completing) };
      // for a change of mind: the latest, or a new one
      else if (ownEmails.length > 0 && addresses.length > 0) {
        offer.hideMyEmail = { addresses: notSaved(addresses).slice(0, 1) };
      } else if (ownEmails.length > 0 && create) offer.hideMyEmail = { addresses: [], create };
      return offer;
    }
    offer.hideMyEmail = { addresses: notSaved(addresses) };
    if (create) offer.hideMyEmail.create = create;
    if (addresses.length > 0) offer.hideMyEmail.another = true;
    if (hme.state === "signed-out") {
      if (!create) offer.hideMyEmail.signIn = hme.keepTip ? "needed-lasting" : "needed";
      else if (sheetClosed) offer.hideMyEmail.signIn = "instead";
      if (!create && offer.contacts === "hint") {
        offer.hideMyEmail.suggestApp = true;
        delete offer.contacts;
      }
    }
  }
  return offer;
}

/** How a new address can be made. With iCloud down, the menu tries it again when asked to. */
function createWith(hme: Extract<HideMyEmailState, { state: "ready" | "signed-out" | "error" }>) {
  if (hme.state === "ready") return "menu";
  if (hme.sheet) return "sheet";
  return hme.state === "error" ? "menu" : undefined;
}
