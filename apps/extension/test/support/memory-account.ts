// A second kind of account, for tests only: an in-memory vault that unlocks with a password and
// names logins by id, unlike Apple's. It keeps the registry honest about what an account is.

import type {
  Account,
  AccountStatus,
  Capabilities,
  Credential,
  LoginItem,
  LoginToSave,
  OneTimeCodeItem,
  PasswordUnlock,
  SaveChange,
  SaveOutcome,
  Tab,
} from "../../src/accounts/types.ts";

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

export class MemoryAccount implements Account {
  readonly provider = "memory";
  readonly capabilities: Capabilities = {
    oneTimeCodes: false,
    savePasswords: true,
    openApp: false,
    asksBeforeSaving: false,
  };
  readonly unlock: PasswordUnlock;
  readonly saved: { hostname: string; username: string; password: string }[] = [];
  #status: AccountStatus = { state: "locked" };
  #listeners = new Set<(status: AccountStatus) => void>();
  #nextId = 0;

  constructor(
    readonly id: string,
    readonly label: string,
    readonly vault: MemoryLogin[],
    password = "secret",
  ) {
    this.unlock = {
      kind: "password",
      unlock: async (given) => {
        if (given !== password) throw new Error("wrong password");
        this.#set({ state: "unlocked" });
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

  onOneTimeCodesChanged(): () => void {
    return () => {};
  }

  async connect(): Promise<void> {}

  lock(): void {
    this.#set({ state: "locked" });
  }

  remove?: () => Promise<void>;

  async logins({ hostname }: URL): Promise<LoginItem[]> {
    this.#assertUnlocked();
    return this.vault
      .filter((l) => offered(l, hostname))
      .map((l) => ({ id: l.id, username: l.username, sites: [l.hostname] }));
  }

  async login(page: URL, id: string): Promise<LoginItem | undefined> {
    return (await this.logins(page)).find((login) => login.id === id);
  }

  async credential({ hostname }: URL, id: string, _tab: Tab): Promise<Credential | undefined> {
    this.#assertUnlocked();
    const login = this.vault.find((l) => offered(l, hostname) && l.id === id);
    return login && { username: login.username, password: login.password };
  }

  async oneTimeCodes(): Promise<OneTimeCodeItem[]> {
    return [];
  }

  async oneTimeCode(): Promise<string | undefined> {
    return undefined;
  }

  async saveChange(login: LoginToSave): Promise<SaveChange> {
    this.#assertUnlocked();
    const existing = this.#existing(login);
    if (!existing) return { kind: "new" };
    return { kind: existing.password === login.password ? "unchanged" : "update", username: existing.username };
  }

  async save(login: LoginToSave): Promise<SaveOutcome> {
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

  async openApp(): Promise<void> {
    throw new Error("no app");
  }

  #assertUnlocked() {
    if (!this.isUnlocked) throw new Error("locked");
  }

  #set(status: AccountStatus) {
    this.#status = status;
    for (const listener of this.#listeners) listener(status);
  }
}
