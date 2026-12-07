// What the popup's search (entrypoints/popup/main.ts) lists for what's typed, decided apart from
// drawing it: the logins of this site, then of other sites, and when to offer an app's own search.

import type { FoundLogin, LoginRef } from "../accounts/registry.ts";
import { siteQuery } from "../accounts/search.ts";
import type { AccountView } from "../accounts/types.ts";

/**
 * The page's own logins (`pageLogins`, matched by username: some accounts, Apple's, find only
 * sites typed in full) with what the search found: this site's first, then other sites'. A login
 * linked to the tab is offered here already, so it fills without asking again (`thisSite`).
 */
export function searchResults(
  query: string,
  pageLogins: LoginRef[],
  found: FoundLogin[],
): { here: FoundLogin[]; elsewhere: FoundLogin[] } {
  const lower = query.trim().toLowerCase();
  const own: FoundLogin[] = pageLogins
    .filter((login) => login.username.toLowerCase().includes(lower))
    .map((login) => ({ ...login, thisSite: true }));
  const isOwn = (login: FoundLogin) => own.some((o) => o.ref === login.ref);
  return {
    here: [...own, ...found.filter((l) => l.thisSite && !isOwn(l))],
    elsewhere: found.filter((l) => !l.thisSite && !isOwn(l)),
  };
}

/** The unlocked accounts that find only sites typed in full (Apple): their own app's search finds anything. */
export const appOnlySearch = (unlocked: AccountView[]) =>
  unlocked.filter((a) => a.capabilities.searchLogins === "site" && a.capabilities.openApp);

/**
 * Whether to offer such an app's own search below the results: for what isn't a site typed in full
 * (part of a name, a username), or when nothing was found.
 */
export const offersAppSearch = (appOnly: AccountView[], query: string, results: number) =>
  appOnly.length > 0 && (siteQuery(query.trim()) === undefined || results === 0);
