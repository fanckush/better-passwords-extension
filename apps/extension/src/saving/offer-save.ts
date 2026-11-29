// Saving a login, the same way for every account: this is the one place that decides whether the
// user is asked, and by whom. Accounts say what a save would change and how it came out (see
// Account.saveChange and save); nothing here knows which provider an account is.

import type { Account, LoginToSave, SaveOutcome, SettledSave, Tab } from "../accounts/types.ts";

/** A save the user is asked about: what it would change, and the save to run if they say yes. */
export interface SaveAsk {
  account: Account;
  hostname: string;
  /** As it would be saved: a saved login's own spelling. */
  username: string;
  change: "new" | "update";
  save(): Promise<SaveOutcome>;
}

/**
 * Asks the user on the page whether to save; on yes, runs `ask.save()`. Resolves with how it came
 * out: "not-saved" when the user said no.
 */
export type SavePrompt = (ask: SaveAsk) => Promise<SaveOutcome>;

export const NOT_SAVED: SettledSave = { status: "not-saved" };

/**
 * Saves `login` to `account`, asking the user first: nothing to ask or do if the account has it
 * already; else the account's provider asks (macOS, for Apple), or `prompt` does. Without
 * `prompt`, the user chose to save already (the popup's Save).
 */
export async function offerSave(
  account: Account,
  login: LoginToSave,
  { tab, prompt }: { tab: Tab; prompt?: SavePrompt | undefined },
): Promise<SaveOutcome> {
  const change = await account.saveChange(login);
  if (change.kind === "unchanged") return { status: "saved", username: change.username, confirmed: true };
  const save = () => account.save(login, tab);
  if (!prompt || account.capabilities.asksBeforeSaving) return save();
  const username = change.kind === "update" ? change.username : login.username;
  return prompt({ account, hostname: login.hostname, username, change: change.kind, save });
}

/** How a save came out once known: waits while the provider asks the user. */
export function settled(outcome: SaveOutcome): Promise<SettledSave> {
  return outcome.status === "asking" ? outcome.settle() : Promise.resolve(outcome);
}
