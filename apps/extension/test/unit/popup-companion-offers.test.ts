import { describe, expect, it } from "vitest";
import type { AccountView } from "../../src/accounts/types.ts";
import type { Status } from "../../src/messages.ts";
import { bitwardenTouchId, companionAction, fingerprint, showsCompanion } from "../../src/popup/companion-offers.ts";
import { appleView, bitwardenView } from "../support/views.ts";

const status = (accounts: AccountView[], more: Partial<Status> = {}): Status => ({ accounts, ...more });

describe("the companion app's section", () => {
  it("shows on a Mac with an account the app helps, never elsewhere", () => {
    expect(showsCompanion(status([appleView("locked")], { companion: "not-installed" }))).toBe(true);
    expect(showsCompanion(status([bitwardenView("locked")], { companion: "not-installed" }))).toBe(true);
    expect(showsCompanion(status([appleView("locked")], { companion: "unavailable" }))).toBe(false);
    expect(showsCompanion(status([appleView("needs-setup")], { companion: "ready" }))).toBe(false);
  });

  it("gets the app, or finishes its setup, while it isn't running", () => {
    expect(companionAction(status([appleView("locked")], { companion: "not-installed" }))).toEqual({
      running: false,
      label: "get",
      link: "open-companion-page",
    });
    expect(companionAction(status([appleView("locked")], { companion: "needs-setup" }))).toEqual({
      running: false,
      label: "finish-setup",
      link: "open-companion-app",
    });
    expect(
      companionAction(
        status([bitwardenView("locked")], { companion: "not-installed", companionUnlockKeys: "needs-setup" }),
      ),
    ).toMatchObject({ running: false, label: "finish-setup" });
  });

  it("opens the app while it runs, or updates it: in the app, or by downloading an older one again", () => {
    const running = status([appleView("locked")], { companion: "ready" });
    expect(companionAction(running)).toEqual({ running: true, label: "open", link: "open-companion-app" });
    expect(companionAction({ ...running, companionUpdate: { how: "app", version: "2.0" } })).toMatchObject({
      label: "update-in-app",
      link: "open-companion-app",
    });
    expect(companionAction({ ...running, companionUpdate: { how: "download", version: "2.0" } })).toMatchObject({
      label: "update-download",
      link: "open-companion-page",
    });
    // for Bitwarden, the app's agent is enough
    expect(
      companionAction(status([bitwardenView("locked")], { companion: "needs-setup", companionUnlockKeys: "outdated" })),
    ).toMatchObject({ running: true, label: "update-download" });
  });
});

describe("a Bitwarden account's Touch ID switch", () => {
  const off = (state: AccountView["state"]) => bitwardenView(state);
  const on = (state: AccountView["state"]) =>
    bitwardenView(state, { settings: { lockOnScreenLock: true, touchId: true, lockAfterMinutes: 0, passkeys: true } });

  it("turns on only while unlocked, with the app ready", () => {
    expect(bitwardenTouchId(off("unlocked"), "ready")).toEqual({ detail: "works", disabled: false });
    expect(bitwardenTouchId(off("locked"), "ready")).toEqual({ detail: "unlock-first", disabled: true });
    expect(bitwardenTouchId(off("unlocked"), "not-installed")).toMatchObject({ disabled: true });
  });

  it("turns off any time, even without the app", () => {
    expect(bitwardenTouchId(on("locked"), "not-installed")).toMatchObject({ disabled: false });
  });

  it("says why it can't work: no fingerprint, this browser, an old app", () => {
    expect(bitwardenTouchId(off("unlocked"), "no-touch-id").detail).toBe("no-touch-id");
    expect(bitwardenTouchId(off("unlocked"), "unsupported-browser").detail).toBe("browser");
    expect(bitwardenTouchId(off("unlocked"), "outdated").detail).toBe("outdated");
  });
});

describe("the fingerprint next to the master password", () => {
  const withTouchId = bitwardenView("locked", { unlock: { kind: "password", touchId: true } });
  const without = bitwardenView("locked");

  it("unlocks with Touch ID once on, and turns it on with this unlock when the app is ready", () => {
    expect(fingerprint(withTouchId, "ready", true)).toBe("unlock");
    expect(fingerprint(without, "ready", true)).toBe("arm");
    // the user said not to offer the app: it's ready, so that doesn't apply
    expect(fingerprint(without, "ready", false)).toBe("arm");
  });

  it("says what Touch ID needs without the app, until told not to", () => {
    expect(fingerprint(without, "not-installed", true)).toEqual({ needs: "app", link: "open-companion-page" });
    expect(fingerprint(without, "needs-setup", true)).toEqual({ needs: "finish-setup", link: "open-companion-app" });
    expect(fingerprint(without, "outdated", true)).toEqual({ needs: "update", link: "open-companion-page" });
    expect(fingerprint(without, "not-installed", false)).toBeUndefined();
  });

  it("isn't there where Touch ID can't work: no fingerprint, this browser, not a Mac", () => {
    for (const keys of ["no-touch-id", "unsupported-browser", "unavailable", undefined] as const) {
      expect(fingerprint(withTouchId, keys, true)).toBeUndefined();
    }
  });
});
