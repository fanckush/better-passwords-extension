// Where new items are saved, one default account per kind of item ("Save new logins to", "Save
// new cards to", "Save new passkeys to"), as the extension's pages show it. The registry decides for real
// (Accounts.planSave); this is the same rule, worked out from what pages see.

import { t } from "../i18n.ts";
import type { Settings } from "../messages.ts";
import type { AccountView, Capabilities } from "./types.ts";

/** The kinds of items the extension saves. A new one is a line in each map below. */
export type SaveKind = "login" | "card" | "passkey";

export const SAVE_KINDS: readonly SaveKind[] = ["login", "card", "passkey"];

/** The setting that keeps each kind's default account (its id; empty: none picked). */
export const SAVE_TO_SETTING = {
  login: "saveNewLoginsTo",
  card: "saveNewCardsTo",
  passkey: "saveNewPasskeysTo",
} as const satisfies Record<SaveKind, keyof Settings>;

export const SAVE_TO_LABEL: Record<SaveKind, string> = {
  login: t("save_new_logins_to"),
  card: t("save_new_cards_to"),
  passkey: t("save_new_passkeys_to"),
};

/**
 * Picked instead of an account: every account that takes that kind (see AllPlan in saving/plan.ts).
 * Never an account's id: those are "apple" or random.
 */
export const SAVE_TO_ALL = "all";

/** The kinds that can be saved to all accounts: one login can live in several password managers. */
export function canSaveToAll(kind: SaveKind): boolean {
  return kind === "login";
}

const CAPABILITY = { login: "savePasswords", card: "saveCards", passkey: "savePasskeys" } as const satisfies Record<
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

/**
 * What a "Save new … to" list offers for `kind`: the accounts that can take them, and the one
 * picked (or the default), which stays listed when it can't be used here so it can be changed
 * from. `all`: "All accounts" is offered too; it stays, once picked, while two accounts keep that
 * kind, though only one can be used here. `value`: what's picked, an account's id or SAVE_TO_ALL.
 * None when there's nothing to choose between (fewer than two).
 */
export function saveToChoices(
  accounts: readonly AccountView[],
  kind: SaveKind,
  saveTo: string,
): { chosen: AccountView | undefined; shown: AccountView[]; all: boolean; value: string } | undefined {
  const chosen = defaultAccount(accounts, kind, saveTo);
  const savers = accounts.filter((a) => savesHere(a, kind));
  const shown = chosen && !savers.includes(chosen) ? [chosen, ...savers] : savers;
  const pickedAll = saveTo === SAVE_TO_ALL && canSaveToAll(kind) && accounts.filter((a) => holds(a, kind)).length > 1;
  if (shown.length < 2 && !(pickedAll && shown.length > 0)) return undefined;
  return { chosen, shown, all: canSaveToAll(kind), value: pickedAll ? SAVE_TO_ALL : (chosen?.id ?? "") };
}
