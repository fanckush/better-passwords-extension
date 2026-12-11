// A stand-in for Strongbox's Mac app as browser AutoFill sees it, written from its source
// (macbox/autofill-proxy: AutoFIllRequestHandler.swift, AutoFillProxyClient.m): the same messages,
// the same rules about locked databases and AutoFill, the same errors. `handle` takes what afproxy
// writes to the app's socket and returns what the app writes back; `afproxy` adds what afproxy itself
// does around that (the app not running, launching it).
//
// Matching sites is simpler than Strongbox's own: the same host, or (with subdomain matching, the
// app's default) a host under the entry's.

import {
  box,
  type CreateEntryRequest,
  type CreateEntryResponse,
  type Credential,
  type CredentialsForUrlRequest,
  type DatabaseRequest,
  type EncryptedRequest,
  type EncryptedResponse,
  MAX_CREDENTIALS_FOR_URL,
  MAX_SEARCH_RESULTS,
  MessageType,
  type SearchRequest,
  type StatusResponse,
} from "@app/strongbox";

export interface FakeEntry {
  /** Made up when not given. Sent uppercase, as Swift's UUID is. */
  uuid?: string;
  title?: string;
  username: string;
  password: string;
  url: string;
  /** Its otpauth:// setup. */
  totp?: string;
  notes?: string;
}

export interface FakeDatabase {
  uuid: string;
  nickName: string;
  /** Strongbox's per-database switch; on unless false. */
  autoFillEnabled?: boolean;
  /** Locked unless false. */
  locked?: boolean;
  entries: FakeEntry[];
}

export interface FakeStrongboxOptions {
  databases: FakeDatabase[];
  /** Whether the app is open (and its Browser AutoFill on, so afproxy reaches it). Default true. */
  running?: boolean;
  /** Whether opening the app makes it reachable: false when its Browser AutoFill is off. Default true. */
  autoFillOn?: boolean;
  /**
   * What the user does with Strongbox's unlock window: "unlock" (within the app's 10 s wait), "late"
   * (after it: the request says no, the database unlocks once `finishUnlock` is called), or
   * "cancel". Default "unlock".
   */
  unlock?: "unlock" | "late" | "cancel";
  /** Strict subdomain matching off (the app's default): a page under an entry's host matches it. */
  subdomainMatching?: boolean;
}

/** One request the app took, opened, for tests to look at. */
export interface TakenRequest {
  type: keyof typeof MessageType;
  body: unknown;
}

const TYPE_NAMES = Object.fromEntries(Object.entries(MessageType).map(([name, n]) => [n, name])) as Record<
  number,
  keyof typeof MessageType
>;

export class FakeStrongbox {
  readonly databases: FakeDatabase[];
  running: boolean;
  autoFillOn: boolean;
  unlockBehaviour: "unlock" | "late" | "cancel";
  readonly subdomainMatching: boolean;
  readonly taken: TakenRequest[] = [];
  readonly created: (CreateEntryRequest & { uuid: string })[] = [];
  /** Times afproxy opened the app. */
  launches = 0;
  #keys = box.keyPair();
  #pendingUnlocks = new Set<string>();

  constructor(options: FakeStrongboxOptions) {
    this.databases = options.databases.map((db) => ({
      ...db,
      entries: db.entries.map((entry) => ({ ...entry, uuid: (entry.uuid ?? crypto.randomUUID()).toUpperCase() })),
    }));
    this.running = options.running ?? true;
    this.autoFillOn = options.autoFillOn ?? true;
    this.unlockBehaviour = options.unlock ?? "unlock";
    this.subdomainMatching = options.subdomainMatching ?? true;
  }

  /** The app quits and opens again: a new key, every database locked. */
  restart(): void {
    this.#keys = box.keyPair();
    for (const db of this.databases) db.locked = true;
  }

  /** The user finishes unlocking in Strongbox's window after its request gave up waiting. */
  finishUnlock(databaseId: string): void {
    if (!this.#pendingUnlocks.delete(databaseId)) return;
    const db = this.#database(databaseId);
    if (db) db.locked = false;
  }

  /** What afproxy writes back to the browser for one message from it. */
  afproxy(message: unknown): unknown {
    const json = JSON.stringify(message);
    if (!this.running || !this.autoFillOn) {
      // the socket isn't there: afproxy answers itself, opening the app if asked
      if (typeof message === "object" && message !== null && "launch" in message) {
        this.launches++;
        this.running = true;
        return { success: true };
      }
      return { success: false, error: "connect failed! [Connection refused]" };
    }
    const answer = this.handle(json);
    // afproxy refuses to pass on an answer with an emoji (it would crash Chrome, it says)
    if (/🔴|✅|⚠️/u.test(answer)) {
      return { success: false, error: "🔴 Response contains an emoji which will crash Chrome! Not sending." };
    }
    return JSON.parse(answer);
  }

  /** What the app writes to afproxy for one request (AutoFillRequestHandler.handleJsonRequest). */
  handle(json: string): string {
    let request: EncryptedRequest;
    try {
      request = JSON.parse(json);
    } catch {
      return this.#error("Could not convert request to JSON");
    }
    if (
      typeof request.clientPublicKey !== "string" ||
      typeof request.nonce !== "string" ||
      typeof request.message !== "string" ||
      typeof request.messageType !== "number"
    ) {
      return this.#error("Could not convert request to JSON");
    }
    const name = TYPE_NAMES[request.messageType];
    if (name === "status") {
      this.taken.push({ type: name, body: undefined });
      return this.#reply(request, this.#status());
    }
    const opened =
      request.message.length > 0
        ? box.open(request.message, request.nonce, request.clientPublicKey, this.#keys.secretKey)
        : "";
    let body: unknown;
    try {
      body = opened === undefined ? undefined : JSON.parse(opened);
    } catch {
      body = undefined;
    }
    if (body === undefined || typeof body !== "object" || body === null) {
      return this.#error(`Can't decode ${requestName(name)} from message JSON`);
    }
    this.taken.push({ type: name ?? "status", body });
    switch (name) {
      case "getCredentialsForUrl":
        return this.#reply(request, this.#credentialsForUrl(body as CredentialsForUrlRequest));
      case "search":
        return this.#reply(request, this.#search(body as SearchRequest));
      case "unlock":
        return this.#unlock(request, body as DatabaseRequest);
      case "lock":
        return this.#lock(request, body as DatabaseRequest);
      case "createEntry":
        return this.#reply(request, this.#createEntry(body as CreateEntryRequest));
      default:
        return this.#error("Not supported by the fake");
    }
  }

  #status(): StatusResponse {
    return {
      serverVersionInfo: "1.62.0 (fake)",
      serverSettings: {
        supportsCreateNew: true,
        markdownNotes: false,
        colorBlindPalette: false,
        colorizePasswords: true,
      },
      databases: this.databases.map((db) => ({
        uuid: db.uuid,
        nickName: db.nickName,
        autoFillEnabled: db.autoFillEnabled !== false,
        includeFavIconForNewEntries: false,
        locked: db.locked !== false,
      })),
    };
  }

  #open(): FakeDatabase[] {
    return this.databases.filter((db) => db.autoFillEnabled !== false && db.locked === false);
  }

  #credentialsForUrl(request: CredentialsForUrlRequest) {
    const unlocked = this.#open();
    let host: string;
    try {
      host = new URL(request.url).hostname;
    } catch {
      return { results: [], unlockedDatabaseCount: unlocked.length };
    }
    const subdomains = request.subdomainMatching ?? this.subdomainMatching;
    const matches = unlocked.flatMap((db) =>
      db.entries.filter((entry) => matchesHost(entry.url, host, subdomains)).map((entry) => credential(db, entry)),
    );
    const take = Math.min(request.take ?? 12, MAX_CREDENTIALS_FOR_URL);
    return { results: window(matches, request.skip ?? 0, take), unlockedDatabaseCount: unlocked.length };
  }

  #search(request: SearchRequest) {
    const query = request.query.toLowerCase();
    const matches = this.#open().flatMap((db) =>
      db.entries
        .filter((entry) =>
          [entry.title ?? "", entry.username, entry.url, entry.notes ?? ""].some((text) =>
            text.toLowerCase().includes(query),
          ),
        )
        .sort((a, b) => (a.title ?? "").localeCompare(b.title ?? ""))
        .map((entry) => credential(db, entry)),
    );
    const take = Math.min(request.take ?? 24, MAX_SEARCH_RESULTS);
    return { results: window(matches, request.skip ?? 0, take) };
  }

  #unlock(request: EncryptedRequest, { databaseId }: DatabaseRequest): string {
    const db = this.#database(databaseId);
    if (!db || db.autoFillEnabled === false) return this.#error("Can't find AutoFillEnabled database to Unlock");
    if (db.locked === false) return this.#reply(request, { success: true });
    if (this.unlockBehaviour === "unlock") {
      db.locked = false;
      return this.#reply(request, { success: true });
    }
    if (this.unlockBehaviour === "late") this.#pendingUnlocks.add(databaseId);
    return this.#reply(request, { success: false });
  }

  #lock(request: EncryptedRequest, { databaseId }: DatabaseRequest): string {
    const db = this.#database(databaseId);
    // the app's own error has an emoji, so afproxy passes on its emoji error instead
    if (!db || db.autoFillEnabled === false) return this.#error("🔴 Can't find AutoFillEnabled database to Lock");
    db.locked = true;
    return this.#reply(request, { success: true });
  }

  #createEntry(request: CreateEntryRequest): CreateEntryResponse {
    const db = this.#database(request.databaseId);
    if (!db || db.autoFillEnabled === false || db.locked !== false) {
      return { error: "Can't find AutoFillEnabled database to Unlock" };
    }
    const entry: FakeEntry = {
      uuid: crypto.randomUUID().toUpperCase(),
      title: request.title ?? "",
      username: request.username ?? "",
      password: request.password ?? "",
      url: request.url ?? "",
    };
    db.entries.push(entry);
    this.created.push({ ...request, uuid: entry.uuid as string });
    return { uuid: entry.uuid as string, credential: credential(db, entry) };
  }

  #database(id: string): FakeDatabase | undefined {
    return this.databases.find((db) => db.uuid === id);
  }

  #reply(request: EncryptedRequest, result: unknown): string {
    const nonce = box.nonce();
    const response: EncryptedResponse = {
      success: true,
      errorMessage: "",
      serverPublicKey: this.#keys.publicKey,
      nonce,
      message: box.seal(JSON.stringify(result), nonce, request.clientPublicKey, this.#keys.secretKey),
    };
    return JSON.stringify(response);
  }

  #error(message: string): string {
    const response: EncryptedResponse = {
      success: false,
      errorMessage: message,
      serverPublicKey: "",
      message: "",
      nonce: "",
    };
    return JSON.stringify(response);
  }
}

function requestName(name: keyof typeof MessageType | undefined): string {
  const names: Partial<Record<keyof typeof MessageType, string>> = {
    getCredentialsForUrl: "CredentialsForUrlRequest",
    search: "SearchRequest",
    unlock: "UnlockDatabaseRequest",
    lock: "LockDatabaseRequest",
    createEntry: "CreateEntryRequest",
  };
  return (name && names[name]) ?? "Request";
}

function matchesHost(entryUrl: string, host: string, subdomains: boolean): boolean {
  let entryHost: string;
  try {
    entryHost = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(entryUrl) ? entryUrl : `https://${entryUrl}`).hostname;
  } catch {
    return false;
  }
  return entryHost === host || (subdomains && host.endsWith(`.${entryHost}`));
}

function credential(db: FakeDatabase, entry: FakeEntry): Credential {
  return {
    uuid: entry.uuid as string,
    databaseId: db.uuid,
    title: entry.title ?? "",
    icon: "",
    username: entry.username,
    password: entry.password,
    url: entry.url,
    totp: entry.totp ?? "",
    customFields: [],
    attachmentFileNames: [],
    databaseName: db.nickName,
    tags: [],
    favourite: false,
    notes: entry.notes ?? "",
    modified: "",
  };
}

function window<T>(items: T[], skip: number, take: number): T[] {
  return skip > items.length ? [] : items.slice(skip, skip + take);
}
