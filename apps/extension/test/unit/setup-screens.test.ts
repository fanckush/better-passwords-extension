import { describe, expect, it } from "vitest";
import type { AccountView } from "../../src/accounts/types.ts";
import type { Status } from "../../src/messages.ts";
import {
  appleIsFirst,
  asksHowToUnlock,
  listedAccounts,
  rowState,
  startScreen,
  watchesApple,
} from "../../src/setup/screens.ts";
import { quickUnlockNeeds } from "../../src/ui/bitwarden-unlock.ts";
import { appleView, bitwardenView } from "../support/views.ts";

const status = (accounts: AccountView[], more: Partial<Status> = {}): Status => ({ accounts, ...more });

describe("where the setup page opens", () => {
  it("is the setup its address names", () => {
    const both = status([appleView("locked"), bitwardenView("needs-setup")]);
    expect(startScreen(both, "#apple")).toEqual({ screen: "apple" });
    expect(startScreen(both, "#bitwarden=bitwarden-1")).toMatchObject({
      screen: "bitwarden",
      account: { id: "bitwarden-1" },
      first: false,
    });
    expect(startScreen(both, "#browser-passwords")).toEqual({ screen: "browser-passwords" });
  });

  it("signs in to a new Bitwarden account, the first password manager when none is set up", () => {
    expect(startScreen(status([appleView("needs-setup")]), "#bitwarden")).toEqual({ screen: "bitwarden", first: true });
    expect(startScreen(status([appleView("locked")]), "#bitwarden")).toEqual({ screen: "bitwarden", first: false });
    // an account that's gone: a new sign-in
    expect(startScreen(status([appleView("locked")]), "#bitwarden=gone")).toEqual({
      screen: "bitwarden",
      first: false,
    });
  });

  it("carries on with Apple's setup while it's under way, reopened, with nothing else set up", () => {
    expect(startScreen(status([appleView("locked")]), "")).toEqual({ screen: "apple" });
    expect(startScreen(status([appleView("unavailable")]), "")).toEqual({ screen: "accounts" });
    expect(startScreen(status([appleView("needs-setup")]), "")).toEqual({ screen: "accounts" });
    expect(startScreen(status([appleView("unlocked")]), "")).toEqual({ screen: "accounts" });
    expect(startScreen(status([appleView("locked"), bitwardenView("locked")]), "")).toEqual({ screen: "accounts" });
  });

  it("always lists from the popup's Manage…", () => {
    expect(startScreen(status([appleView("locked")]), "#accounts")).toEqual({ screen: "accounts" });
  });
});

describe("the setup page's list", () => {
  it("leaves out an Apple Passwords never set up: it's offered below", () => {
    expect(listedAccounts(status([appleView("needs-setup"), bitwardenView("locked")])).map((a) => a.id)).toEqual([
      "bitwarden-1",
    ]);
    expect(listedAccounts(undefined)).toEqual([]);
  });

  it("says when an account is signed out, or can't be used here", () => {
    expect(rowState(bitwardenView("needs-setup"))).toBe("signed-out");
    expect(rowState(appleView("unavailable"))).toBe("unavailable");
    expect(rowState(appleView("locked"))).toBeUndefined();
  });

  it("watches for Apple connecting meanwhile only while it isn't", () => {
    expect(watchesApple(status([appleView("needs-setup")]))).toBe(true);
    expect(watchesApple(status([appleView("unavailable")]))).toBe(true);
    expect(watchesApple(status([appleView("locked")]))).toBe(false);
    expect(watchesApple(status([bitwardenView("locked")]))).toBe(false);
  });

  it("counts Apple as the first password manager unless another is set up", () => {
    expect(appleIsFirst(status([appleView("needs-setup")]))).toBe(true);
    expect(appleIsFirst(status([appleView("needs-setup"), bitwardenView("locked")]))).toBe(false);
  });
});

describe("after signing in to Bitwarden", () => {
  const touchIdOn = bitwardenView("locked", {
    settings: { lockOnScreenLock: true, touchId: true, lockAfterMinutes: 0, passkeys: true },
  });

  it("asks how it should unlock on a Mac that can check it's the user, unless it's on already", () => {
    expect(
      asksHowToUnlock(status([bitwardenView("locked")], { companionUnlockKeys: "not-installed" }), "bitwarden-1"),
    ).toBe(true);
    expect(asksHowToUnlock(status([bitwardenView("locked")], { companionUnlockKeys: "ready" }), "bitwarden-1")).toBe(
      true,
    );
    expect(asksHowToUnlock(status([touchIdOn], { companionUnlockKeys: "ready" }), "bitwarden-1")).toBe(false);
    for (const keys of ["cant-check", "unsupported-browser", "unavailable", undefined] as const) {
      const more = keys ? { companionUnlockKeys: keys } : {};
      expect(asksHowToUnlock(status([bitwardenView("locked")], more), "bitwarden-1")).toBe(false);
    }
  });

  it("says what the companion app needs first: setup, an update, or the app", () => {
    expect(quickUnlockNeeds("needs-setup")).toBe("finish-setup");
    expect(quickUnlockNeeds("outdated")).toBe("update");
    expect(quickUnlockNeeds("not-installed")).toBe("app");
  });
});
