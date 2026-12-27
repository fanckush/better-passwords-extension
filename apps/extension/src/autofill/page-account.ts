// Which account a page's password field is for, as the page itself says: the username next to it,
// one kept from the sign-in's previous step, or the address shown above it ("Welcome, me@…", on
// Google's password step). The background lists that account's login first (see MenuOffers).

import { usernameNear } from "../fill.ts";
import { pageAutocomplete } from "./browser-lists.ts";
import { composedParent, deepQueryAll, formOf, namesOf } from "./shadow.ts";

/** Text longer than this around the field is the page's, not the sign-in's. */
const NEARBY_TEXT = 2000;
/** The longest an email address can be, and more than any username. */
const LONGEST_USERNAME = 320;

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu;
/** What a sign-in calls the account in a field it hides or locks: the whole name or id only. */
const ACCOUNT_NAME = /^(identifier|user(name|id|_?login)?|e-?mail|login(fmt)?)$/i;

/**
 * The accounts the page may mean for the password field `field`, the likeliest first. Guesses: only
 * one that's saved for the site counts. `typedBefore`: the username typed on an earlier step.
 */
export function pageAccounts(field: HTMLInputElement, typedBefore = ""): string[] {
  const accounts = [usernameNear(field), ...keptUsernames(field), shownEmail(field), typedBefore];
  return [...new Set(accounts.map((account) => account.trim()))].filter(
    (account) => account !== "" && account.length <= LONGEST_USERNAME,
  );
}

/** Usernames in fields the page hides or locks: the account from the step before, for password managers. */
function keptUsernames(field: HTMLInputElement): string[] {
  return deepQueryAll<HTMLInputElement>(formOf(field) ?? field.ownerDocument, "input")
    .filter(
      (el) =>
        ["text", "email", "tel", "hidden", ""].includes(el.type) &&
        (/\busername\b/i.test(pageAutocomplete(el)) ||
          namesOf(el)
            .split(" ")
            .some((name) => ACCOUNT_NAME.test(name))),
    )
    .map((el) => el.value);
}

/** The email address shown nearest the field. Several there (a list of accounts to pick from) say nothing. */
function shownEmail(field: HTMLInputElement): string {
  for (let around = composedParent(field); around; around = composedParent(around)) {
    // biome-ignore lint/performance/useDomNodeTextContent: only what the user can see, not scripts or hidden steps
    const text = (around as HTMLElement).innerText ?? "";
    if (text.length > NEARBY_TEXT) return "";
    const emails = new Set((text.match(EMAIL) ?? []).map((email) => email.toLowerCase()));
    if (emails.size > 0) return emails.size === 1 ? ([...emails][0] ?? "") : "";
  }
  return "";
}
