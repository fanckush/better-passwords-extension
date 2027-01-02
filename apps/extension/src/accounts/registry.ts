// The accounts the extension fills from. Reads go to every unlocked account that holds that kind of
// item (see types.ts) and are merged; each item carries a reference to the account it came from, so
// filling or reading it goes back there. Where a save goes is decided apart (src/saving/plan.ts).
// Accounts are kept in storage and can be added and removed; nothing here knows which
// providers they are.

import { t } from "../i18n.ts";
import type { UnlockBy } from "../user-check.ts";
import { siteQuery } from "./search.ts";
import { siteMatch } from "./site-match.ts";
import {
  type Account,
  type AccountSettings,
  type AccountStatus,
  type AccountView,
  type Card,
  type CardItem,
  type Cards,
  type Credential,
  capabilitiesOf,
  type LoginItem,
  type LoginSearch,
  type OneTimeCodeItem,
  type OneTimeCodes,
  type PairingCodeUnlock,
  type PasskeyItem,
  type PasskeySignIn,
  type Passkeys,
  type Tab,
  type UnlockMethod,
} from "./types.ts";

/** What macOS will ask for, where that's known. */
const by = (asked: UnlockBy | undefined) => (asked ? { by: asked } : {});

/** A login as pages see it: `ref` names it across accounts. */
export interface LoginRef {
  ref: string;
  account: string;
  username: string;
  /** The saved site to show with it, if the account says (else it's the page's). */
  site?: string;
  /** Saved for a sibling subdomain or a related domain: listed after the page's own (see site-match.ts). */
  elsewhere?: true;
}

/** A login the popup's search found (docs/view-all.md). */
export interface FoundLogin extends LoginRef {
  /** Offered on the page anyway (its logins, as autofill lists them): fills without asking. */
  thisSite: boolean;
}

/** A verification code as pages see it: `ref` names it across accounts. */
export interface OneTimeCodeRef extends Omit<OneTimeCodeItem, "id"> {
  ref: string;
  account: string;
}

/** A payment card as pages see it: `ref` names it across accounts. */
export interface CardRef extends Omit<CardItem, "id"> {
  ref: string;
  account: string;
}

/** A passkey as the background offers it: `ref` names it across accounts. */
export interface PasskeyRef extends Omit<PasskeyItem, "id"> {
  ref: string;
  account: string;
}

const hasCodes = (account: Account): account is Account & { oneTimeCodes: OneTimeCodes } =>
  account.oneTimeCodes !== undefined;
const hasCards = (account: Account): account is Account & { cards: Cards } => account.cards !== undefined;
const hasSearch = (account: Account): account is Account & { logins: { search: LoginSearch } } =>
  account.logins.search !== undefined;
export type PasskeyAccount = Account & { passkeys: Passkeys };
const hasPasskeys = (account: Account): account is PasskeyAccount => account.passkeys !== undefined;

/** What's kept of each account between browser launches. */
export interface StoredAccount {
  id: string;
  provider: string;
  settings: Partial<AccountSettings>;
}

export interface AccountsStore {
  load(): Promise<StoredAccount[] | undefined>;
  save(accounts: StoredAccount[]): Promise<void>;
  /** Account settings kept from before accounts existed (in the extension's settings), if any. */
  legacy?(): Promise<Partial<AccountSettings>>;
}

export interface Entry {
  account: Account;
  /** This account's settings until the user changes them (they may differ per platform). */
  defaults: () => Promise<AccountSettings>;
}

export interface AccountsOptions {
  /** Makes the account a stored one names (undefined for a provider this version doesn't know). */
  create?: (stored: StoredAccount) => Entry | undefined;
  /** The accounts a new install starts with. */
  initial?: Omit<StoredAccount, "settings">[];
}

export class AccountError extends Error {
  constructor(
    message: string,
    readonly code: "locked" | "unknown-account" | "no-account" | "not-found",
  ) {
    super(message);
  }
}

/** A site's address when only its hostname is known (around saves): its home page. */
export function siteUrl(hostname: string): URL {
  return new URL(`https://${hostname}/`);
}

function loginRef(account: string, { id, username, sites }: LoginItem, page: URL): LoginRef {
  const { site, elsewhere } = siteMatch(sites, page.hostname);
  return {
    ref: itemRef(account, id),
    account,
    username,
    ...(site !== undefined ? { site } : {}),
    ...(elsewhere ? { elsewhere: true as const } : {}),
  };
}

export function itemRef(account: string, id: string): string {
  return JSON.stringify([account, id]);
}

export function parseRef(ref: string): { account: string; id: string } {
  try {
    const parsed: unknown = JSON.parse(ref);
    if (Array.isArray(parsed) && parsed.length === 2) {
      const [account, id] = parsed as unknown[];
      if (typeof account === "string" && typeof id === "string") return { account, id };
    }
  } catch {}
  throw new AccountError(t("error_item_gone"), "not-found");
}

export class Accounts {
  #entries: Entry[] = [];
  #stored: Promise<StoredAccount[]> | undefined;
  readonly #listeners = new Set<(account: Account, status: AccountStatus) => void>();
  readonly #codeListeners = new Set<() => void>();
  readonly #loginListeners = new Set<() => void>();
  readonly #cardListeners = new Set<() => void>();
  readonly #passkeyListeners = new Set<() => void>();
  readonly #unwatch = new Map<string, () => void>();
  /** Settles once the stored accounts are made: until then, the list may be incomplete. */
  readonly ready: Promise<void>;

  constructor(
    entries: Entry[],
    private readonly store: AccountsStore,
    private readonly options: AccountsOptions = {},
  ) {
    for (const entry of entries) this.#attach(entry);
    this.ready = this.#restore().catch(() => {});
  }

  get all(): readonly Account[] {
    return this.#entries.map((entry) => entry.account);
  }

  get anyUnlocked(): boolean {
    return this.all.some((account) => account.isUnlocked);
  }

  get unlocked(): Account[] {
    return this.all.filter((account) => account.isUnlocked);
  }

  /**
   * Whether any account is unlocked or unlocking: locking now would interrupt the user. One that
   * locks on its own stays as it is whatever the extension does, so it never counts.
   */
  get busy(): boolean {
    return this.all.some(
      ({ status, locksOnItsOwn }) => !locksOnItsOwn && (status.state === "unlocked" || status.state === "unlocking"),
    );
  }

  /**
   * Whether every account that counts as busy would be unlocked again after the extension restarts,
   * without asking the user anything: only Apple Passwords, with the companion app entering the code.
   */
  async comesBack(): Promise<boolean> {
    const open = this.all.filter(
      ({ status, locksOnItsOwn }) => !locksOnItsOwn && (status.state === "unlocked" || status.state === "unlocking"),
    );
    const back = open.map(async (account) => account.status.state === "unlocked" && (await this.#resumes(account)));
    return (await Promise.all(back)).every(Boolean);
  }

  /** Unlocks those accounts, after a restart. */
  async resume(): Promise<void> {
    await this.ready;
    for (const account of this.all) {
      if (account.unlock.kind !== "pairing-code" || !(await this.#resumes(account))) continue;
      await account.unlock.resume?.().catch(() => {});
    }
  }

  async #resumes({ id, unlock }: Account): Promise<boolean> {
    if (unlock.kind !== "pairing-code" || !unlock.resume) return false;
    return (await this.settings(id)).touchId && (await unlock.quietly?.()) === true;
  }

  get(id: string): Account {
    const account = this.all.find((a) => a.id === id);
    if (!account) throw new AccountError(t("error_account_not_connected"), "unknown-account");
    return account;
  }

  /** The account an unlock request is for: the one named, else the first that unlocks this way. */
  pairingCode(id?: string): Account & { unlock: PairingCodeUnlock } {
    const account = id === undefined ? this.all.find((a) => a.unlock.kind === "pairing-code") : this.get(id);
    if (account?.unlock.kind !== "pairing-code") {
      throw new AccountError(t("error_no_code_account"), "no-account");
    }
    return account as Account & { unlock: PairingCodeUnlock };
  }

  /** Called with each account's status as it changes, accounts added later included. */
  onChange(listener: (account: Account, status: AccountStatus) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  onOneTimeCodesChanged(listener: () => void): () => void {
    this.#codeListeners.add(listener);
    return () => this.#codeListeners.delete(listener);
  }

  /** Called when an account's logins changed by themselves (synced from elsewhere). */
  onLoginsChanged(listener: () => void): () => void {
    this.#loginListeners.add(listener);
    return () => this.#loginListeners.delete(listener);
  }

  /** Called when an account's cards changed by themselves (synced from elsewhere). */
  onCardsChanged(listener: () => void): () => void {
    this.#cardListeners.add(listener);
    return () => this.#cardListeners.delete(listener);
  }

  /** Called when an account's passkeys changed by themselves (synced from elsewhere). */
  onPasskeysChanged(listener: () => void): () => void {
    this.#passkeyListeners.add(listener);
    return () => this.#passkeyListeners.delete(listener);
  }

  /** Adds an account (just signed in, say) and keeps it for next time. */
  async add(entry: Entry): Promise<void> {
    await this.ready;
    if (this.#entries.some((e) => e.account.id === entry.account.id)) {
      throw new AccountError(t("error_account_added"), "unknown-account");
    }
    const stored = await this.#load();
    this.#attach(entry);
    const { account } = entry;
    const next = [
      ...stored.filter((s) => s.id !== account.id),
      { id: account.id, provider: account.provider, settings: {} },
    ];
    this.#stored = Promise.resolve(next);
    // after the accounts in use, ahead of any not set up (an Apple Passwords never set up, say),
    // which would otherwise come first once set up
    const others = this.all.filter((a) => a !== account);
    const at = others.findLastIndex((a) => a.status.state !== "needs-setup") + 1;
    if (at === others.length) await this.store.save(next);
    else {
      const ids = others.map((a) => a.id);
      await this.#arrange([...ids.slice(0, at), account.id, ...ids.slice(at)]);
    }
    for (const listener of this.#listeners) listener(entry.account, entry.account.status);
  }

  /**
   * Locks and forgets an account: it signs out, if it signs in. One that locks on its own is only
   * forgotten: removing it here leaves the provider's app as it is.
   */
  async remove(id: string): Promise<void> {
    await this.ready;
    const entry = this.#entry(id);
    if (!entry.account.locksOnItsOwn) entry.account.lock();
    this.#unwatch.get(id)?.();
    this.#unwatch.delete(id);
    this.#entries = this.#entries.filter((e) => e !== entry);
    const next = (await this.#load()).filter((s) => s.id !== id);
    this.#stored = Promise.resolve(next);
    await this.store.save(next);
    await entry.account.remove?.();
  }

  /**
   * Puts the accounts in the user's order: those named first, as named; the rest (not shown to
   * the user, such as an Apple Passwords never set up) after them, as they were. Logins are listed,
   * and new ones saved, in this order.
   */
  async order(ids: readonly string[]): Promise<void> {
    await this.ready;
    await this.#arrange(ids);
  }

  async #arrange(ids: readonly string[]): Promise<void> {
    const rank = (id: string) => {
      const index = ids.indexOf(id);
      return index === -1 ? ids.length : index;
    };
    // sort is stable: the accounts not named keep their order
    this.#entries = [...this.#entries].sort((a, b) => rank(a.account.id) - rank(b.account.id));
    const next = [...(await this.#load())].sort((a, b) => rank(a.id) - rank(b.id));
    this.#stored = Promise.resolve(next);
    await this.store.save(next);
  }

  /** Connects the accounts in `states` (by default those that lost their connection). */
  async connect(states: readonly AccountStatus["state"][] = ["offline"]): Promise<void> {
    await this.ready;
    await Promise.all(
      this.all.filter(({ status }) => states.includes(status.state)).map((a) => a.connect().catch(() => {})),
    );
  }

  /**
   * Locks the account named, as the user asked, or every one the extension locks itself (before
   * an update): those that lock on their own are left to their app.
   */
  /**
   * Brings up to date the accounts whose app can lock or unlock them without telling (see
   * Account.refresh). One that can't be asked keeps its status: its reads say why.
   */
  async refresh(): Promise<void> {
    await Promise.allSettled(this.all.map((account) => account.refresh?.()));
  }

  lock(id?: string): void {
    const locking = id !== undefined ? [this.get(id)] : this.all.filter((account) => !account.locksOnItsOwn);
    for (const account of locking) account.lock();
  }

  /** The page's own logins first, then the ones offered from a sibling or related site; each in the user's order. */
  async logins(page: URL, tab?: Tab): Promise<LoginRef[]> {
    const lists = await this.#fromUnlocked((account) => account.logins.forPage(page, tab));
    const logins = lists.flatMap(([account, items]) => items.map((item) => loginRef(account.id, item, page)));
    return [...logins.filter((login) => !login.elsewhere), ...logins.filter((login) => login.elsewhere)];
  }

  /**
   * The logins `query` finds in every unlocked account that can search, whatever site they're for
   * (docs/view-all.md). An account that finds only sites is asked once the query is one (see
   * siteQuery); one that finds text gets the text, and the site's own logins when it's a site.
   * A login found both ways is listed once. `page`: the tab's, whose own logins say `thisSite`.
   */
  async searchLogins(query: string, page?: URL): Promise<FoundLogin[]> {
    const hostname = siteQuery(query);
    if (!query.trim()) return [];
    const lists = await this.#fromUnlocked(async (account) => {
      const { search } = account.logins;
      if (search.matches === "site") return hostname ? search.find(hostname) : [];
      const found = await search.find(query);
      return hostname ? [...(await account.logins.forPage(siteUrl(hostname))), ...found] : found;
    }, hasSearch);
    const here = new Set(page ? (await this.logins(page).catch(() => [])).map((login) => login.ref) : []);
    const seen = new Set<string>();
    const found: FoundLogin[] = [];
    for (const [account, items] of lists) {
      for (const item of items) {
        const ref = itemRef(account.id, item.id);
        if (seen.has(ref)) continue;
        seen.add(ref);
        // the saved site nearest the page for its own logins, else nearest the site searched for
        const thisSite = here.has(ref);
        const { site } = siteMatch(item.sites, (thisSite ? page?.hostname : hostname) ?? "");
        found.push({
          ref,
          account: account.id,
          username: item.username,
          ...(site !== undefined ? { site } : {}),
          thisSite,
        });
      }
    }
    return found;
  }

  /** The password of a login searchLogins found: its account may ask the user first. */
  async foundCredential(ref: string, tab: Tab): Promise<Credential> {
    const { account, id } = parseRef(ref);
    const credential = await this.#unlockedAccount(account).logins.search?.credential(id, tab);
    if (!credential) throw new AccountError(t("error_login_gone"), "not-found");
    return credential;
  }

  /** The usernames saved for a page, in one account or (by default) all unlocked ones. */
  async usernames(page: URL, account?: Account): Promise<string[]> {
    if (account) return (await account.logins.forPage(page)).map((login) => login.username);
    return (await this.logins(page)).map((login) => login.username);
  }

  /** The login `ref` names (without its password), if it's still saved. */
  async login(page: URL, ref: string): Promise<LoginRef> {
    const { account, id } = parseRef(ref);
    const login = await this.#unlockedAccount(account).logins.get(page, id);
    if (!login) throw new AccountError(t("error_login_gone"), "not-found");
    return loginRef(account, login, page);
  }

  async credential(page: URL, ref: string, tab: Tab): Promise<Credential> {
    const { account, id } = parseRef(ref);
    const credential = await this.#unlockedAccount(account).logins.credential(page, id, tab);
    if (!credential) throw new AccountError(t("error_login_gone"), "not-found");
    return credential;
  }

  async oneTimeCodes(url: URL, tab?: Tab): Promise<OneTimeCodeRef[]> {
    const lists = await this.#fromUnlocked((account) => account.oneTimeCodes.forPage(url, tab), hasCodes);
    return lists.flatMap(([account, codes]) =>
      codes.map(({ id, username, domain }) => ({
        ref: itemRef(account.id, id),
        account: account.id,
        username,
        domain,
      })),
    );
  }

  async oneTimeCode(url: URL, ref: string, tab: Tab): Promise<string | undefined> {
    const { account, id } = parseRef(ref);
    const codes = this.#unlockedAccount(account).oneTimeCodes;
    if (!codes) throw new AccountError(t("error_code_gone"), "not-found");
    return codes.code(url, id, tab);
  }

  /**
   * For our own forms asking for an account's password (see Account.signInSite): the logins the
   * other unlocked accounts keep for `site`, where it signs in. `except`: the account the form is
   * for, never offered its own. With no other account unlocked: none (nothing is promised).
   */
  async signInLogins(site: URL, except?: string): Promise<LoginRef[]> {
    if (!this.#othersUnlocked(except)) return [];
    return (await this.logins(site)).filter((login) => login.account !== except);
  }

  /** A login signInLogins offered, with its password: its account may ask the user first. */
  async signInCredential(site: URL, ref: string, tab: Tab, except?: string): Promise<Credential> {
    this.#notFrom(ref, except);
    return this.credential(site, ref, tab);
  }

  /** The verification codes the other unlocked accounts keep for `site` (see signInLogins). */
  async signInCodes(site: URL, except?: string): Promise<OneTimeCodeRef[]> {
    if (!this.#othersUnlocked(except)) return [];
    return (await this.oneTimeCodes(site)).filter((code) => code.account !== except);
  }

  /** A code signInCodes offered, current now: its account may ask the user first. */
  async signInCode(site: URL, ref: string, tab: Tab, except?: string): Promise<string | undefined> {
    this.#notFrom(ref, except);
    return this.oneTimeCode(site, ref, tab);
  }

  #othersUnlocked(except: string | undefined): boolean {
    return this.unlocked.some((account) => account.id !== except);
  }

  #notFrom(ref: string, except: string | undefined) {
    if (except !== undefined && parseRef(ref).account === except) {
      throw new AccountError(t("error_login_gone"), "not-found");
    }
  }

  /** Whether any account keeps cards: card forms are left alone otherwise. */
  get holdsCards(): boolean {
    return this.all.some(hasCards);
  }

  /**
   * The accounts with cards saved that are locked, but could be unlocked (`unlockable`) to fill one.
   * Asked while none with cards is unlocked, so a card form offers unlocking only when it helps.
   */
  async lockedWithCards(unlockable: (account: Account) => boolean): Promise<Account[]> {
    const locked = this.all.filter(hasCards).filter((account) => !account.isUnlocked && unlockable(account));
    const saved = await Promise.all(locked.map((account) => account.cards.anySaved().catch(() => false)));
    return locked.filter((_, i) => saved[i]);
  }

  /** The cards of every unlocked account that keeps them, in the user's order. */
  async cards(): Promise<CardRef[]> {
    const lists = await this.#fromUnlocked((account) => account.cards.list(), hasCards);
    return lists.flatMap(([account, cards]) =>
      cards.map(({ id, ...card }) => ({ ...card, ref: itemRef(account.id, id), account: account.id })),
    );
  }

  /** The card `ref` names, in full: its account may ask the user first. */
  async card(ref: string, tab: Tab): Promise<Card> {
    const { account, id } = parseRef(ref);
    const card = await this.#unlockedAccount(account).cards?.get(id, tab);
    if (!card) throw new AccountError(t("error_card_gone"), "not-found");
    return card;
  }

  // ---- passkeys (docs/passkeys.md)

  /** The accounts whose passkeys are used: they keep passkeys, and the user didn't turn that off. */
  async passkeyAccounts(): Promise<PasskeyAccount[]> {
    await this.ready;
    const holders = this.all.filter(hasPasskeys);
    const on = await Promise.all(holders.map(async (account) => (await this.settings(account.id)).passkeys));
    return holders.filter((_, i) => on[i]);
  }

  /**
   * The passkeys the unlocked accounts keep for `rpId`, in the user's order. Unlike logins, none
   * unlocked is no error: a passkey request goes to the browser then (or offers unlocking).
   */
  async passkeys(rpId: string): Promise<PasskeyRef[]> {
    const unlocked = (await this.passkeyAccounts()).filter((account) => account.isUnlocked);
    const lists = await Promise.allSettled(unlocked.map((account) => account.passkeys.forSite(rpId)));
    return lists.flatMap((list, i) => {
      const account = unlocked[i] as PasskeyAccount;
      if (list.status !== "fulfilled") return [];
      return list.value.map(({ id, ...item }) => ({ ...item, ref: itemRef(account.id, id), account: account.id }));
    });
  }

  /**
   * The used accounts that are locked with passkeys saved, but could be unlocked (`unlockable`):
   * a passkey request offers unlocking only for them.
   */
  async lockedWithPasskeys(unlockable: (account: Account) => boolean): Promise<PasskeyAccount[]> {
    const locked = (await this.passkeyAccounts()).filter((account) => !account.isUnlocked && unlockable(account));
    const saved = await Promise.all(locked.map((account) => account.passkeys.anySaved().catch(() => false)));
    return locked.filter((_, i) => saved[i]);
  }

  /** Signs in with the passkey `ref` names: only from an account whose passkeys are used, unlocked. */
  async signInWithPasskey(ref: string, request: PasskeySignIn) {
    const { account, id } = parseRef(ref);
    const owner = (await this.passkeyAccounts()).find((a) => a.id === account);
    if (!owner) throw new AccountError(t("error_passkey_gone"), "not-found");
    if (!owner.isUnlocked) throw new AccountError(t("error_account_locked", { account: owner.label }), "locked");
    return owner.passkeys.signIn(id, request);
  }

  /** The account whose app opens: the first that has one and can be used here. */
  appAccount(): Account | undefined {
    return this.all.find(
      (account) => account.openApp !== undefined && !["needs-setup", "unavailable"].includes(account.status.state),
    );
  }

  async settings(id: string): Promise<AccountSettings> {
    const entry = this.#entry(id);
    const stored = (await this.#load()).find((s) => s.id === id);
    return { ...(await entry.defaults()), ...stored?.settings };
  }

  async setSettings(id: string, changes: Partial<AccountSettings>): Promise<AccountSettings> {
    this.#entry(id);
    const stored = await this.#load();
    const next = stored.map((s) => (s.id === id ? { ...s, settings: { ...s.settings, ...changes } } : s));
    this.#stored = Promise.resolve(next);
    await this.store.save(next);
    return this.settings(id);
  }

  /** The accounts as pages see them. */
  async views(): Promise<AccountView[]> {
    await this.ready;
    await this.refresh();
    return Promise.all(this.all.map((account) => this.#view(account)));
  }

  async #view(account: Account): Promise<AccountView> {
    let settings = await this.settings(account.id);
    let unlock: UnlockMethod;
    if (account.unlock.kind === "pairing-code") {
      // asked only when it can help: an account that's locked, not one before setup or unlocked
      const locked = ["offline", "locked", "unlocking"].includes(account.status.state);
      const touchId = settings.touchId && locked && (await account.unlock.touchIdReady?.());
      const quiet = touchId && (await account.unlock.quietly?.());
      unlock = {
        kind: "pairing-code",
        digits: account.unlock.digits,
        ...(quiet ? { touchId: true, quiet } : {}),
        ...(touchId && !quiet ? { touchId: true, ...by(await account.unlock.asksFor?.()) } : {}),
      };
    } else if (account.unlock.kind === "in-app") {
      unlock = { kind: "in-app", app: account.unlock.app };
    } else {
      // on is whether the account keeps its Touch ID copy: that can go by itself (signed in to
      // another account, fingerprints changed), and the switch shows what's so
      const { touchId } = account.unlock;
      settings = { ...settings, touchId: touchId?.isOn() ?? false, macPassword: touchId?.takesMacPassword() ?? false };
      const ready = settings.touchId && account.status.state === "locked" && (await touchId?.ready());
      unlock = { kind: account.unlock.kind, ...(ready ? { touchId: true, ...by(await touchId?.asksFor()) } : {}) };
    }
    return {
      id: account.id,
      provider: account.provider,
      label: account.label,
      ...(account.detail ? { detail: account.detail } : {}),
      ...(account.sites ? { sites: account.sites } : {}),
      ...account.status,
      unlock,
      capabilities: capabilitiesOf(account),
      settings,
    };
  }

  #entry(id: string): Entry {
    const entry = this.#entries.find((e) => e.account.id === id);
    if (!entry) throw new AccountError(t("error_account_not_connected"), "unknown-account");
    return entry;
  }

  #attach(entry: Entry) {
    const { account } = entry;
    this.#entries.push(entry);
    const stops = [
      account.onChange((status) => {
        for (const listener of this.#listeners) listener(account, status);
      }),
      ...[
        account.oneTimeCodes?.onChanged(() => {
          for (const listener of this.#codeListeners) listener();
        }),
        account.logins.onChanged?.(() => {
          for (const listener of this.#loginListeners) listener();
        }),
        account.cards?.onChanged?.(() => {
          for (const listener of this.#cardListeners) listener();
        }),
        account.passkeys?.onChanged?.(() => {
          for (const listener of this.#passkeyListeners) listener();
        }),
      ].filter((stop) => stop !== undefined),
    ];
    this.#unwatch.set(account.id, () => {
      for (const stop of stops) stop();
    });
  }

  /** Makes the stored accounts (or, on a new install, the initial ones). */
  async #restore(): Promise<void> {
    const { create, initial = [] } = this.options;
    if (!create) return;
    const stored = (await this.store.load()) ?? initial.map((account) => ({ ...account, settings: {} }));
    for (const account of stored) {
      if (this.#entries.some((e) => e.account.id === account.id)) continue;
      const entry = create(account);
      if (entry) this.#attach(entry);
    }
  }

  /** What's stored, with an entry for every account (added, and saved, on first use). */
  #load(): Promise<StoredAccount[]> {
    this.#stored ??= (async () => {
      await this.ready;
      const stored = (await this.store.load()) ?? [];
      const missing = this.all.filter((account) => !stored.some((s) => s.id === account.id));
      if (missing.length === 0) return stored;
      // accounts from before there were several start with the options the user had set
      const legacy = stored.length === 0 ? ((await this.store.legacy?.()) ?? {}) : {};
      const next = [
        ...stored,
        ...missing.map((account) => ({ id: account.id, provider: account.provider, settings: { ...legacy } })),
      ];
      await this.store.save(next);
      return next;
    })().catch((error) => {
      this.#stored = undefined;
      throw error;
    });
    return this.#stored;
  }

  #unlockedAccount(id: string): Account {
    const account = this.get(id);
    if (!account.isUnlocked) throw new AccountError(t("error_account_locked", { account: account.label }), "locked");
    return account;
  }

  /**
   * Asks every unlocked account (that `can`). One that fails is left out, unless all do: then its
   * error is the answer. None unlocked is an error too: pages ask only once unlocked.
   */
  async #fromUnlocked<T, A extends Account = Account>(
    ask: (account: A) => Promise<T>,
    can: (account: Account) => account is A = (account): account is A => true,
  ): Promise<[A, T][]> {
    await this.refresh();
    const accounts = this.unlocked.filter(can);
    if (accounts.length === 0) {
      if (this.anyUnlocked) return [];
      throw new AccountError(t("error_unlock_to_see"), "locked");
    }
    const results = await Promise.allSettled(accounts.map(ask));
    const answered: [A, T][] = [];
    results.forEach((result, i) => {
      if (result.status === "fulfilled") answered.push([accounts[i] as A, result.value]);
    });
    const failed = results.find((result) => result.status === "rejected");
    if (answered.length === 0 && failed) throw failed.reason;
    return answered;
  }
}
