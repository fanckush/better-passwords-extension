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
      passkeys: false,
      savePasswords: true,
      saveCards: false,
      savePasskeys: false,
      openApp: true,
      asksBeforeSaving: true,
      searchLogins: "site",
      lockOptions: true,
      lockAfterIdle: false,
    },
    settings: { lockOnScreenLock: true, touchId: true, lockAfterMinutes: 0, passkeys: true },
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
      passkeys: true,
      savePasswords: true,
      saveCards: true,
      savePasskeys: true,
      openApp: true,
      asksBeforeSaving: false,
      searchLogins: "text",
      lockOptions: true,
      lockAfterIdle: true,
    },
    settings: { lockOnScreenLock: true, touchId: false, lockAfterMinutes: 0, passkeys: true },
    ...extra,
  };
}
