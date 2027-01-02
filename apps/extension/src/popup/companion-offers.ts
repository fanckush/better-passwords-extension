// What the popup says and offers about the companion app (Touch ID, email suggestions), decided
// from what the background says about it (Status: companion, companionUnlockKeys, companionUpdate).
// Apple Passwords' options need the app with Accessibility; Bitwarden's unlock needs only its agent.

import type { AccountView } from "../accounts/types.ts";
import type { Status } from "../messages.ts";
import { offersQuickUnlock, quickUnlockNeeds } from "../ui/bitwarden-unlock.ts";
import { asksFor, type UnlockBy, type UserCheck } from "../user-check.ts";
import { codeAccount, usable } from "./screens.ts";

type Keys = Status["companionUnlockKeys"];

/** Opening the app itself (set up, or to update itself), or the extension's page about it (to get it). */
export type CompanionLink = "open-companion-app" | "open-companion-page";

/** Whether Settings has the companion app's section: never off a Mac, nor without an account it helps. */
export function showsCompanion(status: Status): boolean {
  if (status.companion === "unavailable") return false;
  const apple = codeAccount(status);
  const bitwardens = status.accounts.filter((a) => a.unlock.kind === "password" && usable(a));
  return (apple !== undefined && usable(apple)) || bitwardens.length > 0;
}

/**
 * The section's call to action. While the app runs: open it, or update it (an app that updates
 * itself offers it once opened; an older one is downloaded again). Without it, or before its setup
 * is done: one button that gets it, or finishes the setup, next to its options greyed out.
 */
export function companionAction(
  status: Status,
):
  | { running: true; label: "open" | "update-in-app" | "update-download"; link: CompanionLink }
  | { running: false; label: "finish-setup" | "get"; link: CompanionLink } {
  const keys = status.companionUnlockKeys;
  const apple = codeAccount(status);
  const appleShown = apple !== undefined && usable(apple);
  const bitwardens = status.accounts.some((a) => a.unlock.kind === "password" && usable(a));
  const running =
    (appleShown && status.companion === "ready") ||
    (bitwardens && keys !== undefined && keys !== "needs-setup" && keys !== "not-installed");
  if (running) {
    const update = status.companionUpdate;
    if (update?.how === "download" || (keys === "outdated" && !update)) {
      return { running, label: "update-download", link: "open-companion-page" };
    }
    if (update?.how === "app") return { running, label: "update-in-app", link: "open-companion-app" };
    return { running, label: "open", link: "open-companion-app" };
  }
  const installed = status.companion === "needs-setup" || keys === "needs-setup";
  return installed
    ? { running: false, label: "finish-setup", link: "open-companion-app" }
    : { running: false, label: "get", link: "open-companion-page" };
}

/** The app's update, for home: it waits for the user, as the app couldn't (or may not) install it itself. */
export function appUpdate(status: Status): { version?: string; link: CompanionLink } | undefined {
  const update = status.companionUpdate;
  if (!update || !showsCompanion(status)) return undefined;
  return {
    ...(update.version ? { version: update.version } : {}),
    link: update.how === "app" ? "open-companion-app" : "open-companion-page",
  };
}

/** Apple Passwords' options (its unlock, email suggestions) can be switched only with the app ready. */
export const appleOptionsUsable = (status: Status) => status.companion === "ready";

/** A switch about unlocking a Bitwarden account without its master password. */
export interface QuickUnlockSwitch {
  control: "touchId" | "macPassword";
  /** "either": what this Mac has isn't known, without the app. "also": the Mac's password, next to Touch ID. */
  label: "touch-id" | "mac-password" | "either" | "also";
  detail: "works" | "anyone" | "away" | "cant-check" | "browser" | "outdated" | "unlock-first";
  checked: boolean;
  disabled: boolean;
}

/**
 * A Bitwarden account's switches, by how this Mac checks it's the user. With Touch ID: that, and
 * once it's on, whether the Mac's password will do too (for when the lid is closed). Without: the
 * Mac's password alone. Turned on while unlocked (the app keeps a copy of the account's key), and
 * off any time, even without the app: that only drops the copy.
 */
export function quickUnlockSwitches(
  account: AccountView,
  keys: Keys,
  check: UserCheck | undefined,
): QuickUnlockSwitch[] {
  const { touchId: on, macPassword = false } = account.settings;
  const cant = !(keys === "ready" && account.state === "unlocked");
  const blocked = ((): QuickUnlockSwitch["detail"] | undefined => {
    if (keys === "cant-check") return "cant-check";
    if (keys === "unsupported-browser") return "browser";
    if (keys === "outdated") return "outdated";
    return keys === "ready" && account.state !== "unlocked" ? "unlock-first" : undefined;
  })();
  const password = (label: "mac-password" | "also"): QuickUnlockSwitch => {
    const checked = on && macPassword;
    const disabled = cant && !checked;
    return {
      control: "macPassword",
      label,
      detail: disabled && blocked ? blocked : "anyone",
      checked,
      disabled,
    };
  };
  // a key kept for Touch ID alone doesn't open here: this Mac's password is another choice
  if (check === "password") return [password("mac-password")];
  const away = check === "touch-id-away";
  const main: QuickUnlockSwitch = {
    control: "touchId",
    label: check === undefined ? "either" : "touch-id",
    detail: !on && blocked ? blocked : away && !(on && macPassword) ? "away" : "works",
    checked: on,
    disabled: !on && (cant || away),
  };
  // changing what a key takes needs the open vault; while locked, the first switch turns it all off
  const also = check !== undefined && keys === "ready" && (account.state === "unlocked" ? on || away : away && !on);
  return also ? [main, password("also")] : [main];
}

/**
 * The button next to Bitwarden's master password, for unlocking without it. "unlock": it's on, a
 * click unlocks. "arm": the app is ready, so this unlock turns it on, for Touch ID or for the Mac's
 * password (`away`: there's Touch ID, but not now). "app": what the app needs first. None where the
 * Mac can't check the user, or they said not to offer the app.
 */
export type QuickUnlockOffer =
  | { kind: "unlock"; by: UnlockBy | undefined }
  | { kind: "arm"; by: UnlockBy; away: boolean }
  | { kind: "app"; needs: "finish-setup" | "update" | "app"; link: CompanionLink };

export function quickUnlockOffer(
  account: AccountView,
  keys: Keys,
  check: UserCheck | undefined,
  hintOn: boolean,
): QuickUnlockOffer | undefined {
  if (!offersQuickUnlock(keys)) return undefined;
  // the app isn't there (or not set up, or old), and the user said not to offer it
  if (keys !== "ready" && !hintOn) return undefined;
  if (account.unlock.kind === "password" && account.unlock.touchId === true) {
    return { kind: "unlock", by: account.unlock.by };
  }
  if (keys === "ready") return { kind: "arm", by: asksFor(check) ?? "touch-id", away: check === "touch-id-away" };
  const needs = quickUnlockNeeds(keys);
  return { kind: "app", needs, link: needs === "finish-setup" ? "open-companion-app" : "open-companion-page" };
}
