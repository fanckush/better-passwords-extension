// Accounts as the background shows them to pages (AccountView), for tests of the pages and of
// what they decide.

import type { AccountView } from "../../src/accounts/types.ts";

/** An Apple Passwords account as the background shows it. */
export function appleView(state: AccountView["state"], extra: Partial<AccountView> = {}): AccountView {
  return {
    id: "apple",
    provider: "apple",
    label: "Apple Passwords",
    state,
    unlock: { kind: "pairing-code", digits: 6 },
    capabilities: {
      oneTimeCodes: true,
      cards: false,
      savePasswords: true,
      saveCards: false,
      openApp: true,
      asksBeforeSaving: true,
      searchLogins: "site",
    },
    settings: { lockOnScreenLock: true, touchId: true, lockAfterMinutes: 0 },
    ...extra,
  };
}

/** A Bitwarden account as the background shows it. */
export function bitwardenView(state: AccountView["state"], extra: Partial<AccountView> = {}): AccountView {
  return {
    id: "bitwarden-1",
    provider: "bitwarden",
    label: "Bitwarden",
    detail: "alice@example.com",
    state,
    unlock: { kind: "password" },
    capabilities: {
      oneTimeCodes: true,
      cards: true,
      savePasswords: true,
      saveCards: true,
      openApp: true,
      asksBeforeSaving: false,
      searchLogins: "text",
    },
    settings: { lockOnScreenLock: true, touchId: false, lockAfterMinutes: 0 },
    ...extra,
  };
}
