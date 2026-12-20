// A second kind of account, for tests only: an in-memory vault that unlocks with a password and
// names logins by id, unlike Apple's. It keeps the registry honest about what an account is.

import { parseOtp } from "@app/otp";
import { assertion, fromBase64Url as fromB64 } from "@app/webauthn";
import type {
  Account,
  AccountStatus,
  Card,
  CardFieldChange,
  CardItem,
  Cards,
  CodeAdding,
  Credential,
  LoginItem,
  LoginSaving,
  LoginSearch,
  Logins,
  LoginToSave,
  NewPasskey,
  OneTimeCodes,
  Passkeys,
  PasswordUnlock,
  SaveChange,
  SaveOutcome,
  Tab,
} from "../../src/accounts/types.ts";
import { sameSetup } from "../../src/codes/setup.ts";

export interface MemoryLogin {
  id: string;
  hostname: string;
  username: string;
  password: string;
  /** Other hostnames it's offered on, as Apple and Bitwarden offer a sibling subdomain's. */
  alsoOfferedOn?: string[];
}

/** Whether a login is offered on `hostname`. */
function offered(login: MemoryLogin, hostname: string): boolean {
  return login.hostname === hostname || (login.alsoOfferedOn?.includes(hostname) ?? false);
}

export interface MemoryCard extends Card {
  id: string;
  name: string;
}

/** A verification code it keeps for a site, with the digits it gives now. */
/** A passkey it keeps: `privateKey` PKCS#8, `credentialId` as sites know it (base64url). */
export interface MemoryPasskey {
  id: string;
  rpId: string;
  credentialId: string;
  username: string;
  userHandle?: string;
  privateKey: Uint8Array<ArrayBuffer>;
  discoverable?: boolean;
  /** Its item has no password (see PasskeyItem.passwordless). */
  passwordless?: boolean;
}

export interface MemoryCode {
  id: string;
  hostname: string;
  username: string;
  digits: string;
  /** Its authenticator setup, if a test adds one. */
  uri?: string;
}

export class MemoryAccount implements Account {
  readonly provider = "memory";
  readonly unlock: PasswordUnlock;
  readonly logins: Logins & { saving: LoginSaving; search: LoginSearch } = {
    forPage: (page) => this.#logins(page),
    get: async (page, id) => (await this.#logins(page)).find((login) => login.id === id),
    credential: (page, id, tab) => this.#credential(page, id, tab),
    saving: {
      asksFirst: false,
      change: (login) => this.#saveChange(login),
      save: (login) => this.#save(login),
    },
    // like Bitwarden's: any text in a username or site
    search: {
      matches: "text",
      find: async (text) => {
        this.#assertUnlocked();
        const query = text.toLowerCase();
        return this.vault
          .filter((l) => l.username.toLowerCase().includes(query) || l.hostname.includes(query))
          .map((l) => ({ id: l.id, username: l.username, sites: [l.hostname] }));
      },
      credential: async (id) => {
        this.#assertUnlocked();
        const login = this.vault.find((l) => l.id === id);
        return login && { username: login.username, password: login.password };
      },
    },
  };
  /** With `cards` given: an account that keeps cards. */
  readonly cards?: Cards;
  /** Once given some (see keepCodes): an authenticator too. */
  oneTimeCodes?: OneTimeCodes;
  /** Once given some (see keepPasskeys): keeps passkeys too. */
  passkeys?: Passkeys;
  /** The passkeys saved to it (see keepPasskeys). */
  readonly savedPasskeys: NewPasskey[] = [];
  readonly saved: { hostname: string; username: string; password: string }[] = [];
  #status: AccountStatus = { state: "locked" };
  #listeners = new Set<(status: AccountStatus) => void>();
  #nextId = 0;

  constructor(
    readonly id: string,
    readonly label: string,
    readonly vault: MemoryLogin[],
    password = "secret",
    cards?: MemoryCard[],
  ) {
    if (cards) {
      this.cards = {
        list: async () => {
          this.#assertUnlocked();
          return cards.map(({ id, name, number }): CardItem => ({ id, name, last4: number.slice(-4) }));
        },
        get: async (id) => {
          this.#assertUnlocked();
          const card = cards.find((c) => c.id === id);
          return card && { holder: card.holder, number: card.number, code: card.code };
        },
        anySaved: async () => cards.length > 0,
        saving: {
          change: async (card) => {
            this.#assertUnlocked();
            const saved = cards.find((c) => c.number === card.number);
            if (!saved) return { kind: "new" };
            const changes: CardFieldChange[] = [];
            if (saved.holder !== card.holder) changes.push({ part: "holder", from: saved.holder, to: card.holder });
            if (saved.code !== card.code) changes.push({ part: "code" });
            return changes.length > 0
              ? { kind: "update", name: saved.name, changes }
              : { kind: "unchanged", name: saved.name };
          },
          save: async (card) => {
            this.#assertUnlocked();
            const saved = cards.find((c) => c.number === card.number);
            if (saved) Object.assign(saved, card);
            else cards.push({ ...card, id: `c${cards.length + 1}`, name: "" });
          },
        },
      };
    }
    this.unlock = {
      kind: "password",
      unlock: async (given) => {
        if (given !== password) throw new Error("wrong password");
        this.#set({ state: "unlocked" });
      },
      check: async (given) => {
        this.#assertUnlocked();
        if (given !== password) throw new Error("wrong password");
      },
    };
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

  async connect(): Promise<void> {}

  lock(): void {
    this.#set({ state: "locked" });
  }

  /** The setups its app was opened with, and for which page (see keepCodes' "in-app"). */
  readonly openedWith: { uri: string; hostname: string }[] = [];

  /** How it takes new codes: saved by us, like Bitwarden, or in its app, like Apple Passwords. */
  #adding(how: CodeAdding["kind"], codes: MemoryCode[]): CodeAdding {
    if (how === "in-app") {
      return {
        kind: "in-app",
        available: async () => true,
        open: async (uri, hostname) => void this.openedWith.push({ uri, hostname }),
        listedAfterUnlock: true,
      };
    }
    const codeOf = (login: { username: string }, hostname: string) =>
      codes.find((code) => code.hostname === hostname && code.username === login.username);
    return {
      kind: "direct",
      logins: async (page, setup) =>
        (await this.#logins(page)).map((login) => {
          const code = codeOf(login, page.hostname);
          const saved = code?.uri ? parseOtp(code.uri) : undefined;
          return { ...login, code: !code ? "none" : saved && sameSetup(saved, setup) ? "same" : "other" };
        }),
      add: async (page, { uri, id, username, replace }) => {
        this.#assertUnlocked();
        let login = this.vault.find((l) => l.id === id);
        if (id !== undefined && !login) throw new Error("no such login");
        if (!login) {
          login = { id: `new-${this.#nextId++}`, hostname: page.hostname, username, password: "" };
          this.vault.push(login);
        }
        const code = codeOf(login, page.hostname);
        if (code && !replace) throw new Error("has a code");
        if (code) code.uri = uri;
        else codes.push({ id: `k-${login.id}`, hostname: page.hostname, username: login.username, digits: "", uri });
      },
    };
  }

  /** Makes it an authenticator with these codes, which takes new ones as `adding` says (default: not at all). */
  keepCodes(codes: MemoryCode[], adding?: CodeAdding["kind"]): this {
    const forSite = (url: URL) => codes.filter((code) => code.hostname === url.hostname);
    this.oneTimeCodes = {
      forPage: async (url) => {
        this.#assertUnlocked();
        return forSite(url).map(({ id, username, hostname }) => ({ id, username, domain: hostname }));
      },
      code: async (url, id) => {
        this.#assertUnlocked();
        return forSite(url).find((code) => code.id === id)?.digits;
      },
      onChanged: () => () => {},
      ...(adding ? { adding: this.#adding(adding, codes) } : {}),
    };
    return this;
  }

  /** Makes it keep passkeys, these to begin with; new ones land in savedPasskeys (and in `passkeys`). */
  keepPasskeys(passkeys: MemoryPasskey[]): this {
    const listeners = new Set<() => void>();
    this.passkeys = {
      aaguid: "00000000-0000-0000-0000-000000000000",
      forSite: async (rpId) => {
        this.#assertUnlocked();
        return passkeys
          .filter((p) => p.rpId === rpId)
          .map((p) => ({
            id: p.id,
            credentialId: p.credentialId,
            username: p.username,
            discoverable: p.discoverable ?? true,
            ...(p.passwordless ? { passwordless: true as const } : {}),
          }));
      },
      anySaved: async () => passkeys.length > 0,
      signIn: async (id, request) => {
        this.#assertUnlocked();
        const passkey = passkeys.find((p) => p.id === id);
        if (!passkey) throw new Error("no such passkey");
        return assertion({
          ...request,
          credentialId: fromB64(passkey.credentialId),
          ...(passkey.userHandle ? { userHandle: fromB64(passkey.userHandle) } : {}),
          privateKey: passkey.privateKey,
          counter: 0,
          synced: true,
        });
      },
      onChanged: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      saving: {
        saved: async (ids) => {
          this.#assertUnlocked();
          return passkeys.some((p) => ids.includes(p.credentialId));
        },
        save: async (passkey) => {
          this.#assertUnlocked();
          this.savedPasskeys.push(passkey);
          passkeys.push({
            id: `p${passkeys.length + 1}`,
            rpId: passkey.rpId,
            credentialId: passkey.credentialId,
            username: passkey.userName,
            userHandle: passkey.userHandle,
            privateKey: fromB64(passkey.privateKey),
          });
          for (const listener of listeners) listener();
        },
      },
    };
    return this;
  }

  /** As if it were in `state` (not set up in this browser, say). */
  setState(state: AccountStatus["state"]): void {
    this.#set({ state } as AccountStatus);
  }

  /** As if it couldn't be used in this browser (Apple's helper blocked, say). */
  makeUnavailable(): void {
    this.#set({ state: "unavailable" });
  }

  remove?: () => Promise<void>;

  async #logins({ hostname }: URL): Promise<LoginItem[]> {
    this.#assertUnlocked();
    return this.vault
      .filter((l) => offered(l, hostname))
      .map((l) => ({ id: l.id, username: l.username, sites: [l.hostname] }));
  }

  async #credential({ hostname }: URL, id: string, _tab: Tab): Promise<Credential | undefined> {
    this.#assertUnlocked();
    const login = this.vault.find((l) => offered(l, hostname) && l.id === id);
    return login && { username: login.username, password: login.password };
  }

  async #saveChange(login: LoginToSave): Promise<SaveChange> {
    this.#assertUnlocked();
    const existing = this.#existing(login);
    if (!existing) return { kind: "new" };
    return { kind: existing.password === login.password ? "unchanged" : "update", username: existing.username };
  }

  async #save(login: LoginToSave): Promise<SaveOutcome> {
    this.#assertUnlocked();
    this.saved.push(login);
    const existing = this.#existing(login);
    if (existing) existing.password = login.password;
    else this.vault.push({ id: `new-${this.#nextId++}`, ...login });
    return { status: "saved", username: existing?.username ?? login.username, confirmed: true };
  }

  #existing({ hostname, username }: LoginToSave): MemoryLogin | undefined {
    return this.vault.find((l) => l.hostname === hostname && l.username === username);
  }

  #assertUnlocked() {
    if (!this.isUnlocked) throw new Error("locked");
  }

  #set(status: AccountStatus) {
    this.#status = status;
    for (const listener of this.#listeners) listener(status);
  }
}
