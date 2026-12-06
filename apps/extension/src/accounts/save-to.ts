// Where new items are saved, one default account per kind of item ("Save new logins to", "Save
// new cards to"), as the extension's pages show it. The registry decides for real
// (Accounts.planSave); this is the same rule, worked out from what pages see.

import { t } from "../i18n.ts";
import type { Settings } from "../messages.ts";
import type { AccountView, Capabilities } from "./types.ts";

/** The kinds of items the extension saves. A new one is a line in each map below. */
export type SaveKind = "login" | "card";

export const SAVE_KINDS: readonly SaveKind[] = ["login", "card"];

/** The setting that keeps each kind's default account (its id; empty: none picked). */
export const SAVE_TO_SETTING = {
  login: "saveNewLoginsTo",
  card: "saveNewCardsTo",
} as const satisfies Record<SaveKind, keyof Settings>;

export const SAVE_TO_LABEL: Record<SaveKind, string> = {
  login: t("save_new_logins_to"),
  card: t("save_new_cards_to"),
};

const CAPABILITY = { login: "savePasswords", card: "saveCards" } as const satisfies Record<
  SaveKind,
  keyof Capabilities
>;

/** Whether `account` keeps that kind of item, set up in this browser (maybe not usable here). */
export function holds(account: AccountView, kind: SaveKind): boolean {
  return account.capabilities[CAPABILITY[kind]] && account.state !== "needs-setup";
}

/** Whether new items of that kind can be saved to `account` in this browser. */
export function savesHere(account: AccountView, kind: SaveKind): boolean {
  return holds(account, kind) && account.state !== "unavailable";
}

/**
 * The account new items of a kind go to: the one the user picked (`saveTo`), even when it can't
 * be used here (saving then says so, rather than going elsewhere), else the first in the user's
 * order that can take them.
 */
export function defaultAccount(
  accounts: readonly AccountView[],
  kind: SaveKind,
  saveTo: string,
): AccountView | undefined {
  return (
    accounts.find((account) => account.id === saveTo && holds(account, kind)) ??
    accounts.find((account) => savesHere(account, kind))
  );
}
