// What the toolbar popup shows for what the background says (Status), decided apart from drawing
// it (entrypoints/popup/main.ts): which screen, which account's unlock is open and how it unlocks,
// what each account offers.

import type { AccountView } from "../accounts/types.ts";
import type { Status } from "../messages.ts";

/** Accounts that can be used here: set up (or signed in), and not refused by the system. */
export function usable(account: AccountView): boolean {
  return account.state !== "needs-setup" && account.state !== "unavailable";
}

/** Signed out by Bitwarden (its password changed, say): signing in again, on the setup page. */
export function signedOut(account: AccountView): boolean {
  return account.unlock.kind === "password" && account.state === "needs-setup";
}

/** The account that unlocks with a code shown on the computer (Apple Passwords), if any. */
export function codeAccount(status: Status): AccountView | undefined {
  return status.accounts.find((a) => a.unlock.kind === "pairing-code");
}

/** Whether the companion app can enter the code-unlocked account's code after Touch ID. */
export function touchIdFor(status: Status): boolean {
  const account = codeAccount(status);
  return account?.unlock.kind === "pairing-code" && account.unlock.touchId === true;
}

/** How the popup was opened: by the inline menu (or a window) for one account, and whether for that alone. */
export interface Opened {
  unlockTarget?: string | undefined;
  /** Just the unlock, closing once unlocked. */
  unlockOnly: boolean;
}

export type Screen =
  /** Just the account's unlock (a small window, or for the setup page). */
  | { screen: "unlock-only"; account: AccountView }
  /** Opened just to unlock an account that needs nothing now: out of the way. */
  | { screen: "close" }
  /** Nothing set up yet, set up moments ago, or set up where macOS refuses Apple's helper. */
  | { screen: "setup" }
  /** The site's logins, what's locked, settings. `expand`: the unlock to open. */
  | { screen: "home"; expand?: string };

/** The screen for `status`. */
export function screenFor(status: Status, { unlockTarget, unlockOnly }: Opened): Screen {
  const { accounts } = status;
  const target = accounts.find((a) => a.id === unlockTarget);
  let expand: string | undefined;
  if (target && target.state !== "unlocked" && usable(target)) {
    if (unlockOnly) return { screen: "unlock-only", account: target };
    expand = target.id;
  } else if (unlockOnly) {
    return { screen: "close" };
  }
  const ready = accounts.filter(usable);
  if (status.justConnected || (ready.length === 0 && !accounts.some(signedOut))) return { screen: "setup" };
  return { screen: "home", ...(expand ? { expand } : {}) };
}

/** What the home screen holds: the accounts to unlock (signed-out ones last), and the open one. */
export function homeUnlocks(
  status: Status,
  expanded: string | undefined,
): { locked: AccountView[]; anyUnlocked: boolean; expanded: string | undefined } {
  const ready = status.accounts.filter(usable);
  const locked = [...ready.filter((a) => a.state !== "unlocked"), ...status.accounts.filter(signedOut)];
  const anyUnlocked = ready.some((a) => a.state === "unlocked");
  // one remembered that's no longer locked: nothing to open
  let open = expanded !== undefined && locked.some((a) => a.id === expanded) ? expanded : undefined;
  // one account to unlock and nothing else (Apple Passwords, for most): open already, saving a click
  const [only] = locked;
  if (open === undefined && !anyUnlocked && locked.length === 1 && only && !signedOut(only)) open = only.id;
  return { locked, anyUnlocked, expanded: open };
}

/**
 * How an open unlock starts: Touch ID first, once per popup (`touchIdTried`), when the companion
 * app can do it; else the code box (Apple) or the master password (Bitwarden). An account showing
 * a code already goes to the box: the code is on screen.
 */
export function unlockStep(status: Status, account: AccountView, touchIdTried: boolean): "touch-id" | "type" {
  if (touchIdTried) return "type";
  if (account.unlock.kind === "password") return account.unlock.touchId === true ? "touch-id" : "type";
  return touchIdFor(status) && account.state !== "unlocking" ? "touch-id" : "type";
}

/** Whether Apple's setup is under way (or done moments ago, or blocked here): its flow says where it's at. */
export function appleSetupUnderWay(status: Status, started: boolean): boolean {
  const apple = status.accounts.find((a) => a.provider === "apple");
  return Boolean(status.justConnected) || started || (apple !== undefined && apple.state !== "needs-setup");
}

/**
 * The accounts the popup lists: all but an Apple Passwords never set up next to others (added for
 * every install, it's only there to be set up; "Add Account…" offers it).
 */
export function listedAccounts(status: Status): AccountView[] {
  const notSetUp = (a: AccountView) => a.unlock.kind === "pairing-code" && a.state === "needs-setup";
  const others = status.accounts.filter((a) => !notSetUp(a));
  return others.length > 0 ? others : status.accounts;
}

/** What stands between an account and filling from it; unlocked needs nothing. */
export function accountState(account: AccountView): "unavailable" | "signed-out" | "not-set-up" | "locked" | undefined {
  if (account.state === "unlocked") return undefined;
  if (account.state === "unavailable") return "unavailable";
  if (account.state === "needs-setup") return account.unlock.kind === "password" ? "signed-out" : "not-set-up";
  return "locked";
}

/**
 * What an account's row in Accounts offers: Lock (only next to others: the popup's Lock does it
 * otherwise), or setting it up (Apple) or signing in again (Bitwarden), on the setup page at `route`.
 */
export function accountAction(
  account: AccountView,
  several: boolean,
): { action: "lock" } | { action: "set-up" | "sign-in"; route: string } | undefined {
  if (several && account.state === "unlocked") return { action: "lock" };
  if (account.state === "needs-setup" || account.state === "unavailable") {
    if (account.unlock.kind === "password") return { action: "sign-in", route: `bitwarden=${account.id}` };
    return { action: "set-up", route: account.unlock.kind === "in-app" ? "strongbox" : "apple" };
  }
  return undefined;
}
