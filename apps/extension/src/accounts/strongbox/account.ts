// One Strongbox database as an account. Strongbox keeps it: it unlocks it in its own window (its
// password, key file, YubiKey or Touch ID), decides which entries match a site, and locks it when
// its own settings say. The account asks it through the link (link.ts) and keeps nothing: every
// password is asked for when it's filled.

import { otpCode, parseOtp } from "@app/otp";
import type { Credential as Entry } from "@app/strongbox";
import { t } from "../../i18n.ts";
import { siteUrl } from "../registry.ts";
import type {
  Account,
  AccountStatus,
  AppUnlock,
  Credential,
  LoginItem,
  LoginSaving,
  LoginSearch,
  Logins,
  LoginToSave,
  OneTimeCodeItem,
  OneTimeCodes,
  SaveChange,
} from "../types.ts";
import type { StrongboxLink } from "./link.ts";

export const STRONGBOX_PROVIDER = "strongbox";
export const STRONGBOX = "Strongbox";

/** The account's id for a database. */
export function strongboxAccountId(database: string): string {
  return `strongbox-${database}`;
}

export class StrongboxAccount implements Account {
  readonly provider = STRONGBOX_PROVIDER;
  readonly label = STRONGBOX;
  readonly locksOnItsOwn = true as const;
  readonly unlock: AppUnlock = {
    kind: "in-app",
    app: STRONGBOX,
    unlock: () => this.link.unlock(this.database),
  };
  readonly logins: Logins & { readonly saving: LoginSaving; readonly search: LoginSearch } = {
    forPage: async (page) => (await this.#entries(page)).map(loginItem),
    get: async (page, id) => (await this.#entries(page)).map(loginItem).find((login) => login.id === id),
    credential: async (page, id) => credentialOf((await this.#entries(page)).find((entry) => entry.uuid === id)),
    // Strongbox can add entries but not change one: a changed password is the user's to paste there
    saving: {
      asksFirst: false,
      updates: false,
      change: (login) => this.#change(login),
      save: async (login) => {
        const change = await this.#change(login);
        if (change.kind === "update") throw new Error(t("error_strongbox_cant_update"));
        if (change.kind === "new") await this.#create(login);
        return { status: "saved", username: change.kind === "new" ? login.username : change.username, confirmed: true };
      },
    },
    // Strongbox searches the whole database, by any text
    search: {
      matches: "text",
      find: async (text) => {
        this.#lastSearch = text;
        return (await this.#found(text)).map(loginItem);
      },
      // found by the last search: Strongbox can't be asked for one entry by its id
      credential: async (id) => credentialOf((await this.#found(this.#lastSearch)).find((entry) => entry.uuid === id)),
    },
  };
  readonly oneTimeCodes: OneTimeCodes = {
    forPage: async (url) =>
      (await this.#entries(url))
        .filter((entry) => entry.totp && parseOtp(entry.totp))
        .map((entry): OneTimeCodeItem => ({ id: entry.uuid, username: entry.username, domain: url.hostname })),
    code: async (url, id) => {
      const entry = (await this.#entries(url)).find((e) => e.uuid === id);
      const setup = entry?.totp ? parseOtp(entry.totp) : undefined;
      if (!setup) throw new Error(t("error_code_gone"));
      return (await otpCode(setup, Date.now())).code;
    },
    // Strongbox doesn't say when entries change: a list is asked for each time it's shown
    onChanged: () => () => {},
  };
  #lastSearch = "";
  readonly #unwatch: () => void;
  #status: AccountStatus;
  readonly #listeners = new Set<(status: AccountStatus) => void>();

  constructor(
    readonly id: string,
    readonly database: string,
    private readonly link: StrongboxLink,
  ) {
    this.#status = this.#current();
    this.#unwatch = link.onChange(() => {
      const next = this.#current();
      if (next.state === this.#status.state && next.error === this.#status.error) return;
      this.#status = next;
      for (const listener of this.#listeners) listener(next);
    });
  }

  /** The database's name in Strongbox, which tells two Strongbox accounts apart. */
  get detail(): string | undefined {
    return this.link.name(this.database);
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

  async connect(): Promise<void> {
    await this.link.refresh(true);
  }

  refresh(): Promise<void> {
    return this.link.refresh();
  }

  lock(): void {
    void this.link.lock(this.database).catch(() => {});
  }

  /**
   * Forgotten here. Removed by the user, its database is no longer added in this browser (the last
   * one: Strongbox is unlinked here); the others stay.
   */
  async remove(): Promise<void> {
    this.#unwatch();
    if (!this.link.dropping.has(this.id)) await this.link.drop(this.database);
  }

  /** Where it is, from what Strongbox last said. */
  #current(): AccountStatus {
    const problem = this.link.problem;
    if (problem?.kind === "no-host") return { state: "needs-setup", error: problem.message };
    if (problem?.kind === "not-running") return { state: "offline", error: problem.message };
    const db = this.link.database(this.database);
    // still in Strongbox, but it doesn't answer for it: back once AutoFill is on again
    if (!db && this.link.listed.some((listed) => listed.uuid === this.database)) {
      return { state: "offline", error: t("strongbox_autofill_off_database") };
    }
    if (!db) return problem ? { state: "offline", error: problem.message } : { state: "offline" };
    if (!db.locked) return { state: "unlocked" };
    return { state: this.link.isUnlocking(this.database) ? "unlocking" : "locked" };
  }

  /** This database's entries Strongbox matches to the page. */
  async #entries(page: URL): Promise<Entry[]> {
    return (await this.link.credentialsForUrl(page.href)).filter((entry) => entry.databaseId === this.database);
  }

  async #found(text: string): Promise<Entry[]> {
    if (!text.trim()) return [];
    return (await this.link.search(text)).filter((entry) => entry.databaseId === this.database);
  }

  async #change(login: LoginToSave): Promise<SaveChange> {
    const lower = login.username.toLowerCase();
    const saved = (await this.#entries(siteUrl(login.hostname))).find(
      (entry) => entry.username.toLowerCase() === lower,
    );
    if (!saved) return { kind: "new" };
    return { kind: saved.password === login.password ? "unchanged" : "update", username: saved.username };
  }

  #create(login: LoginToSave): Promise<void> {
    return this.link.create({
      databaseId: this.database,
      title: login.hostname,
      username: login.username,
      password: login.password,
      url: siteUrl(login.hostname).href,
    });
  }
}

function loginItem(entry: Entry): LoginItem {
  return { id: entry.uuid, username: entry.username, ...(entry.url ? { sites: [entry.url] } : {}) };
}

function credentialOf(entry: Entry | undefined): Credential | undefined {
  return entry && { username: entry.username, password: entry.password };
}
