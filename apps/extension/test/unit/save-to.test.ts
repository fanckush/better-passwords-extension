import { describe, expect, it } from "vitest";
import { defaultAccount, SAVE_TO_ALL, savesHere, saveToChoices } from "../../src/accounts/save-to.ts";
import type { AccountState, AccountView } from "../../src/accounts/types.ts";

function view(id: string, state: AccountState = "unlocked", savePasswords = true, saveCards = false): AccountView {
  return {
    id,
    provider: "memory",
    label: id,
    state,
    unlock: { kind: "password" },
    capabilities: {
      oneTimeCodes: false,
      cards: saveCards,
      savePasswords,
      saveCards,
      passkeys: false,
      savePasskeys: false,
      openApp: false,
      asksBeforeSaving: false,
      lockOptions: true,
      lockAfterIdle: true,
    },
    settings: { lockOnScreenLock: false, touchId: false, lockAfterMinutes: 0, passkeys: true },
  };
}

describe("the account new items go to", () => {
  it("is the one the user picked", () => {
    expect(defaultAccount([view("a"), view("b")], "login", "b")?.id).toBe("b");
  });

  it("is the first in order that saves that kind here, when none is picked", () => {
    const accounts = [view("a", "needs-setup"), view("b", "locked", false), view("c", "locked")];
    expect(defaultAccount(accounts, "login", "")?.id).toBe("c");
  });

  it("is picked for each kind apart: an account without cards never takes them", () => {
    const accounts = [view("apple"), view("bw", "unlocked", true, true)];
    expect(defaultAccount(accounts, "login", "")?.id).toBe("apple");
    expect(defaultAccount(accounts, "card", "")?.id).toBe("bw");
    expect(defaultAccount(accounts, "card", "apple")?.id).toBe("bw");
    expect(savesHere(accounts[0] as AccountView, "card")).toBe(false);
  });

  it("stays the one picked when it can't be used here (saving says so), and is the first when it's gone", () => {
    expect(defaultAccount([view("a"), view("b", "unavailable")], "login", "b")?.id).toBe("b");
    expect(defaultAccount([view("a"), view("b")], "login", "removed")?.id).toBe("a");
  });

  it("is none when no account saves that kind here", () => {
    expect(defaultAccount([view("a", "needs-setup")], "login", "")).toBeUndefined();
    expect(defaultAccount([view("a")], "card", "")).toBeUndefined();
  });
});

describe("a Save new … to list", () => {
  const ids = (choices: ReturnType<typeof saveToChoices>) => choices?.shown.map((a) => a.id);

  it("isn't there with one account to save to, or none", () => {
    expect(saveToChoices([view("a"), view("b", "unlocked", false)], "login", "")).toBeUndefined();
    expect(saveToChoices([], "login", "")).toBeUndefined();
  });

  it("offers the accounts that save that kind here, the picked one chosen", () => {
    const choices = saveToChoices([view("a"), view("b", "needs-setup"), view("c")], "login", "c");
    expect(ids(choices)).toEqual(["a", "c"]);
    expect(choices?.chosen?.id).toBe("c");
  });

  it("keeps the picked one listed, first, when it can't be used here, so it can be changed from", () => {
    const choices = saveToChoices([view("a"), view("b", "unavailable"), view("c")], "login", "b");
    expect(ids(choices)).toEqual(["b", "a", "c"]);
    expect(choices?.chosen?.id).toBe("b");
  });

  it("offers all accounts for logins only, and keeps it picked while two keep them", () => {
    const two = [view("a", "unlocked", true, true), view("b", "locked", true, true)];
    expect(saveToChoices(two, "login", "")).toMatchObject({ all: true, value: "a" });
    expect(saveToChoices(two, "login", SAVE_TO_ALL)).toMatchObject({ all: true, value: SAVE_TO_ALL });
    expect(saveToChoices(two, "card", "")).toMatchObject({ all: false, value: "a" });
    // one can't be used here: still there to change from
    const one = saveToChoices([view("a"), view("b", "unavailable")], "login", SAVE_TO_ALL);
    expect(one).toMatchObject({ value: SAVE_TO_ALL });
    expect(ids(one)).toEqual(["a"]);
    // one left: nothing to choose
    expect(saveToChoices([view("a")], "login", SAVE_TO_ALL)).toBeUndefined();
  });
});
