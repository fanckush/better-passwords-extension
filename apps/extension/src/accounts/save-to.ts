// Where new logins are saved, as the extension's pages show it. The registry decides for real
// (Accounts.saveTarget); this is the same rule, worked out from what pages see.

import type { AccountView } from "./types.ts";

/** Whether new logins can be saved to `account` in this browser. */
export function savesHere(account: AccountView): boolean {
  return account.capabilities.savePasswords && account.state !== "needs-setup" && account.state !== "unavailable";
}

/**
 * The account new logins go to: the one the user picked (`saveTo`) while it can take them, else
 * the first in the user's order that can. (Saving also passes over a locked one the user didn't
 * pick, for the next one unlocked.)
 */
export function newLoginsAccount(accounts: readonly AccountView[], saveTo: string): AccountView | undefined {
  const savers = accounts.filter(savesHere);
  return savers.find((account) => account.id === saveTo) ?? savers[0];
}
