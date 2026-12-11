// This browser's link to Strongbox's Mac app, which every Strongbox account (one per database)
// goes through: one client, one status for all, and the unlocks under way. Strongbox locks and
// unlocks its databases by itself (its own timers, its own window), and nothing tells the extension:
// the status is asked again before anything depends on it (refresh), no more than once a second.
//
// See docs/strongbox.md for the protocol and what wasn't tested against the real app.

import {
  type Credential,
  type DatabaseSummary,
  MAX_CREDENTIALS_FOR_URL,
  MAX_SEARCH_RESULTS,
  type StatusResponse,
  type StrongboxClient,
  StrongboxError,
} from "@app/strongbox";
import { t } from "../../i18n.ts";
import { strongboxAccountId } from "./account.ts";

/** What's kept between background workers and browser launches: nothing secret. */
export interface LinkRecord {
  /** The user added Strongbox in this browser (and the companion app linked it). */
  linked: boolean;
  /** Its databases' names, by id, to name the accounts before Strongbox is asked. */
  names: Record<string, string>;
}

export interface LinkStore {
  load(): Promise<LinkRecord | undefined>;
  save(record: LinkRecord): Promise<void>;
}

export interface LinkDeps {
  client: StrongboxClient;
  store: LinkStore;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

/**
 * Why Strongbox can't be asked now. "no-host": this browser can't start Strongbox's host for us
 * (the companion app's link is gone); "not-running": Strongbox isn't open, or its Browser AutoFill
 * is off; "failed": anything else, `message` says.
 */
export type LinkProblem = { kind: "no-host" | "not-running" | "failed"; message: string };

/** Where adding Strongbox is at, as the setup page shows it. */
export interface StrongboxSetup {
  linked: boolean;
  /** Why Strongbox can't be asked now, if it can't (see LinkProblem). */
  problem?: LinkProblem["kind"];
  message?: string;
  /** The databases Strongbox answers for (AutoFill on), with their accounts, once it answered. */
  databases?: { account: string; name: string }[];
}

/** A status younger than this is current enough. */
const FRESH_MS = 1_000;
/** How long Strongbox has to listen once opened. */
const LAUNCH_WAIT_MS = 15_000;
/** How long the user has to finish in Strongbox's unlock window once its own 10 s wait is over. */
const UNLOCK_WAIT_MS = 2 * 60_000;
const POLL_MS = 1_000;
/** Pages of entries asked for one site at most (24 each). */
const MAX_PAGES = 4;

export class StrongboxLink {
  #record: LinkRecord = { linked: false, names: {} };
  #loaded: Promise<void> | undefined;
  #status: StatusResponse | undefined;
  #problem: LinkProblem | undefined;
  #asked = Number.NEGATIVE_INFINITY;
  #refreshing: Promise<void> | undefined;
  /** Databases whose unlock window is up, until the user is done or the wait is over. */
  readonly #unlocking = new Set<string>();
  readonly #listeners = new Set<() => void>();
  readonly #reading = new Map<string, Promise<Credential[]>>();
  /** Accounts being removed because Strongbox no longer lists their database (see syncStrongboxAccounts). */
  readonly dropping = new Set<string>();

  constructor(private readonly deps: LinkDeps) {}

  /** Reads what's kept. Asked before anything else (the accounts' connect does). */
  load(): Promise<void> {
    this.#loaded ??= this.deps.store.load().then((record) => {
      if (record) this.#record = record;
    });
    return this.#loaded;
  }

  get linked(): boolean {
    return this.#record.linked;
  }

  /** The databases Strongbox answers for: those with AutoFill on. Empty until asked. */
  get databases(): DatabaseSummary[] {
    return (this.#status?.databases ?? []).filter((db) => db.autoFillEnabled);
  }

  /** Whether Strongbox has been asked successfully since the worker started. */
  get known(): boolean {
    return this.#status !== undefined;
  }

  get problem(): LinkProblem | undefined {
    return this.#problem;
  }

  name(database: string): string | undefined {
    return this.#status?.databases.find((db) => db.uuid === database)?.nickName ?? this.#record.names[database];
  }

  database(id: string): DatabaseSummary | undefined {
    return this.databases.find((db) => db.uuid === id);
  }

  isUnlocking(database: string): boolean {
    return this.#unlocking.has(database);
  }

  /** Called whenever the status, a problem or an unlock under way changes. */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async setLinked(linked: boolean): Promise<void> {
    await this.load();
    this.#record = { linked, names: linked ? this.#record.names : {} };
    if (!linked) {
      this.#status = undefined;
      this.#problem = undefined;
      this.#unlocking.clear();
    }
    await this.deps.store.save(this.#record);
    if (linked) await this.refresh(true);
    else this.#changed();
  }

  /** Asks Strongbox for its status, unless it was asked less than a second ago (`force`: anyway). */
  refresh(force = false): Promise<void> {
    if (this.#refreshing) return this.#refreshing;
    if (!force && this.#now() - this.#asked < FRESH_MS) return Promise.resolve();
    this.#refreshing = this.#refresh().finally(() => {
      this.#refreshing = undefined;
    });
    return this.#refreshing;
  }

  async #refresh(): Promise<void> {
    await this.load();
    if (!this.#record.linked) return;
    try {
      const status = await this.deps.client.status();
      this.#status = status;
      this.#problem = undefined;
      for (const db of status.databases) {
        if (!db.locked) this.#unlocking.delete(db.uuid);
      }
      await this.#keepNames(status);
    } catch (error) {
      this.#problem = problemOf(error);
      if (this.#problem.kind !== "failed") this.#status = undefined;
    } finally {
      this.#asked = this.#now();
    }
    this.#changed();
  }

  /** Where setup is at, asked of Strongbox now. */
  async setup(): Promise<StrongboxSetup> {
    await this.refresh(true);
    return {
      linked: this.linked,
      ...(this.#problem ? { problem: this.#problem.kind, message: this.#problem.message } : {}),
      ...(this.known
        ? { databases: this.databases.map((db) => ({ account: strongboxAccountId(db.uuid), name: db.nickName })) }
        : {}),
    };
  }

  /** Opens Strongbox if it isn't, and waits for it to answer (or says why it doesn't). */
  async open(): Promise<StrongboxSetup> {
    await this.refresh(true);
    if (this.#problem?.kind === "not-running") await this.#launch();
    return this.setup();
  }

  /**
   * Shows Strongbox's unlock window for `database`, opening Strongbox first if it isn't. Resolves
   * once the window is up; the database stays "unlocking" until the user is done there (asked
   * every second for two minutes after Strongbox's own 10 s wait).
   */
  async unlock(database: string): Promise<void> {
    await this.refresh(true);
    if (this.#problem?.kind === "not-running") await this.#launch(database);
    if (this.#problem) throw new Error(this.#problem.message);
    if (!this.database(database)) throw new Error(t("error_account_not_connected"));
    if (this.#unlocking.has(database)) return;
    this.#unlocking.add(database);
    this.#changed();
    let unlocked = false;
    try {
      unlocked = await this.deps.client.unlock(database);
    } catch (error) {
      this.#unlocking.delete(database);
      this.#changed();
      throw new Error(problemOf(error).message);
    }
    if (unlocked) return this.refresh(true);
    void this.#waitForUnlock(database);
  }

  async #waitForUnlock(database: string): Promise<void> {
    const until = this.#now() + UNLOCK_WAIT_MS;
    while (this.#unlocking.has(database) && this.#now() < until) {
      await this.#wait(POLL_MS);
      await this.refresh(true);
      if (this.#problem?.kind !== undefined && this.#problem.kind !== "failed") break;
    }
    if (this.#unlocking.delete(database)) this.#changed();
  }

  async #launch(database?: string): Promise<void> {
    try {
      await this.deps.client.launch(database);
    } catch (error) {
      this.#problem = problemOf(error);
      this.#changed();
      return;
    }
    const until = this.#now() + LAUNCH_WAIT_MS;
    while (this.#now() < until) {
      await this.#wait(500);
      await this.refresh(true);
      if (this.#problem?.kind !== "not-running") return;
    }
    this.#problem = { kind: "not-running", message: t("strongbox_autofill_off") };
    this.#changed();
  }

  /** Locks the database in Strongbox, as the user asked here. */
  async lock(database: string): Promise<void> {
    this.#unlocking.delete(database);
    try {
      await this.deps.client.lock(database);
    } finally {
      await this.refresh(true);
    }
  }

  /** The entries Strongbox matches to `url`, from its unlocked databases, secrets and all. */
  credentialsForUrl(url: string): Promise<Credential[]> {
    // the accounts of several databases ask at once: one request answers them all
    let reading = this.#reading.get(url);
    if (!reading) {
      reading = this.#credentialsForUrl(url).finally(() => this.#reading.delete(url));
      this.#reading.set(url, reading);
    }
    return reading;
  }

  async #credentialsForUrl(url: string): Promise<Credential[]> {
    const found: Credential[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const { results } = await this.#ask(() =>
        this.deps.client.credentialsForUrl({ url, skip: found.length, take: MAX_CREDENTIALS_FOR_URL }),
      );
      found.push(...results);
      if (results.length < MAX_CREDENTIALS_FOR_URL) break;
    }
    return found;
  }

  /** Entries anywhere in the unlocked databases, by what the user typed. */
  async search(query: string): Promise<Credential[]> {
    const { results } = await this.#ask(() => this.deps.client.search({ query, take: MAX_SEARCH_RESULTS }));
    return results;
  }

  /** Adds an entry; the error Strongbox gives if it couldn't. */
  async create(entry: {
    databaseId: string;
    title: string;
    username: string;
    password: string;
    url: string;
  }): Promise<void> {
    const answer = await this.#ask(() => this.deps.client.createEntry(entry));
    if (answer.error !== undefined || answer.uuid === undefined) {
      throw new Error(answer.error ?? t("error_strongbox_not_saved"));
    }
  }

  /** A request; one Strongbox can't take says why, and the status notes it. */
  async #ask<T>(request: () => Promise<T>): Promise<T> {
    try {
      return await request();
    } catch (error) {
      const problem = problemOf(error);
      if (problem.kind !== "failed") {
        this.#problem = problem;
        this.#status = undefined;
        this.#changed();
      }
      throw new Error(problem.message);
    }
  }

  async #keepNames(status: StatusResponse): Promise<void> {
    const names = Object.fromEntries(
      status.databases.filter((db) => db.autoFillEnabled).map((db) => [db.uuid, db.nickName]),
    );
    const same =
      Object.keys(names).length === Object.keys(this.#record.names).length &&
      Object.entries(names).every(([id, name]) => this.#record.names[id] === name);
    if (same) return;
    this.#record = { ...this.#record, names };
    await this.deps.store.save(this.#record).catch(() => {});
  }

  #changed() {
    for (const listener of this.#listeners) listener();
  }

  #now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  #wait(ms: number): Promise<void> {
    return this.deps.wait?.(ms) ?? new Promise((resolve) => setTimeout(resolve, ms));
  }
}

function problemOf(error: unknown): LinkProblem {
  if (error instanceof StrongboxError) {
    if (error.code === "no-host") return { kind: "no-host", message: t("strongbox_not_linked") };
    if (error.code === "not-running") return { kind: "not-running", message: t("strongbox_not_open") };
    return { kind: "failed", message: error.message };
  }
  return { kind: "failed", message: error instanceof Error ? error.message : String(error) };
}
