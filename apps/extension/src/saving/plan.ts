// Where a save goes, decided in one place for every kind of item (logins, cards) and every account.
// The rules (see docs/saving.md):
//
// - Nothing is written to an account the user didn't see named. A save never falls back to another
//   account: a locked one is unlocked first, one that can't be used here says so, and the user may
//   pick another one explicitly.
// - An item saved somewhere as is needs nothing; one saved with something else (a new password, a
//   renewed card's expiry) is updated where it is; else it's new, for the kind's default account.
// - Locked accounts can't be looked into: what's checked is checked again once they're unlocked,
//   and right before writing (see Saving.write).
//
// - With "All accounts" picked, every account that keeps the kind is a row of one plan (AllPlan),
//   worked out apart from the others by what the account can do, never by which provider it is.
//
// A plan is data, shown by whoever asks the user (the save card, see SaveCards); nothing here asks.

import { canSaveToAll, SAVE_TO_ALL, type SaveKind } from "../accounts/save-to.ts";
import type { Account, Card, CardFieldChange, LoginToSave, NewPasskey, SaveOutcome, Tab } from "../accounts/types.ts";
import { t } from "../i18n.ts";

/**
 * Something to save: what the user sent with a form, or a passkey a site asked to save. A passkey
 * comes with the IDs the site has already (`exclude`): an account holding one of them has it.
 * `verify` checks it's the user before it's written (the site asks for that); `written` is told
 * the account it went to, once it's written.
 */
export type SaveItem =
  | { kind: "login"; login: LoginToSave }
  | { kind: "card"; card: Card }
  | {
      kind: "passkey";
      passkey: NewPasskey;
      exclude: readonly string[];
      verify?: (account: string) => Promise<void>;
      written?: (account: string) => void;
    };

/** An account a save may go to, as the user is shown it. */
export interface Destination {
  account: string;
  /** Its label, with the email that tells it apart when another account has the same label. */
  name: string;
  provider: string;
  /**
   * "ready": unlocked; "locked": locked or not connected yet (unlocking connects it);
   * "unavailable": it can't be used in this browser.
   */
  state: "ready" | "locked" | "unavailable";
  /** Its provider asks the user itself before saving (macOS, for Apple Passwords). */
  asksFirst: boolean;
  /**
   * A saved item there can be changed from here. Not for Strongbox's logins: the card gives the
   * user the new password to change it in Strongbox themselves.
   */
  updates: boolean;
}

/** What differs from the saved item: a password, or a card's parts. */
export type ItemChange = { part: "password" } | CardFieldChange;

/** What an account says about an item: saved as is, saved with something else, or not saved. */
export type ItemCheck =
  | { state: "same"; name: string }
  | { state: "changed"; name: string; changes: ItemChange[] }
  | { state: "new" };

/**
 * What a save would do. "none": no account can take it. "saved": an account has it as is.
 * "update": `to` has it with something else (`others`: other accounts that do too). "new": no
 * unlocked account has it; it goes to `to`, the kind's default unless the user picked another
 * (`others`: the accounts they may pick instead); `mayHave`: locked accounts that may have it.
 * `name`: how the saved item is named (a login's username, a card's name).
 */
export type SavePlan =
  | { step: "none" }
  | { step: "saved"; in: Destination; name: string }
  | { step: "update"; to: Destination; name: string; changes: ItemChange[]; others: Destination[] }
  | { step: "new"; to: Destination; others: Destination[]; mayHave: Destination[] }
  | AllPlan;

/** What saving to all accounts would do: a row for each that keeps that kind of item, in order. */
export interface AllPlan {
  step: "all";
  rows: AllRow[];
}

/**
 * What saving does in one of all accounts. "new": it's added. "changed": its password is (by the
 * user, where `to.updates` is false). "same": it has it as is. "unsure": it has it, but can't tell
 * if the password is the same; the provider sorts that out (macOS asks only when it isn't).
 * "locked": can't tell until it's unlocked. "failed": it couldn't say. "unavailable": it can't be
 * used in this browser.
 */
export interface AllRow {
  to: Destination;
  check: "new" | "changed" | "same" | "unsure" | "locked" | "failed" | "unavailable";
  /** How the saved item is named there, when it's there. */
  name?: string;
}

/** Whether the user is to be asked about a row: not when it has the item, nor when it can't be used. */
export function asksAbout({ check }: AllRow): boolean {
  return check === "new" || check === "changed" || check === "locked" || check === "failed";
}

/**
 * The rows left on a site the user said never to ask about (see offersNever): an account that
 * doesn't have the login isn't offered it; one that has it with another password still is.
 */
export function withoutNew(plan: AllPlan): AllPlan {
  return { ...plan, rows: plan.rows.filter((row) => row.check !== "new" && row.check !== "failed") };
}

/**
 * The rows left with an offer turned off in the settings. Not to save new ones: an account that
 * doesn't have the login, or can't tell, isn't offered it. Not to update: one that has it is left as is.
 */
export function withOffers(plan: AllPlan, offers: { new: boolean; update: boolean }): AllPlan {
  const step = (check: AllRow["check"]) => {
    if (check === "new" || check === "locked" || check === "failed") return "new";
    return check === "changed" || check === "unsure" ? "update" : undefined;
  };
  return {
    ...plan,
    rows: plan.rows.filter(({ check }) => {
      const does = step(check);
      return does === undefined || offers[does];
    }),
  };
}

/**
 * How saving to one of all accounts goes, once the user said to. "asking": the provider asks them
 * (macOS); "sent": it has it, and doesn't say how that went (a password changed in Apple
 * Passwords); "had": it turned out to have it as is.
 */
export type RowProgress = "saving" | "asking" | "saved" | "updated" | "sent" | "had" | "failed";

export interface AllRowView extends AllRow {
  /** Over `check`, once there is one. */
  progress?: RowProgress;
  error?: string;
}

/** Whether a row can be written to now: the account is unlocked, and the extension can do it. */
export function writable(row: AllRowView): boolean {
  if (row.progress) return row.progress === "failed";
  const { check, to } = row;
  return check === "new" || check === "unsure" || check === "failed" || (check === "changed" && to.updates);
}

/** Whether a row waits for its account to be unlocked. */
export const waitsForUnlock = (row: AllRowView): boolean => !row.progress && row.check === "locked";

/**
 * Whether "Never for This Site" applies to a plan: to a new item only, as one saved there already
 * is still worth keeping up to date; and only where we ask, as a provider that asks itself (macOS)
 * has its own say, and sees the item as new or changed where we can't while it's locked. For all
 * accounts, our card always asks first: it applies unless one is known to have it changed.
 */
export function offersNever(plan: SavePlan): boolean {
  if (plan.step === "all") return !plan.rows.some((row) => row.check === "changed");
  return plan.step === "new" && !plan.to.asksFirst;
}

/**
 * How a write went: "locked" (it locked meanwhile), "already" (it had it as is by then),
 * "changed" (a new item turned out to be saved there with something else: that's an update,
 * which the user didn't agree to yet), or written.
 */
export type WriteResult =
  | { status: "locked" }
  | { status: "already"; name: string }
  | { status: "changed"; name: string; changes: ItemChange[] }
  | { status: "written"; update: boolean; outcome: SaveOutcome };

/** How each kind of item is looked up and saved in an account that has its part. */
interface KindSaving {
  holds(account: Account): boolean;
  asksFirst(account: Account): boolean;
  updates(account: Account): boolean;
  /** Whether a "changed" check is sure: not from an account that can't compare passwords. */
  compares(account: Account): boolean;
  check(account: Account, item: SaveItem): Promise<ItemCheck>;
  write(account: Account, item: SaveItem, tab: Tab): Promise<SaveOutcome>;
  /** Whether a locked account may have it: only said when it can be told (Bitwarden knows if it has any cards). */
  mayHaveWhileLocked(account: Account): Promise<boolean>;
}

function login(item: SaveItem): LoginToSave {
  if (item.kind !== "login") throw new Error("not a login");
  return item.login;
}

function card(item: SaveItem): Card {
  if (item.kind !== "card") throw new Error("not a card");
  return item.card;
}

function passkey(item: SaveItem): Extract<SaveItem, { kind: "passkey" }> {
  if (item.kind !== "passkey") throw new Error("not a passkey");
  return item;
}

const KINDS: Record<SaveKind, KindSaving> = {
  login: {
    holds: (account) => account.logins.saving !== undefined,
    asksFirst: (account) => account.logins.saving?.asksFirst ?? false,
    updates: (account) => account.logins.saving?.updates !== false,
    compares: (account) => account.logins.saving?.comparesPasswords !== false,
    async check(account, item) {
      const saving = account.logins.saving;
      if (!saving) return { state: "new" };
      const change = await saving.change(login(item));
      if (change.kind === "new") return { state: "new" };
      if (change.kind === "unchanged") return { state: "same", name: change.username };
      return { state: "changed", name: change.username, changes: [{ part: "password" }] };
    },
    async write(account, item, tab) {
      const saving = account.logins.saving;
      if (!saving) throw new Error(`${account.label} doesn't save passwords`);
      // a saved login's own spelling of its username: macOS takes another for a new login
      const typed = login(item);
      const change = await saving.change(typed);
      return saving.save({ ...typed, username: change.kind === "new" ? typed.username : change.username }, tab);
    },
    // which sites a locked account has logins for can't be told; and asking would be a nuisance
    mayHaveWhileLocked: async () => false,
  },
  card: {
    holds: (account) => account.cards?.saving !== undefined,
    asksFirst: () => false,
    updates: () => true,
    compares: () => true,
    async check(account, item) {
      const saving = account.cards?.saving;
      if (!saving) return { state: "new" };
      const change = await saving.change(card(item));
      if (change.kind === "new") return { state: "new" };
      if (change.kind === "unchanged") return { state: "same", name: change.name };
      return { state: "changed", name: change.name, changes: change.changes };
    },
    async write(account, item, _tab) {
      const saving = account.cards?.saving;
      if (!saving) throw new Error(`${account.label} doesn't save cards`);
      await saving.save(card(item));
      return { status: "saved", username: "", confirmed: true };
    },
    mayHaveWhileLocked: async (account) => (await account.cards?.anySaved().catch(() => true)) ?? false,
  },
  passkey: {
    holds: (account) => account.passkeys?.saving !== undefined,
    asksFirst: () => false,
    updates: () => true,
    compares: () => true,
    // a passkey is new by nature: "saved" only when it has one the site already knows of
    async check(account, item) {
      const { passkey: key, exclude } = passkey(item);
      const saving = account.passkeys?.saving;
      if (!saving || exclude.length === 0) return { state: "new" };
      return (await saving.saved(exclude)) ? { state: "same", name: key.userName } : { state: "new" };
    },
    async write(account, item, _tab) {
      const saving = account.passkeys?.saving;
      if (!saving) throw new Error(`${account.label} doesn't save passkeys`);
      const { passkey: key, verify, written } = passkey(item);
      await verify?.(account.id);
      await saving.save(key);
      written?.(account.id);
      return { status: "saved", username: key.userName, confirmed: true };
    },
    // which sites a locked account has passkeys for can't be told
    mayHaveWhileLocked: async () => false,
  },
};

export interface PlanOptions {
  /** The account the user picked for this save, over the kind's default. */
  prefer?: string | undefined;
  /** The account the item was filled from just now: of several that have it, the one updated. */
  filledFrom?: string | undefined;
}

export class Saving {
  constructor(
    private readonly accounts: { readonly all: readonly Account[]; readonly ready: Promise<void> },
    /** The default account the user picked for a kind, if any. */
    private readonly saveTo: (kind: SaveKind) => Promise<string | undefined>,
    /** Whether the user uses `account` for that kind (passkeys can be turned off per account). */
    private readonly uses: (account: Account, kind: SaveKind) => Promise<boolean> = async () => true,
  ) {}

  /** The accounts that keep that kind of item and are set up here, in the user's order. */
  #holders(kind: SaveKind): Account[] {
    return this.accounts.all.filter((account) => KINDS[kind].holds(account) && account.status.state !== "needs-setup");
  }

  /** The holders the user uses for that kind. */
  async #usedHolders(kind: SaveKind): Promise<Account[]> {
    const holders = this.#holders(kind);
    const used = await Promise.all(holders.map((account) => this.uses(account, kind).catch(() => false)));
    return holders.filter((_, i) => used[i]);
  }

  /** Whether any account could save that kind of item in this browser, unlocked or not. */
  canSave(kind: SaveKind): boolean {
    return this.#holders(kind).some((account) => account.status.state !== "unavailable");
  }

  /** Whether every account that keeps that kind of item can be looked into now. */
  allUnlocked(kind: SaveKind): boolean {
    return this.#holders(kind).every((account) => account.isUnlocked || account.status.state === "unavailable");
  }

  destination(account: Account, kind: SaveKind): Destination {
    const { state } = account.status;
    const twin = this.accounts.all.some((other) => other !== account && other.label === account.label);
    return {
      account: account.id,
      name: twin && account.detail ? `${account.label} (${account.detail})` : account.label,
      provider: account.provider,
      state: account.isUnlocked ? "ready" : state === "unavailable" ? "unavailable" : "locked",
      asksFirst: KINDS[kind].asksFirst(account),
      updates: KINDS[kind].updates(account),
    };
  }

  /** What saving `item` would do (see SavePlan). */
  async plan(item: SaveItem, { prefer, filledFrom }: PlanOptions = {}): Promise<SavePlan> {
    await this.accounts.ready;
    const kind = KINDS[item.kind];
    const holders = await this.#usedHolders(item.kind);
    const usable = holders.filter((account) => account.status.state !== "unavailable");
    if (usable.length === 0) return { step: "none" };
    const dest = (account: Account) => this.destination(account, item.kind);
    const picked = await this.saveTo(item.kind);

    const checks = await Promise.all(
      holders.map(async (account) => {
        if (!account.isUnlocked) return undefined;
        // an account that can't answer now is treated like a locked one: never as not having it
        return kind.check(account, item).catch(() => undefined);
      }),
    );
    // with one account left, all of them is that one: saved to like any other
    if (picked === SAVE_TO_ALL && canSaveToAll(item.kind) && holders.length > 1) {
      return { step: "all", rows: holders.map((account, i) => this.#row(account, item.kind, checks[i])) };
    }
    const first = <T>(found: T[], key: (t: T) => Account) =>
      found.find((t) => key(t).id === filledFrom) ?? found.find((t) => key(t).id === prefer) ?? found[0];

    const same = holders.flatMap((account, i) => {
      const check = checks[i];
      return check?.state === "same" ? [{ account, name: check.name }] : [];
    });
    const saved = first(same, (s) => s.account);
    if (saved) return { step: "saved", in: dest(saved.account), name: saved.name };

    const changed = holders.flatMap((account, i) => {
      const check = checks[i];
      return check?.state === "changed" ? [{ account, check }] : [];
    });
    const owner = first(changed, (c) => c.account);
    if (owner) {
      return {
        step: "update",
        to: dest(owner.account),
        name: owner.check.name,
        changes: owner.check.changes,
        others: changed.filter((c) => c !== owner).map((c) => dest(c.account)),
      };
    }

    const to =
      usable.find((account) => account.id === prefer) ??
      holders.find((account) => account.id === picked) ??
      (usable[0] as Account);
    const others = usable.filter((account) => account !== to);
    // a default that can't be used here with nowhere else to go: there's nothing to offer
    if (to.status.state === "unavailable" && others.length === 0) return { step: "none" };
    const locked = others.filter((account) => !account.isUnlocked);
    const may = await Promise.all(locked.map((account) => kind.mayHaveWhileLocked(account)));
    return {
      step: "new",
      to: dest(to),
      others: others.map(dest),
      mayHave: locked.filter((_, i) => may[i]).map(dest),
    };
  }

  #row(account: Account, kind: SaveKind, check: ItemCheck | undefined): AllRow {
    const to = this.destination(account, kind);
    if (to.state !== "ready") return { to, check: to.state };
    // it's unlocked, but didn't answer
    if (!check) return { to, check: "failed" };
    if (check.state === "new") return { to, check: "new" };
    if (check.state === "same") return { to, check: "same", name: check.name };
    return { to, check: KINDS[kind].compares(account) ? "changed" : "unsure", name: check.name };
  }

  /**
   * Writes `item` to the account the user chose, checked again first: it may have locked, or a
   * sync may have brought the item meanwhile. `expect`: what the user agreed to ("new" or
   * "update"); a new item found saved there with something else isn't updated without asking.
   */
  async write(id: string, item: SaveItem, expect: "new" | "update", tab: Tab): Promise<WriteResult> {
    const account = this.accounts.all.find((a) => a.id === id);
    if (!account) throw new Error(t("error_account_removed"));
    if (!account.isUnlocked) return { status: "locked" };
    const kind = KINDS[item.kind];
    // the provider asks the user itself (macOS): it tells a new item from a change on its own
    if (kind.asksFirst(account)) {
      return { status: "written", update: expect === "update", outcome: await kind.write(account, item, tab) };
    }
    const check = await kind.check(account, item);
    if (check.state === "same") return { status: "already", name: check.name };
    if (check.state === "changed" && expect === "new") return { status: "changed", ...check };
    // the card offers no update there (see Destination.updates): never written, whoever asks
    if (check.state === "changed" && !kind.updates(account)) {
      throw new Error(t("error_cant_update", { account: account.label }));
    }
    const outcome = await kind.write(account, item, tab);
    return { status: "written", update: check.state === "changed", outcome };
  }
}
