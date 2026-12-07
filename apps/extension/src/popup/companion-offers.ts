// What the popup says and offers about the companion app (Touch ID, email suggestions), decided
// from what the background says about it (Status: companion, companionUnlockKeys, companionUpdate).
// Apple Passwords' options need the app with Accessibility; Bitwarden's Touch ID needs only its agent.

import type { AccountView } from "../accounts/types.ts";
import type { Status } from "../messages.ts";
import { offersTouchId, touchIdNeeds } from "../ui/bitwarden-unlock.ts";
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

/** Apple Passwords' options (Touch ID unlock, email suggestions) can be switched only with the app ready. */
export const appleOptionsUsable = (status: Status) => status.companion === "ready";

/**
 * A Bitwarden account's Touch ID switch: what its detail says, and whether it's greyed out. It's
 * turned on while unlocked (the app keeps a copy of the account's key), and off any time, even
 * without the app: that only drops the copy.
 */
export function bitwardenTouchId(
  account: AccountView,
  keys: Keys,
): { detail: "works" | "no-touch-id" | "browser" | "outdated" | "unlock-first"; disabled: boolean } {
  const on = account.settings.touchId;
  const keysReady = keys === "ready";
  let detail: ReturnType<typeof bitwardenTouchId>["detail"] = "works";
  if (keys === "no-touch-id") detail = "no-touch-id";
  else if (keys === "unsupported-browser") detail = "browser";
  else if (keys === "outdated") detail = "outdated";
  else if (keysReady && !on && account.state !== "unlocked") detail = "unlock-first";
  return { detail, disabled: !on && (!keysReady || account.state !== "unlocked") };
}

/**
 * The fingerprint next to Bitwarden's master password. "unlock": Touch ID is on, a click unlocks.
 * "arm": the app is ready, so this unlock with the password turns Touch ID on. "app": what the app
 * needs first. None where Touch ID can't work here, or the user said not to offer the app.
 */
export function fingerprint(
  account: AccountView,
  keys: Keys,
  hintOn: boolean,
): "unlock" | "arm" | { needs: "finish-setup" | "update" | "app"; link: CompanionLink } | undefined {
  if (!offersTouchId(keys)) return undefined;
  // the app isn't there (or not set up, or old), and the user said not to offer it
  if (keys !== "ready" && !hintOn) return undefined;
  if (account.unlock.kind === "password" && account.unlock.touchId === true) return "unlock";
  if (keys === "ready") return "arm";
  const needs = touchIdNeeds(keys);
  return { needs, link: needs === "finish-setup" ? "open-companion-app" : "open-companion-page" };
}
