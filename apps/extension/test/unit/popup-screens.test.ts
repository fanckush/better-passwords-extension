import { describe, expect, it } from "vitest";
import type { AccountView } from "../../src/accounts/types.ts";
import type { Status } from "../../src/messages.ts";
import {
  accountAction,
  accountState,
  appleSetupUnderWay,
  homeUnlocks,
  listedAccounts,
  screenFor,
  unlockStep,
} from "../../src/popup/screens.ts";
import { appleView, bitwardenView, strongboxView } from "../support/views.ts";

const status = (...accounts: AccountView[]): Status => ({ accounts });
const opened = { unlockOnly: false };

describe("the popup's screen", () => {
  it("is the setup before anything is set up, and once right after it's done, to say it worked", () => {
    expect(screenFor(status(appleView("needs-setup")), opened)).toEqual({ screen: "setup" });
    expect(screenFor(status(appleView("unavailable")), opened)).toEqual({ screen: "setup" });
    expect(screenFor({ ...status(appleView("locked")), justConnected: true }, opened)).toEqual({ screen: "setup" });
    expect(screenFor(status(appleView("locked")), opened)).toEqual({ screen: "home" });
  });

  it("is home for a signed-out Bitwarden account, to sign in again from there", () => {
    expect(screenFor(status(appleView("needs-setup"), bitwardenView("needs-setup")), opened)).toEqual({
      screen: "home",
    });
  });

  it("opened by the inline menu for an account: its unlock, open, or that alone when asked so", () => {
    const accounts = status(appleView("locked"), bitwardenView("locked"));
    expect(screenFor(accounts, { unlockTarget: "bitwarden-1", unlockOnly: false })).toEqual({
      screen: "home",
      expand: "bitwarden-1",
    });
    expect(screenFor(accounts, { unlockTarget: "bitwarden-1", unlockOnly: true })).toMatchObject({
      screen: "unlock-only",
      account: { id: "bitwarden-1" },
    });
  });

  it("opened just to unlock an account that's unlocked by now, or can't be: out of the way", () => {
    expect(screenFor(status(appleView("unlocked")), { unlockTarget: "apple", unlockOnly: true })).toEqual({
      screen: "close",
    });
    expect(screenFor(status(appleView("unavailable")), { unlockTarget: "apple", unlockOnly: true })).toEqual({
      screen: "close",
    });
    expect(screenFor(status(appleView("unlocked")), { unlockTarget: "apple", unlockOnly: false })).toEqual({
      screen: "home",
    });
  });
});

describe("the home screen's unlocks", () => {
  it("open the only account to unlock by itself, saving a click", () => {
    expect(homeUnlocks(status(appleView("locked")), undefined).expanded).toBe("apple");
  });

  it("keep several locked accounts in one card, with none open until one is picked", () => {
    const both = status(appleView("locked"), bitwardenView("locked"));
    expect(homeUnlocks(both, undefined)).toMatchObject({ expanded: undefined, anyUnlocked: false });
    expect(homeUnlocks(both, undefined).locked.map((a) => a.id)).toEqual(["apple", "bitwarden-1"]);
    // the one being unlocked stays open, as the popup reopens
    expect(homeUnlocks(both, "bitwarden-1").expanded).toBe("bitwarden-1");
  });

  it("forget an open unlock whose account isn't locked anymore", () => {
    expect(homeUnlocks(status(appleView("locked"), bitwardenView("unlocked")), "bitwarden-1").expanded).toBeUndefined();
  });

  it("open nothing by themselves next to an unlocked account, or for a signed-out one, listed last", () => {
    expect(homeUnlocks(status(appleView("locked"), bitwardenView("unlocked")), undefined).expanded).toBeUndefined();
    const signedOut = homeUnlocks(status(bitwardenView("needs-setup"), appleView("unavailable")), undefined);
    expect(signedOut).toMatchObject({ expanded: undefined, locked: [{ id: "bitwarden-1" }] });
    const order = homeUnlocks(status(bitwardenView("needs-setup"), appleView("locked")), undefined);
    expect(order.locked.map((a) => a.id)).toEqual(["apple", "bitwarden-1"]);
  });
});

describe("an open unlock", () => {
  const apple = (state: AccountView["state"], touchId: boolean) =>
    appleView(state, { unlock: { kind: "pairing-code", digits: 6, ...(touchId ? { touchId } : {}) } });
  const bitwarden = (touchId: boolean) => bitwardenView("locked", { unlock: { kind: "password", touchId } });

  it("tries Touch ID first, once, where the companion app can do it", () => {
    expect(unlockStep(status(apple("locked", true)), apple("locked", true), false)).toBe("touch-id");
    expect(unlockStep(status(bitwarden(true)), bitwarden(true), false)).toBe("touch-id");
    expect(unlockStep(status(apple("locked", false)), apple("locked", false), false)).toBe("type");
    expect(unlockStep(status(bitwarden(false)), bitwarden(false), false)).toBe("type");
  });

  it("goes to typing once Touch ID was tried (cancelled, or locked meanwhile on purpose)", () => {
    expect(unlockStep(status(apple("locked", true)), apple("locked", true), true)).toBe("type");
    expect(unlockStep(status(bitwarden(true)), bitwarden(true), true)).toBe("type");
  });

  it("goes to the code box when a code is on screen already", () => {
    expect(unlockStep(status(apple("unlocking", true)), apple("unlocking", true), false)).toBe("type");
  });
});

describe("Apple's setup under way", () => {
  it("is so once started here, just connected, or connected at all (blocked, say)", () => {
    expect(appleSetupUnderWay(status(appleView("needs-setup")), false)).toBe(false);
    expect(appleSetupUnderWay(status(appleView("needs-setup")), true)).toBe(true);
    expect(appleSetupUnderWay(status(appleView("unavailable")), false)).toBe(true);
    expect(appleSetupUnderWay({ ...status(appleView("needs-setup")), justConnected: true }, false)).toBe(true);
    expect(appleSetupUnderWay(status(bitwardenView("locked")), false)).toBe(false);
  });
});

describe("the listed accounts", () => {
  it("leave out an Apple Passwords never set up next to others, but list it alone", () => {
    expect(listedAccounts(status(appleView("needs-setup"), bitwardenView("locked"))).map((a) => a.id)).toEqual([
      "bitwarden-1",
    ]);
    expect(listedAccounts(status(appleView("needs-setup"))).map((a) => a.id)).toEqual(["apple"]);
  });

  it("show a Strongbox that needs setting up again, and never take it for Apple's setup", () => {
    const sb = strongboxView("needs-setup");
    expect(listedAccounts(status(appleView("needs-setup"), sb)).map((a) => a.id)).toEqual(["strongbox-DB1"]);
    expect(accountAction(sb, false)).toEqual({ action: "set-up", route: "strongbox" });
    expect(screenFor(status(appleView("needs-setup"), strongboxView("locked")), opened)).toEqual({
      screen: "home",
      expand: undefined,
    });
  });

  it("say what stands between each and filling from it", () => {
    expect(accountState(appleView("unlocked"))).toBeUndefined();
    expect(accountState(appleView("locked"))).toBe("locked");
    expect(accountState(appleView("offline"))).toBe("locked");
    expect(accountState(appleView("needs-setup"))).toBe("not-set-up");
    expect(accountState(bitwardenView("needs-setup"))).toBe("signed-out");
    expect(accountState(appleView("unavailable"))).toBe("unavailable");
  });

  it("offer Lock only next to others, and setting up or signing in again on the setup page", () => {
    expect(accountAction(appleView("unlocked"), true)).toEqual({ action: "lock" });
    expect(accountAction(appleView("unlocked"), false)).toBeUndefined();
    expect(accountAction(appleView("locked"), true)).toBeUndefined();
    expect(accountAction(appleView("needs-setup"), true)).toEqual({ action: "set-up", route: "apple" });
    expect(accountAction(appleView("unavailable"), false)).toEqual({ action: "set-up", route: "apple" });
    expect(accountAction(bitwardenView("needs-setup"), true)).toEqual({
      action: "sign-in",
      route: "bitwarden=bitwarden-1",
    });
  });
});
