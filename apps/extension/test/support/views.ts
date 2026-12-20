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
      addCodes: "in-app",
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
      addCodes: "direct",
    },
    settings: { lockOnScreenLock: true, touchId: false, lockAfterMinutes: 0, passkeys: true },
    ...extra,
  };
}

/** A Strongbox database's account: Strongbox unlocks and locks it, in its own window. */
export function strongboxView(state: AccountView["state"], extra: Partial<AccountView> = {}): AccountView {
  const { addCodes: _, ...capabilities } = bitwardenView(state).capabilities;
  return bitwardenView(state, {
    id: "strongbox-DB1",
    provider: "strongbox",
    label: "Strongbox",
    detail: "Personal",
    unlock: { kind: "in-app", app: "Strongbox" },
    capabilities: {
      ...capabilities,
      cards: false,
      passkeys: false,
      saveCards: false,
      savePasskeys: false,
      openApp: false,
      lockOptions: false,
      lockAfterIdle: false,
    },
    settings: { lockOnScreenLock: false, touchId: false, lockAfterMinutes: 0, passkeys: false },
    ...extra,
  });
}
