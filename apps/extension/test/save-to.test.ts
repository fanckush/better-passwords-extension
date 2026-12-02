import { describe, expect, it } from "vitest";
import { newLoginsAccount } from "../src/accounts/save-to.ts";
import type { AccountState, AccountView } from "../src/accounts/types.ts";

function view(id: string, state: AccountState = "unlocked", savePasswords = true): AccountView {
  return {
    id,
    provider: "memory",
    label: id,
    state,
    unlock: { kind: "password" },
    capabilities: { oneTimeCodes: false, savePasswords, openApp: false, asksBeforeSaving: false },
    settings: { lockOnScreenLock: false, touchId: false, lockAfterMinutes: 0 },
  };
}

describe("the account new logins go to", () => {
  it("is the one the user picked", () => {
    expect(newLoginsAccount([view("a"), view("b")], "b")?.id).toBe("b");
  });

  it("is the first in order that saves here, when none is picked", () => {
    expect(newLoginsAccount([view("a", "needs-setup"), view("b", "locked", false), view("c", "locked")], "")?.id).toBe(
      "c",
    );
  });

  it("is the first in order when the one picked is gone or can't be used here", () => {
    expect(newLoginsAccount([view("a"), view("b")], "removed")?.id).toBe("a");
    expect(newLoginsAccount([view("a"), view("b", "unavailable")], "b")?.id).toBe("a");
  });

  it("is none when no account saves here", () => {
    expect(newLoginsAccount([view("a", "needs-setup")], "")).toBeUndefined();
  });
});
