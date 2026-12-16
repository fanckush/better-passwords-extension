// Wires Strongbox into the browser: its host (afproxy, which the companion app registers for us),
// what's kept of the link, and one account per database the user added, while Strongbox has it.

import { StrongboxClient } from "@app/strongbox";
import { STRONGBOX_HOST } from "../../config.ts";
import type { Entry } from "../registry.ts";
import type { AccountSettings } from "../types.ts";
import { STRONGBOX_PROVIDER, StrongboxAccount, strongboxAccountId } from "./account.ts";
import { type LinkRecord, StrongboxLink } from "./link.ts";

export { STRONGBOX_PROVIDER, StrongboxAccount, strongboxAccountId } from "./account.ts";
export { StrongboxLink } from "./link.ts";

const LINK = "strongbox";

/** Strongbox decides when its databases lock: none of our lock options apply. */
export const STRONGBOX_DEFAULTS: AccountSettings = {
  lockOnScreenLock: false,
  touchId: false,
  lockAfterMinutes: 0,
  passkeys: false,
};

export function createStrongboxLink(): StrongboxLink {
  return new StrongboxLink({
    client: new StrongboxClient((message) => browser.runtime.sendNativeMessage(STRONGBOX_HOST, message as object)),
    store: {
      load: async () => (await browser.storage.local.get(LINK))[LINK] as LinkRecord | undefined,
      save: (record) => browser.storage.local.set({ [LINK]: record }),
    },
  });
}

/** The account for a stored id, if it's a database's. */
export function strongboxEntry(id: string, link: StrongboxLink): Entry | undefined {
  const database = id.startsWith("strongbox-") ? id.slice("strongbox-".length) : undefined;
  if (!database) return undefined;
  return { account: new StrongboxAccount(id, database, link), defaults: async () => STRONGBOX_DEFAULTS };
}

/** What syncing needs of the accounts (Accounts). */
export interface SyncedAccounts {
  readonly all: readonly { id: string; provider: string }[];
  add(entry: Entry): Promise<void>;
  remove(id: string): Promise<void>;
}

/**
 * Keeps one account per database the user added here (StrongboxLink.add) that Strongbox has: one
 * gone from Strongbox is removed (and back if it's back), one whose AutoFill was turned off stays,
 * saying so. A database the user didn't pick never becomes an account. Only once Strongbox answered:
 * while it can't be asked (closed), the accounts stay as they were. Unlinked, there are none.
 */
export async function syncStrongboxAccounts(accounts: SyncedAccounts, link: StrongboxLink): Promise<void> {
  const ours = accounts.all.filter((a) => a.provider === STRONGBOX_PROVIDER).map((a) => a.id);
  if (link.linked && !link.known) return;
  const listed = new Set(link.listed.map((db) => db.uuid));
  const wanted = link.linked ? link.added.filter((id) => listed.has(id)).map(strongboxAccountId) : [];
  for (const id of ours) {
    if (wanted.includes(id)) continue;
    link.dropping.add(id);
    await accounts.remove(id).finally(() => link.dropping.delete(id));
  }
  for (const id of wanted) {
    if (ours.includes(id)) continue;
    const entry = strongboxEntry(id, link);
    if (entry) await accounts.add(entry);
  }
}
