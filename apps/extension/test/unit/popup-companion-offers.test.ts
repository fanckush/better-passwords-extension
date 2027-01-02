import { describe, expect, it } from "vitest";
import type { AccountView } from "../../src/accounts/types.ts";
import type { Status } from "../../src/messages.ts";
import {
  appUpdate,
  companionAction,
  quickUnlockOffer,
  quickUnlockSwitches,
  showsCompanion,
} from "../../src/popup/companion-offers.ts";
import { appleView, bitwardenView } from "../support/views.ts";

const status = (accounts: AccountView[], more: Partial<Status> = {}): Status => ({ accounts, ...more });

describe("the companion app's section", () => {
  it("shows on a Mac with an account the app helps, never elsewhere", () => {
    expect(showsCompanion(status([appleView("locked")], { companion: "not-installed" }))).toBe(true);
    expect(showsCompanion(status([bitwardenView("locked")], { companion: "not-installed" }))).toBe(true);
    expect(showsCompanion(status([appleView("locked")], { companion: "unavailable" }))).toBe(false);
    expect(showsCompanion(status([appleView("needs-setup")], { companion: "ready" }))).toBe(false);
  });

  it("offers the app's update on home, where the app helps", () => {
    const apple = [appleView("locked")];
    const ready = { companion: "ready" } as const;
    expect(appUpdate(status(apple, ready))).toBeUndefined();
    expect(appUpdate(status(apple, { ...ready, companionUpdate: { how: "app", version: "2.9.0" } }))).toEqual({
      version: "2.9.0",
      link: "open-companion-app",
    });
    expect(appUpdate(status(apple, { ...ready, companionUpdate: { how: "download" } }))).toEqual({
      link: "open-companion-page",
    });
    const unused = status([appleView("needs-setup")], { ...ready, companionUpdate: { how: "app", version: "2.9.0" } });
    expect(appUpdate(unused)).toBeUndefined();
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

describe("a Bitwarden account's switches for unlocking without the master password", () => {
  const view = (state: AccountView["state"], on: { touchId?: boolean; macPassword?: boolean } = {}) =>
    bitwardenView(state, {
      settings: { lockOnScreenLock: true, touchId: false, lockAfterMinutes: 0, passkeys: true, ...on },
    });
  const either = { touchId: true, macPassword: true };

  it("on a Mac without Touch ID, are one: the Mac's password", () => {
    expect(quickUnlockSwitches(view("unlocked"), "ready", "password")).toEqual([
      { control: "macPassword", label: "mac-password", detail: "anyone", checked: false, disabled: false },
    ]);
    expect(quickUnlockSwitches(view("locked", either), "ready", "password")).toMatchObject([
      { label: "mac-password", checked: true, disabled: false },
    ]);
    // a key kept for Touch ID alone, before its keyboard went: the password was never allowed
    expect(quickUnlockSwitches(view("unlocked", { touchId: true }), "ready", "password")).toMatchObject([
      { label: "mac-password", checked: false },
    ]);
  });

  it("with Touch ID, are that, then whether the Mac's password will do too", () => {
    expect(quickUnlockSwitches(view("unlocked"), "ready", "touch-id")).toEqual([
      { control: "touchId", label: "touch-id", detail: "works", checked: false, disabled: false },
    ]);
    expect(quickUnlockSwitches(view("unlocked", { touchId: true }), "ready", "touch-id")).toMatchObject([
      { label: "touch-id", checked: true },
      { label: "also", detail: "anyone", checked: false, disabled: false },
    ]);
    // changing what the key takes needs the open vault
    expect(quickUnlockSwitches(view("locked", either), "ready", "touch-id")).toHaveLength(1);
  });

  it("with the lid closed, say Touch ID isn't there now, and offer the Mac's password", () => {
    expect(quickUnlockSwitches(view("unlocked"), "ready", "touch-id-away")).toMatchObject([
      { label: "touch-id", detail: "away", disabled: true },
      { label: "also", disabled: false },
    ]);
    // off any time all the same
    expect(quickUnlockSwitches(view("locked", { touchId: true }), "ready", "touch-id-away")).toMatchObject([
      { label: "touch-id", detail: "away", checked: true, disabled: false },
    ]);
  });

  it("turn on only while unlocked, with the app ready, and off any time, even without it", () => {
    expect(quickUnlockSwitches(view("locked"), "ready", "touch-id")).toMatchObject([
      { detail: "unlock-first", disabled: true },
    ]);
    // without the app, which of the two this Mac has isn't known
    expect(quickUnlockSwitches(view("unlocked"), "not-installed", undefined)).toMatchObject([
      { label: "either", disabled: true },
    ]);
    expect(quickUnlockSwitches(view("locked", { touchId: true }), "not-installed", undefined)).toMatchObject([
      { checked: true, disabled: false },
    ]);
  });

  it("say why they can't work: a Mac without a password, this browser, an old app", () => {
    const [none] = quickUnlockSwitches(view("unlocked"), "cant-check", "none");
    expect(none).toMatchObject({ detail: "cant-check", disabled: true });
    const [browser] = quickUnlockSwitches(view("unlocked"), "unsupported-browser", "password");
    expect(browser).toMatchObject({ detail: "browser", disabled: true });
    expect(quickUnlockSwitches(view("unlocked"), "outdated", undefined)[0]).toMatchObject({ detail: "outdated" });
  });
});

describe("the button next to the master password", () => {
  const opens = bitwardenView("locked", { unlock: { kind: "password", touchId: true, by: "mac-password" } });
  const without = bitwardenView("locked");

  it("unlocks once on, and turns on what this Mac has with this unlock when the app is ready", () => {
    expect(quickUnlockOffer(opens, "ready", "password", true)).toEqual({ kind: "unlock", by: "mac-password" });
    expect(quickUnlockOffer(without, "ready", "touch-id", true)).toEqual({ kind: "arm", by: "touch-id", away: false });
    expect(quickUnlockOffer(without, "ready", "password", true)).toMatchObject({ by: "mac-password", away: false });
    expect(quickUnlockOffer(without, "ready", "touch-id-away", true)).toMatchObject({ by: "mac-password", away: true });
    // the user said not to offer the app: it's ready, so that doesn't apply
    expect(quickUnlockOffer(without, "ready", "touch-id", false)).toMatchObject({ kind: "arm" });
  });

  it("says what it needs without the app, until told not to", () => {
    const offer = (keys: Status["companionUnlockKeys"], hintOn = true) =>
      quickUnlockOffer(without, keys, undefined, hintOn);
    expect(offer("not-installed")).toEqual({ kind: "app", needs: "app", link: "open-companion-page" });
    expect(offer("needs-setup")).toEqual({ kind: "app", needs: "finish-setup", link: "open-companion-app" });
    expect(offer("outdated")).toEqual({ kind: "app", needs: "update", link: "open-companion-page" });
    expect(offer("not-installed", false)).toBeUndefined();
  });

  it("isn't there where it can't work: a Mac without a password, this browser, not a Mac", () => {
    for (const keys of ["cant-check", "unsupported-browser", "unavailable", undefined] as const) {
      expect(quickUnlockOffer(opens, keys, undefined, true)).toBeUndefined();
    }
  });
});
