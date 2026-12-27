// How a Mac checks it's the user, as the companion app says (its UserCheck): with Touch ID, or with
// the Mac's login password where there's none. Both are fine: what the extension calls an unlock,
// and what it offers, follows from here. Undefined: not known (no app, or one from before it said),
// and then nothing promises either.

/**
 * "touch-id": usable now. "touch-id-away": this Mac has it, but not now (the lid is closed, its
 * keyboard is disconnected, too many tries). "password": no Touch ID, or no fingerprint set up.
 * "none": the user has no login password either, so macOS can't check anything.
 */
export type UserCheck = "touch-id" | "touch-id-away" | "password" | "none";

const USER_CHECKS: readonly unknown[] = ["touch-id", "touch-id-away", "password", "none"];

export const isUserCheck = (value: unknown): value is UserCheck => USER_CHECKS.includes(value);

/** What macOS will ask for. */
export type UnlockBy = "touch-id" | "mac-password";

/** What macOS asks for now, where either will do. */
export function asksFor(check: UserCheck | undefined): UnlockBy | undefined {
  if (check === "touch-id") return "touch-id";
  return check === "touch-id-away" || check === "password" ? "mac-password" : undefined;
}

/** Whether a key opens now: one kept for Touch ID alone needs the sensor. */
export function opensNow(check: UserCheck | undefined, macPassword: boolean): boolean {
  // (an app that doesn't say only calls itself ready with Touch ID)
  if (check === undefined || check === "touch-id") return true;
  return macPassword && check !== "none";
}
