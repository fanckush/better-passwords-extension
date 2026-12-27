// A Bitwarden account (bitwarden.com, .eu, or a self-hosted server) as an Account. Bitwarden has no app on the computer we
// could ask, so the extension is the client: it signs in, keeps the vault as Bitwarden sends it
// (encrypted) and decrypts it in memory once the master password opens the user key.
//
// Signed in is not unlocked. On disk (storage.local): who, where, the tokens, the wrapped user key
// and the encrypted vault. In memory only (storage.session, which outlives a background worker but
// not the browser, and content scripts can't read): the user key, once unlocked.
//
// Touch ID (Mac, with the companion app): a second copy of the user key on disk, wrapped with a
// random key that the companion app keeps behind Touch ID. Neither opens the vault alone.

import {
  BITWARDEN_AAGUID,
  type BitwardenClient,
  BitwardenError,
  type CardFields,
  type CipherData,
  type CipherRequest,
  CipherType,
  cardUpdateRequest,
  countPasskeys,
  decrypt,
  decryptVault,
  encrypt,
  fromBase64,
  type KdfConfig,
  loginsFor,
  masterKey,
  newCardRequest,
  newLoginRequest,
  newPasskeyLoginRequest,
  newPasswordRequest,
  openUserKey,
  passkeyIdBytes,
  passkeyRequest,
  passkeysFor,
  type Server,
  type SignInRequest,
  type SymmetricKey,
  type SyncData,
  searchLogins,
  serversFor,
  symmetricKey,
  type Tokens,
  toBase64,
  totpRequest,
  UriMatch,
  uriMatches,
  type Vault,
  type VaultCard,
  type VaultLogin,
  type VaultPasskey,
} from "@app/bitwarden";
import { type OtpSetup, otpCode, parseOtp } from "@app/otp";
import { type AssertionJSON, assertion, fromBase64Url, toBase64Url, uuidText } from "@app/webauthn";
import { cardBrand } from "../../cards/number.ts";
import { sameSetup } from "../../codes/setup.ts";
import { t } from "../../i18n.ts";
import { asksFor, opensNow, type UserCheck } from "../../user-check.ts";
import { siteUrl } from "../registry.ts";
import type {
  Account,
  AccountStatus,
  Card,
  CardChange,
  CardFieldChange,
  CardItem,
  CardSaving,
  Cards,
  CodeLogin,
  Credential,
  LoginItem,
  LoginSaving,
  LoginSearch,
  Logins,
  LoginToSave,
  NewPasskey,
  OneTimeCodeItem,
  OneTimeCodes,
  PasskeyItem,
  PasskeySaving,
  PasskeySignIn,
  Passkeys,
  PasswordUnlock,
  SaveChange,
  TouchIdUnlock,
} from "../types.ts";
import { serverSites } from "./sites.ts";

export const BITWARDEN_PROVIDER = "bitwarden";

/** What's kept on disk for a Bitwarden account. Nothing in it opens the vault without the master password. */
export interface BitwardenRecord {
  server: Server;
  email: string;
  kdf: KdfConfig;
  /** The user key, wrapped with the master password's key. */
  protectedUserKey: string;
  /** Null once Bitwarden signed this browser out: the email and server stay, to sign in again. */
  tokens: Tokens | null;
  /** The vault as /sync gave it, encrypted. */
  vault: SyncData | null;
  syncedAt: number;
  /** Touch ID is on: the user key again, wrapped with the key the companion app keeps. */
  touchId?: TouchIdCopy;
}

export interface TouchIdCopy {
  /** The user key (its two halves together), encrypted with the companion's key. */
  wrapped: string;
  /**
   * SHA-256 of the user key: tells whether the copy still opens this account. A user key replaced
   * (Bitwarden's key rotation, or signing in to another account) makes Touch ID turn itself off.
   */
  check: string;
  /** The Mac's password opens it too: the user chose that. */
  macPassword?: true;
}

/** What the companion app does for Touch ID (see Companion). */
export interface TouchIdKeeper {
  /** Whether it can keep and give keys now: installed, and set up. */
  ready(): Promise<boolean>;
  /** How the Mac checks it's the user now. */
  check(): Promise<UserCheck | undefined>;
  /** Asks for Touch ID, or with `macPassword` for either, then keeps `key` (base64) for `account`. */
  keep(account: string, key: string, macPassword: boolean): Promise<void>;
  /** Has macOS check it's the user, then gives the key kept for `account`. */
  read(account: string): Promise<string>;
  forget(account: string): Promise<void>;
}

/** The companion's errors after which its key is gone (see Companion.unlockKey). */
const KEY_GONE = ["no-unlock-key", "touch-id-changed"];

/** What tells two copies of a vault apart: each item and when it last changed. */
function revisions(data: SyncData | null): string {
  return (data?.ciphers ?? []).map((c) => `${c.id}@${c.revisionDate}`).join(",");
}

/** The unlocked user key, kept in memory only, and when the vault was last used. */
export interface UnlockedKey {
  key: string;
  lastUsed: number;
}

export interface BitwardenStore {
  load(): Promise<BitwardenRecord | undefined>;
  save(record: BitwardenRecord): Promise<void>;
  loadKey(): Promise<UnlockedKey | undefined>;
  saveKey(key: UnlockedKey): Promise<void>;
  clearKey(): Promise<void>;
  /** Forgets the account here: signs out (removing it). */
  clear(): Promise<void>;
}

export interface BitwardenDeps {
  store: BitwardenStore;
  client(server: Server): Promise<BitwardenClient>;
  /** The account's "lock after" setting, in minutes (0: never while the browser runs). */
  lockAfterMinutes(): Promise<number>;
  argon2?: Parameters<typeof masterKey>[3];
  now?: () => number;
  /** Opens a page in a new tab (the web vault). */
  openTab?: (url: string) => Promise<void>;
  /** The companion app, on a Mac: Touch ID instead of the master password. */
  touchId?: TouchIdKeeper;
}

/** What a sign-in step asks next, if anything. */
export type SignInStep =
  | { status: "signed-in" }
  | { status: "two-factor"; providers: number[]; email?: string }
  | { status: "new-device" };

/**
 * Vaults this old are synced when next used (a menu opening, say), in the background: what's there
 * is shown at once, and again if the sync brought changes. A login just added in Bitwarden's own
 * apps shows up the next time the user looks, about.
 */
const SYNC_AFTER_MS = 60_000;
/** The last-used time is written at most this often. */
const TOUCH_EVERY_MS = 30_000;

export class BitwardenAccount implements Account {
  readonly provider = BITWARDEN_PROVIDER;
  readonly label = "Bitwarden";
  readonly logins: Logins & { readonly saving: LoginSaving; readonly search: LoginSearch } = {
    forPage: (page) => this.#logins(page),
    get: async (page, id) => (await this.#logins(page)).find((login) => login.id === id),
    credential: (page, id) => this.#credential(page, id),
    onChanged: (listener) => listen(this.#loginListeners, listener),
    // Bitwarden saves whatever it's sent: the extension asks first, on the page
    saving: {
      asksFirst: false,
      change: (login) => this.#saveChange(login),
      save: async (login) => ({ status: "saved", username: await this.#save(login, true), confirmed: true }),
    },
    // the vault is readable while unlocked: any text, logins saved without a site included
    search: {
      matches: "text",
      find: async (text) => searchLogins(await this.#vault(), text).map(foundLogin),
      credential: (id) => this.#foundCredential(id),
    },
  };
  readonly oneTimeCodes: OneTimeCodes = {
    forPage: (url) => this.#oneTimeCodes(url),
    code: (url, id) => this.#oneTimeCode(url, id),
    onChanged: (listener) => listen(this.#codeListeners, listener),
    adding: {
      kind: "direct",
      logins: async (page, setup) =>
        (await this.#matching(page)).map((login) => ({
          ...loginItem(login, page),
          code: codeState(login, setup),
          ...(login.reprompt ? { reprompt: true as const } : {}),
        })),
      add: (page, code) => this.#addCode(page, code, true),
    },
  };
  readonly cards: Cards & { readonly saving: CardSaving } = {
    list: async () => (await this.#vault()).cards.map(cardItem),
    get: (id) => this.#card(id),
    // the stored vault says which items are cards without decrypting anything
    anySaved: async () =>
      (this.#record?.vault?.ciphers ?? []).some((c) => c.type === CipherType.Card && !c.deletedDate),
    onChanged: (listener) => listen(this.#cardListeners, listener),
    saving: {
      change: async (card) => cardChange(this.#savedCard(await this.#vault(), card), card),
      save: (card) => this.#saveCard(card, true),
    },
  };
  readonly passkeys: Passkeys & { readonly saving: PasskeySaving } = {
    aaguid: BITWARDEN_AAGUID,
    forSite: async (rpId) => passkeysFor(await this.#vault(), rpId).flatMap(passkeyItem),
    // the stored vault says which items hold a passkey without decrypting anything
    anySaved: async () => countPasskeys(this.#record?.vault?.ciphers ?? []) > 0,
    signIn: (id, request) => this.#signInWithPasskey(id, request, true),
    onChanged: (listener) => listen(this.#passkeyListeners, listener),
    saving: {
      saved: async (ids) => {
        const wanted = new Set(ids);
        return (await this.#vault()).logins.some((login) => {
          const bytes = login.passkey && passkeyIdBytes(login.passkey.credentialId);
          return bytes !== undefined && wanted.has(toBase64Url(bytes));
        });
      },
      save: (passkey) => this.#savePasskey(passkey, true),
    },
  };
  readonly unlock: PasswordUnlock = {
    kind: "password",
    unlock: (password) => this.#unlock(password),
    check: (password) => this.#checkPassword(password),
    touchId: {
      isOn: () => Boolean(this.#record?.touchId),
      takesMacPassword: () => this.#record?.touchId?.macPassword === true,
      asksFor: async () => asksFor(await this.deps.touchId?.check()),
      ready: async () => {
        const copy = this.#record?.touchId;
        const keeper = this.deps.touchId;
        if (!copy || !keeper || !(await keeper.ready())) return false;
        return opensNow(await keeper.check(), copy.macPassword === true);
      },
      turnOn: (macPassword = false) => this.#inTurn(() => this.#turnOnTouchId(macPassword)),
      turnOff: () => this.#inTurn(() => this.#turnOffTouchId()),
      unlock: () => this.#unlockWithTouchId(),
      check: () => this.#checkTouchId(),
    } satisfies TouchIdUnlock,
  };
  // not read from storage yet: "offline" until connect() has (accounts.connect() covers it)
  #status: AccountStatus = { state: "offline" };
  #connecting: Promise<void> | undefined;
  #record: BitwardenRecord | undefined;
  #open: { vault: Vault; lastUsed: number; touched: number } | undefined;
  /** Counts the locks: one that comes while the vault is being opened wins. */
  #locks = 0;
  #syncing: Promise<void> | undefined;
  #refreshing: Promise<Tokens> | undefined;
  readonly #listeners = new Set<(status: AccountStatus) => void>();
  readonly #codeListeners = new Set<() => void>();
  readonly #loginListeners = new Set<() => void>();
  readonly #cardListeners = new Set<() => void>();
  readonly #passkeyListeners = new Set<() => void>();

  constructor(
    readonly id: string,
    private readonly deps: BitwardenDeps,
  ) {}

  get detail(): string | undefined {
    return this.#record?.email;
  }

  get sites(): string[] | undefined {
    return this.#record ? serverSites(this.#record.server) : undefined;
  }

  /** The server it signs in to, to sign in there again. */
  async server(): Promise<Server | undefined> {
    return (this.#record ?? (await this.deps.store.load()))?.server;
  }

  get status(): AccountStatus {
    return this.#status;
  }

  get isUnlocked(): boolean {
    return this.#status.state === "unlocked";
  }

  onChange(listener: (status: AccountStatus) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Reads what's stored; reopens the vault if this browser session unlocked it (a new worker). */
  connect(): Promise<void> {
    this.#connecting ??= this.#connect().finally(() => {
      this.#connecting = undefined;
    });
    return this.#connecting;
  }

  async #connect(): Promise<void> {
    if (this.#open) return;
    const locks = this.#locks;
    this.#record = await this.deps.store.load();
    if (!this.#record?.tokens) {
      this.#set({ state: "needs-setup", ...(this.#record ? { error: t("error_signed_out") } : {}) });
      return;
    }
    const saved = await this.deps.store.loadKey();
    if (saved && !(await this.#idle(saved.lastUsed))) {
      await this.#openVault(symmetricKey(fromBase64(saved.key)), saved.lastUsed, locks);
      return;
    }
    if (saved) await this.deps.store.clearKey();
    this.#set({ state: "locked" });
  }

  /**
   * Signs in (again): Bitwarden may ask for a two-step code or, for a new device, an emailed one;
   * the caller asks the user and calls again with the same request plus the code.
   */
  async signIn(request: SignInRequest & { server: Server }): Promise<SignInStep> {
    const client = await this.deps.client(request.server);
    const result = await client.signIn(request);
    if (result.status !== "signed-in") return result;
    const { account } = result;
    const user = await openUserKey(account.protectedUserKey, account.masterKey);
    // signed out by Bitwarden and in again: Touch ID stays on if its copy still opens the account
    const touchId = this.#record?.touchId;
    const keepTouchId = touchId !== undefined && touchId.check === (await keyCheck(user));
    if (touchId && !keepTouchId) void this.deps.touchId?.forget(this.id).catch(() => {});
    const record: BitwardenRecord = {
      server: request.server,
      email: request.email.trim().toLowerCase(),
      kdf: account.kdf,
      protectedUserKey: account.protectedUserKey,
      tokens: account.tokens,
      vault: null,
      syncedAt: 0,
      ...(keepTouchId ? { touchId } : {}),
    };
    this.#record = record;
    await this.deps.store.save(record);
    await this.#openVault(user, this.#now());
    await this.sync();
    return { status: "signed-in" };
  }

  /** Asks Bitwarden to email a two-step code, for accounts that use email codes. */
  async sendEmailCode(request: { server: Server; email: string; password: string }): Promise<void> {
    const client = await this.deps.client(request.server);
    await client.sendEmailCode(request.email, request.password, await client.prelogin(request.email));
  }

  lock(): void {
    this.#locks++;
    this.#open = undefined;
    void this.deps.store.clearKey().catch(() => {});
    if (this.#record?.tokens) this.#set({ state: "locked" });
  }

  /** Locks if unused for longer than the account's setting allows. */
  async lockIfIdle(): Promise<void> {
    if (this.#open && (await this.#idle(this.#open.lastUsed))) this.lock();
  }

  /** Signs out here: the tokens, keys and vault are forgotten, and so is the companion's key. */
  async remove(): Promise<void> {
    const touchId = this.#record?.touchId;
    this.#open = undefined;
    this.#record = undefined;
    await this.deps.store.clear();
    if (touchId) await this.deps.touchId?.forget(this.id).catch(() => {});
    this.#set({ state: "needs-setup" });
  }

  /** Downloads the vault again, at most one sync at a time. Failing to reach Bitwarden keeps the copy. */
  sync(): Promise<void> {
    this.#syncing ??= (async () => {
      try {
        const data = await this.#authorized((token) => this.#client().then((client) => client.sync(token)));
        await this.#keep(data);
      } catch (error) {
        if (!(error instanceof BitwardenError) || error.code === "unauthorized") throw error;
      } finally {
        this.#syncing = undefined;
      }
    })();
    return this.#syncing;
  }

  async #logins(page: URL): Promise<LoginItem[]> {
    return (await this.#matching(page)).map((login) => loginItem(login, page));
  }

  /** Only for a login saved for this page: a login is never filled into a site it isn't for. */
  async #credential(page: URL, id: string): Promise<Credential | undefined> {
    const login = (await this.#matching(page)).find((l) => l.id === id);
    if (!login) return undefined;
    if (login.reprompt) throw new Error(t("error_login_reprompt"));
    return { username: login.username, password: login.password };
  }

  /** A found login's password, by id: the user chose it in the popup, knowing the site it's for. */
  async #foundCredential(id: string): Promise<Credential | undefined> {
    const login = (await this.#vault()).logins.find((l) => l.id === id);
    if (!login) return undefined;
    if (login.reprompt) throw new Error(t("error_login_reprompt"));
    return { username: login.username, password: login.password };
  }

  async #card(id: string): Promise<Card | undefined> {
    const card = (await this.#vault()).cards.find((c) => c.id === id);
    if (!card) return undefined;
    if (card.reprompt) throw new Error(t("error_card_reprompt"));
    return {
      holder: card.holder,
      number: card.number,
      code: card.code,
      ...(card.expiry ? { expiry: card.expiry } : {}),
    };
  }

  async #oneTimeCodes(url: URL): Promise<OneTimeCodeItem[]> {
    return (await this.#matching(url))
      .filter((login) => login.totp && parseOtp(login.totp))
      .map(({ id, username }) => ({ id, username, domain: url.hostname }));
  }

  async #oneTimeCode(url: URL, id: string): Promise<string | undefined> {
    const login = (await this.#matching(url)).find((l) => l.id === id);
    const setup = login?.totp ? parseOtp(login.totp) : undefined;
    if (!setup) throw new Error(t("error_code_gone"));
    if (login?.reprompt) throw new Error(t("error_login_reprompt"));
    return (await otpCode(setup, this.#now())).code;
  }

  /** Saves an authenticator setup in a login of the page's, or in a new one that holds only that. */
  async #addCode(
    page: URL,
    code: { uri: string; id?: string; username: string; replace: boolean },
    retry: boolean,
  ): Promise<void> {
    const setup = parseOtp(code.uri);
    if (!setup) throw new Error(t("error_code_gone"));
    const vault = await this.#vault();
    const login = code.id === undefined ? undefined : loginsFor(vault, page).find((l) => l.id === code.id);
    const cipher = login && this.#record?.vault?.ciphers.find((c) => c.id === login.id);
    if (code.id !== undefined && (!login || !cipher)) throw new Error(t("error_login_gone"));
    if (login?.reprompt) throw new Error(t("error_login_reprompt"));
    const state = login ? codeState(login, setup) : "none";
    if (state === "same") return;
    // added elsewhere since the user chose: theirs to replace, knowing so
    if (state === "other" && !code.replace) throw new Error(t("error_login_has_code"));
    const request = cipher
      ? await totpRequest(cipher, code.uri, vault.keys)
      : await newLoginRequest(
          { name: page.hostname, username: code.username, uri: page.origin, totp: code.uri },
          vault.keys,
        );
    if (!(await this.#write(cipher?.id, request, retry))) await this.#addCode(page, code, false);
  }

  async #saveChange(login: LoginToSave): Promise<SaveChange> {
    const existing = this.#existing(await this.#vault(), login);
    if (!existing) return { kind: "new" };
    return { kind: existing.password === login.password ? "unchanged" : "update", username: existing.username };
  }

  /** The login a save for `login` changes: the site's with that username (in any case). */
  #existing(vault: Vault, login: { hostname: string; username: string }): VaultLogin | undefined {
    const lower = login.username.toLowerCase();
    return loginsFor(vault, siteUrl(login.hostname)).find((l) => l.username.toLowerCase() === lower);
  }

  /** Its server's web vault: where a login for it is saved. */
  async signInSite(): Promise<URL | undefined> {
    const server = await this.server();
    return server === undefined ? undefined : new URL(serversFor(server).vault);
  }

  /** The web vault of the account's server, searching for the page's site (its `search` parameter). */
  async openApp(url?: string): Promise<void> {
    const record = this.#record ?? (await this.deps.store.load());
    const vault = serversFor(record?.server ?? "us").vault;
    const site = url ? new URL(url).hostname.replace(/^www\./, "") : "";
    await this.deps.openTab?.(`${vault}/#/vault${site ? `?search=${encodeURIComponent(site)}` : ""}`);
  }

  /**
   * Saves a login for a site: a new password for the login with that username, else a new login
   * (in the personal vault). Returns its username as saved.
   */
  async #save(login: LoginToSave, retry: boolean): Promise<string> {
    const vault = await this.#vault();
    const page = siteUrl(login.hostname);
    const existing = this.#existing(vault, login);
    const username = existing?.username ?? login.username;
    if (existing?.password === login.password) return username;
    const cipher = existing && this.#record?.vault?.ciphers.find((c) => c.id === existing.id);
    let request: CipherRequest;
    if (cipher) request = await newPasswordRequest(cipher, login.password, vault.keys);
    else {
      const fields = { name: login.hostname, username: login.username, password: login.password, uri: page.origin };
      request = await newLoginRequest(fields, vault.keys);
    }
    if (!(await this.#write(cipher?.id, request, retry))) return this.#save(login, false);
    return username;
  }

  /**
   * The saved card with `card`'s number, if any (numbers compared by their digits): of several,
   * the one changed last.
   */
  #savedCard(vault: Vault, card: Card): VaultCard | undefined {
    const digits = card.number.replace(/\D/g, "");
    const same = vault.cards.filter((saved) => saved.number.replace(/\D/g, "") === digits);
    return same.sort((a, b) => b.revisionDate.localeCompare(a.revisionDate))[0];
  }

  /** Saves a card: a new one, or the one saved with its number, updated. */
  async #saveCard(card: Card, retry: boolean): Promise<void> {
    const vault = await this.#vault();
    const saved = this.#savedCard(vault, card);
    if (cardChange(saved, card).kind === "unchanged") return;
    const fields = mergedCard(saved, card);
    const cipher = saved && this.#record?.vault?.ciphers.find((c) => c.id === saved.id);
    const request = cipher
      ? await cardUpdateRequest(cipher, fields, vault.keys)
      : await newCardRequest(fields.brand || t("card"), fields, vault.keys);
    if (!(await this.#write(cipher?.id, request, retry))) await this.#saveCard(card, false);
  }

  /**
   * Sends a new item (no `id`) or a changed one, and keeps what Bitwarden saved. False when it was
   * changed elsewhere since the last sync and `retry` allows another go: synced, the caller works
   * out the change again on what's saved now.
   */
  async #write(id: string | undefined, request: CipherRequest, retry: boolean): Promise<boolean> {
    // no vault yet when the sync after signing in failed
    if (!this.#record?.vault) await this.sync();
    const userId = this.#record?.vault?.profile.id;
    let saved: CipherData;
    try {
      saved = await this.#authorized(async (token) => {
        const client = await this.#client();
        return id ? client.updateCipher(token, userId, id, request) : client.createCipher(token, userId, request);
      });
    } catch (error) {
      if (retry && error instanceof BitwardenError && error.code === "out-of-date") {
        await this.sync();
        return false;
      }
      throw error;
    }
    const data = this.#record?.vault;
    if (!data) await this.sync();
    else await this.#keep({ ...data, ciphers: [...data.ciphers.filter((c) => c.id !== saved.id), saved] });
    return true;
  }

  /**
   * Signs in with the passkey of login `id`, for the site the request is for only. A passkey
   * whose counter moved on (one imported from elsewhere) is saved with the next count first, as
   * Bitwarden's apps do: a count that goes back looks like a copied key to some sites.
   */
  async #signInWithPasskey(id: string, request: PasskeySignIn, retry: boolean): Promise<AssertionJSON> {
    const vault = await this.#vault();
    const login = passkeysFor(vault, request.rpId).find((l) => l.id === id);
    const passkey = login?.passkey;
    const credentialId = passkey && passkeyIdBytes(passkey.credentialId);
    if (!login || !passkey || !credentialId) throw new Error(t("error_passkey_gone"));
    if (login.reprompt) throw new Error(t("error_login_reprompt"));
    let counter = passkey.counter;
    if (counter > 0) {
      counter++;
      const cipher = this.#record?.vault?.ciphers.find((c) => c.id === login.id);
      if (!cipher) throw new Error(t("error_passkey_gone"));
      const written = await this.#write(
        cipher.id,
        await passkeyRequest(cipher, { ...passkey, counter }, vault.keys),
        retry,
      );
      if (!written) return this.#signInWithPasskey(id, request, false);
    }
    return assertion({
      rpId: request.rpId,
      challenge: request.challenge,
      from: request.from,
      credentialId,
      ...(passkey.userHandle ? { userHandle: fromBase64Url(passkey.userHandle) } : {}),
      privateKey: fromBase64Url(passkey.keyValue),
      counter,
      userVerified: request.userVerified,
      // kept in Bitwarden's vault, on every device signed in to it
      synced: true,
    });
  }

  /**
   * Saves a new passkey: to the site's login with that username if it has none yet, else as a
   * new login of its own, holding only the passkey.
   */
  async #savePasskey(passkey: NewPasskey, retry: boolean): Promise<void> {
    const vault = await this.#vault();
    const id = fromBase64Url(passkey.credentialId);
    const saved: VaultPasskey = {
      credentialId: id.length === 16 ? uuidText(id) : `b64.${passkey.credentialId}`,
      keyValue: passkey.privateKey,
      rpId: passkey.rpId,
      userHandle: passkey.userHandle,
      ...(passkey.userName ? { userName: passkey.userName } : {}),
      ...(passkey.userDisplayName ? { userDisplayName: passkey.userDisplayName } : {}),
      ...(passkey.rpName ? { rpName: passkey.rpName } : {}),
      counter: 0,
      discoverable: true,
      creationDate: new Date(this.#now()).toISOString(),
    };
    const hostname = new URL(passkey.origin).hostname;
    const existing = this.#existing(vault, { hostname, username: passkey.userName });
    const cipher = existing && !existing.passkey && this.#record?.vault?.ciphers.find((c) => c.id === existing.id);
    const request = cipher
      ? await passkeyRequest(cipher, saved, vault.keys)
      : await newPasskeyLoginRequest(
          { name: passkey.rpName || hostname, username: passkey.userName, uri: passkey.origin, passkey: saved },
          vault.keys,
        );
    if (!(await this.#write(cipher ? cipher.id : undefined, request, retry))) await this.#savePasskey(passkey, false);
  }

  /** The master password, checked while unlocked: it must open the key the vault is open with. */
  async #checkPassword(password: string): Promise<void> {
    const open = this.#open;
    const record = this.#record;
    if (!open || !record || !this.isUnlocked) throw new Error(t("error_bitwarden_locked"));
    const user = await this.#openUserKey(password, record).catch(() => undefined);
    if (!user || (await keyCheck(user)) !== (await keyCheck(open.vault.keys.user))) {
      throw new Error(t("error_wrong_master_password"));
    }
  }

  /** Touch ID, while unlocked: the companion's key must open the copy of the key the vault is open with. */
  async #checkTouchId(): Promise<void> {
    const open = this.#open;
    const copy = this.#record?.touchId;
    const keeper = this.deps.touchId;
    if (!open || !this.isUnlocked) throw new Error(t("error_bitwarden_locked"));
    if (!keeper || !copy) throw new Error(t("error_touch_id_off"));
    const key = await keeper.read(this.id);
    const user = await decrypt(copy.wrapped, symmetricKey(fromBase64(key)))
      .then(symmetricKey)
      .catch(() => undefined);
    if (!user || (await keyCheck(user)) !== (await keyCheck(open.vault.keys.user))) {
      throw new Error(t("error_touch_id_turned_off"));
    }
  }

  async #unlock(password: string): Promise<void> {
    const record = this.#record ?? (await this.deps.store.load());
    if (!record?.tokens) throw new Error(t("error_sign_in_first"));
    this.#record = record;
    let user: SymmetricKey;
    try {
      user = await this.#openUserKey(password, record);
    } catch {
      // the master password, or its settings, may have changed elsewhere: check with Bitwarden
      if (!(await this.#refreshKeys().catch(() => false))) throw new Error(t("error_wrong_master_password"));
      user = await this.#openUserKey(password, this.#record).catch(() => {
        throw new Error(t("error_wrong_master_password"));
      });
    }
    await this.#openVault(user, this.#now());
    void this.sync().catch(() => {});
  }

  /** Turning Touch ID on waits for Touch ID: one flipped back meanwhile goes after it, not before. */
  #touchIdTurns: Promise<unknown> = Promise.resolve();

  #inTurn(change: () => Promise<void>): Promise<void> {
    const next = this.#touchIdTurns.catch(() => {}).then(change);
    this.#touchIdTurns = next;
    return next;
  }

  async #turnOnTouchId(macPassword: boolean): Promise<void> {
    const keeper = this.deps.touchId;
    if (!keeper) throw new Error(t("error_touch_id_needs_app"));
    const open = this.#open;
    if (!open || !this.isUnlocked || !this.#record) throw new Error(t("error_unlock_bitwarden_first"));
    // the copy first, so nothing is kept in the keychain that it couldn't be made for
    const key = crypto.getRandomValues(new Uint8Array(64));
    const user = open.vault.keys.user;
    const touchId: TouchIdCopy = {
      wrapped: await encrypt(new Uint8Array([...user.enc, ...user.mac]), symmetricKey(key)),
      check: await keyCheck(user),
      ...(macPassword ? { macPassword: true as const } : {}),
    };
    await keeper.keep(this.id, toBase64(key), macPassword);
    // read again: a sync may have saved the record while Touch ID waited, or the account was
    // removed (or signed in to another one); the app's key goes then, not left behind
    const record = this.#record;
    try {
      if (!record?.tokens || touchId.check !== (await keyCheck(this.#open?.vault.keys.user ?? user))) {
        throw new Error(t("error_bitwarden_changed"));
      }
      const next = { ...record, touchId };
      await this.deps.store.save(next);
      this.#record = next;
    } catch (error) {
      await keeper.forget(this.id).catch(() => {});
      throw error;
    }
  }

  async #turnOffTouchId(): Promise<void> {
    const record = this.#record ?? (await this.deps.store.load());
    if (record?.touchId) {
      const { touchId: _, ...rest } = record;
      this.#record = rest;
      await this.deps.store.save(rest);
    }
    await this.deps.touchId?.forget(this.id).catch(() => {});
  }

  async #unlockWithTouchId(): Promise<void> {
    const record = this.#record ?? (await this.deps.store.load());
    if (!record?.tokens) throw new Error(t("error_sign_in_first"));
    this.#record = record;
    const keeper = this.deps.touchId;
    const copy = record.touchId;
    if (!keeper || !copy) throw new Error(t("error_touch_id_off"));
    let key: string;
    try {
      key = await keeper.read(this.id);
    } catch (error) {
      if (KEY_GONE.includes((error as { code?: string }).code ?? "")) await this.#turnOffTouchId();
      throw error;
    }
    let user: SymmetricKey | undefined;
    try {
      user = symmetricKey(await decrypt(copy.wrapped, symmetricKey(fromBase64(key))));
    } catch {
      user = undefined;
    }
    if (!user || (await keyCheck(user)) !== copy.check) {
      await this.#turnOffTouchId();
      throw new Error(t("error_touch_id_turned_off"));
    }
    await this.#openVault(user, this.#now());
    void this.sync().catch(() => {});
  }

  async #openUserKey(password: string, record: BitwardenRecord): Promise<SymmetricKey> {
    const key = await masterKey(password, record.email, record.kdf, this.deps.argon2);
    return openUserKey(record.protectedUserKey, key);
  }

  /** Fetches the key settings and wrapped user key again: whether either changed. */
  async #refreshKeys(): Promise<boolean> {
    const record = this.#record;
    if (!record) return false;
    const client = await this.#client();
    const kdf = await client.prelogin(record.email);
    const data = await this.#authorized((token) => client.sync(token));
    const changed = JSON.stringify(kdf) !== JSON.stringify(record.kdf) || data.profile.key !== record.protectedUserKey;
    // what changed while Bitwarden answered (Touch ID turned on, say) stays
    this.#record = {
      ...(this.#record ?? record),
      kdf,
      protectedUserKey: data.profile.key,
      vault: data,
      syncedAt: this.#now(),
    };
    await this.deps.store.save(this.#record);
    return changed;
  }

  /** `locks`: the count when opening began. Locked since, it stays locked. */
  async #openVault(user: SymmetricKey, lastUsed: number, locks = this.#locks): Promise<void> {
    const data = this.#record?.vault;
    const vault = data
      ? await decryptVault(data, user)
      : { keys: { user, organizations: new Map() }, logins: [], cards: [], unreadable: 0 };
    if (locks !== this.#locks) {
      // a lock before the record was read couldn't say so
      if (this.#record?.tokens) this.#set({ state: "locked" });
      return;
    }
    this.#open = { vault, lastUsed, touched: lastUsed };
    await this.deps.store.saveKey({ key: toBase64(new Uint8Array([...user.enc, ...user.mac])), lastUsed });
    if (locks !== this.#locks) return;
    this.#set({ state: "unlocked" });
  }

  /** Keeps a vault Bitwarden sent: on disk as it came, and decrypted while unlocked. */
  async #keep(data: SyncData): Promise<void> {
    const record = this.#record;
    if (!record) return;
    const changed = revisions(record.vault) !== revisions(data);
    // a master password changed elsewhere wraps the same user key anew: unlocking needs the new one
    this.#record = {
      ...record,
      protectedUserKey: data.profile.key || record.protectedUserKey,
      vault: data,
      syncedAt: this.#now(),
    };
    await this.deps.store.save(this.#record);
    if (this.#open && changed) {
      this.#open.vault = await decryptVault(data, this.#open.vault.keys.user);
      for (const listeners of [
        this.#codeListeners,
        this.#loginListeners,
        this.#cardListeners,
        this.#passkeyListeners,
      ]) {
        for (const listener of listeners) listener();
      }
    }
  }

  /** The open vault, as it's used: locks first if it sat unused too long; syncs a stale copy after. */
  async #vault(): Promise<Vault> {
    const open = this.#open;
    if (!open || !this.isUnlocked) throw new Error(t("error_bitwarden_locked"));
    if (await this.#idle(open.lastUsed)) {
      this.lock();
      throw new Error(t("error_bitwarden_locked"));
    }
    // locked meanwhile: the key mustn't be written back
    if (this.#open !== open) throw new Error(t("error_bitwarden_locked"));
    const now = this.#now();
    open.lastUsed = now;
    if (now - open.touched >= TOUCH_EVERY_MS) {
      open.touched = now;
      const user = open.vault.keys.user;
      void this.deps.store
        .saveKey({ key: toBase64(new Uint8Array([...user.enc, ...user.mac])), lastUsed: now })
        .catch(() => {});
    }
    if (now - (this.#record?.syncedAt ?? 0) >= SYNC_AFTER_MS) void this.sync().catch(() => {});
    return open.vault;
  }

  async #matching(page: URL): Promise<VaultLogin[]> {
    return loginsFor(await this.#vault(), page);
  }

  async #idle(lastUsed: number): Promise<boolean> {
    const minutes = await this.deps.lockAfterMinutes();
    return minutes > 0 && this.#now() - lastUsed >= minutes * 60_000;
  }

  #client(): Promise<BitwardenClient> {
    const record = this.#record;
    if (!record) return Promise.reject(new Error(t("error_sign_in_first")));
    return this.deps.client(record.server);
  }

  /** Calls Bitwarden with a fresh access token, refreshing it first, or once more after a 401. */
  async #authorized<T>(call: (accessToken: string) => Promise<T>): Promise<T> {
    const tokens = this.#record?.tokens;
    if (!tokens) throw new BitwardenError(t("error_signed_out"), "unauthorized");
    const access = tokens.expiresAt - this.#now() < 60_000 ? (await this.#refresh()).accessToken : tokens.accessToken;
    try {
      return await call(access);
    } catch (error) {
      if (!(error instanceof BitwardenError) || error.code !== "unauthorized") throw error;
      return call((await this.#refresh()).accessToken);
    }
  }

  #refresh(): Promise<Tokens> {
    this.#refreshing ??= (async () => {
      const record = this.#record;
      if (!record?.tokens) throw new BitwardenError(t("error_signed_out"), "unauthorized");
      try {
        const tokens = await (await this.#client()).refresh(record.tokens.refreshToken);
        this.#record = { ...(this.#record ?? record), tokens };
        await this.deps.store.save(this.#record);
        return tokens;
      } catch (error) {
        if (error instanceof BitwardenError && error.code === "unauthorized") await this.#signedOut();
        throw error;
      }
    })().finally(() => {
      this.#refreshing = undefined;
    });
    return this.#refreshing;
  }

  /** Bitwarden ended the session (signed out elsewhere, password changed): keep only who and where. */
  async #signedOut(): Promise<void> {
    const record = this.#record;
    if (!record) return;
    this.#open = undefined;
    this.#record = { ...record, tokens: null, vault: null, syncedAt: 0 };
    await this.deps.store.save(this.#record);
    await this.deps.store.clearKey();
    this.#set({ state: "needs-setup", error: t("error_signed_out") });
  }

  #now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  #set(status: AccountStatus) {
    this.#status = status;
    for (const listener of this.#listeners) listener(status);
  }
}

function loginItem({ id, username, uris }: VaultLogin, page: URL): LoginItem {
  return {
    id,
    username,
    // the URIs that match this page, by host (a regular expression names none)
    sites: uris
      .filter((uri) => uri.match !== UriMatch.RegularExpression && uriMatches(uri, page))
      .map((uri) => uri.uri),
  };
}

/** Whether the login has `setup` already, or another code (one we can't read counts: it's the user's). */
function codeState({ totp }: VaultLogin, setup: OtpSetup): CodeLogin["code"] {
  if (!totp) return "none";
  const saved = parseOtp(totp);
  return saved && sameSetup(saved, setup) ? "same" : "other";
}

function listen(listeners: Set<() => void>, listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A saved card with what the form typed: the form's value where it has one, else the saved one. */
function mergedCard(saved: VaultCard | undefined, card: Card): CardFields {
  const expiry = card.expiry ?? saved?.expiry;
  return {
    holder: card.holder || saved?.holder || "",
    brand: saved?.brand || cardBrand(card.number.replace(/\D/g, "")) || "",
    number: saved?.number ?? card.number.replace(/\D/g, ""),
    ...(expiry ? { expiry } : {}),
    code: card.code || saved?.code || "",
  };
}

function cardChange(saved: VaultCard | undefined, card: Card): CardChange {
  if (!saved) return { kind: "new" };
  const merged = mergedCard(saved, card);
  const changes: CardFieldChange[] = [];
  if (merged.holder !== saved.holder) {
    changes.push({ part: "holder", ...(saved.holder ? { from: saved.holder } : {}), to: merged.holder });
  }
  const { expiry } = merged;
  if (expiry && (expiry.month !== saved.expiry?.month || expiry.year !== saved.expiry?.year)) {
    changes.push({ part: "expiry", ...(saved.expiry ? { from: saved.expiry } : {}), to: expiry });
  }
  if (merged.code !== saved.code) changes.push({ part: "code" });
  const name = saved.name || saved.brand || t("card");
  return changes.length > 0 ? { kind: "update", name, changes } : { kind: "unchanged", name };
}

/** A found login, with every site it's saved for (a regular expression names none). */
function foundLogin({ id, username, uris }: VaultLogin): LoginItem {
  return { id, username, sites: uris.filter((uri) => uri.match !== UriMatch.RegularExpression).map((uri) => uri.uri) };
}

/** A login's passkey as offered: none for one whose ID can't be read. */
function passkeyItem(login: VaultLogin): PasskeyItem[] {
  const passkey = login.passkey;
  const id = passkey && passkeyIdBytes(passkey.credentialId);
  if (!passkey || !id || login.reprompt) return [];
  return [
    {
      id: login.id,
      credentialId: toBase64Url(id),
      username: passkey.userName || login.username,
      discoverable: passkey.discoverable,
      ...(login.password ? {} : { passwordless: true as const }),
    },
  ];
}

function cardItem({ id, name, brand, number, expiry }: VaultCard): CardItem {
  const digits = number.replace(/\D/g, "");
  const shownBrand = brand || cardBrand(digits);
  return {
    id,
    name,
    ...(shownBrand ? { brand: shownBrand } : {}),
    ...(digits.length >= 4 ? { last4: digits.slice(-4) } : {}),
    ...(expiry ? { expiry } : {}),
  };
}

/** SHA-256 of a user key, base64: whether two keys are the same, without keeping either. */
async function keyCheck(user: SymmetricKey): Promise<string> {
  return toBase64(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array([...user.enc, ...user.mac]))));
}
