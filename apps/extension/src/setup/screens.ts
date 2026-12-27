// What the setup page (entrypoints/setup/main.ts) shows, decided apart from drawing it: where its
// address leads, which accounts it lists, and what follows signing in.

import type { AccountView } from "../accounts/types.ts";
import type { Status } from "../messages.ts";
import { offersQuickUnlock } from "../ui/bitwarden-unlock.ts";

export const appleOf = (status: Status | undefined) => status?.accounts.find((a) => a.provider === "apple");

/** Set up (or signed in), and not refused by the system. */
export const usable = (account: AccountView | undefined) =>
  account !== undefined && account.state !== "needs-setup" && account.state !== "unavailable";

/** The accounts worth listing: all but an Apple Passwords never set up (it's offered below them). */
export const listedAccounts = (status: Status | undefined) =>
  (status?.accounts ?? []).filter((a) => !(a.provider === "apple" && a.state === "needs-setup"));

export type SetupScreen =
  | { screen: "apple" }
  /** Signing in to Bitwarden: again to `account`, or a new one; `first` when none is set up yet. */
  | { screen: "bitwarden"; account?: AccountView; first: boolean }
  | { screen: "strongbox" }
  /** Turning the browser's own password manager off, opened from the inline menu. */
  | { screen: "browser-passwords" }
  | { screen: "accounts" };

/**
 * Where the page opens: the setup its address names (#apple, #bitwarden, #bitwarden=<account> to
 * sign in again, #strongbox, #browser-passwords), Apple's setup while it's under way with nothing else set up (a reopened tab: its
 * flow says where it's at), else the list. "#accounts" (the popup's Manage…) always lists.
 */
export function startScreen(status: Status | undefined, hash: string): SetupScreen {
  const [route, id] = hash.replace(/^#/, "").split("=");
  if (route === "apple") return { screen: "apple" };
  if (route === "strongbox") return { screen: "strongbox" };
  if (route === "browser-passwords") return { screen: "browser-passwords" };
  if (route === "bitwarden") {
    const account = status?.accounts.find((a) => a.id === id);
    return account
      ? { screen: "bitwarden", account, first: false }
      : { screen: "bitwarden", first: listedAccounts(status).length === 0 };
  }
  const onlyApple = !status?.accounts.some((a) => a.provider !== "apple");
  const apple = appleOf(status);
  if (route !== "accounts" && onlyApple && usable(apple) && apple?.state !== "unlocked") return { screen: "apple" };
  return { screen: "accounts" };
}

/** Apple's setup is the first password manager set up, unless another is set up already. */
export const appleIsFirst = (status: Status | undefined) => !listedAccounts(status).some((a) => a.provider !== "apple");

/**
 * Signed in to Bitwarden: how it should unlock from now on is asked on a Mac that can check
 * it's the user, unless that's on already (signed in again).
 */
export function asksHowToUnlock(status: Status | undefined, account: string): boolean {
  const view = status?.accounts.find((a) => a.id === account);
  return offersQuickUnlock(status?.companionUnlockKeys) && !view?.settings.touchId;
}

/** What an account's row says before its email: signed out (to sign in again), or refused here. */
export function rowState(account: AccountView): "signed-out" | "unavailable" | undefined {
  if (account.unlock.kind === "password" && account.state === "needs-setup") return "signed-out";
  return account.state === "unavailable" ? "unavailable" : undefined;
}

/** Whether the list watches for Apple connecting meanwhile (the README's command), to carry on with its flow. */
export const watchesApple = (status: Status | undefined) => {
  const apple = appleOf(status);
  return apple !== undefined && !usable(apple);
};
