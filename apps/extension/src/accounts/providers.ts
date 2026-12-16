// The password managers the extension connects to, in one list: where each can be used and how
// many of it can be added. Pages show them from here (src/ui/providers.ts), and the background makes
// each one's accounts (its adapter) by the same id. Nothing else asks which provider an account is.

import type { Platform } from "../platform.ts";

export type ProviderId = "apple" | "bitwarden" | "strongbox";

export interface Provider {
  id: ProviderId;
  /** The platforms it's offered on. */
  platforms: readonly Platform[];
  /** Added at most once: it's the computer's (an app on it), not an account signed in to. */
  once: boolean;
  /** Not tried with the real app yet: shown as a beta (Strongbox: see docs/strongbox.md). */
  beta?: true;
}

export const PROVIDERS: readonly Provider[] = [
  // offered everywhere: elsewhere than a Mac or PC, its setup says what it needs
  { id: "apple", platforms: ["mac", "windows", "other"], once: true },
  { id: "bitwarden", platforms: ["mac", "windows", "other"], once: false },
  // Strongbox's browser AutoFill is in its Mac app only; the companion app links it. Again: another
  // of its databases
  { id: "strongbox", platforms: ["mac"], once: false, beta: true },
];

export function provider(id: string): Provider | undefined {
  return PROVIDERS.find((p) => p.id === id);
}

/**
 * The providers that can be added on `os`, given the accounts there are: one added once isn't
 * offered again.
 */
export function addable(os: Platform, accounts: readonly { provider: string }[]): Provider[] {
  return PROVIDERS.filter((p) => p.platforms.includes(os) && !(p.once && accounts.some((a) => a.provider === p.id)));
}
