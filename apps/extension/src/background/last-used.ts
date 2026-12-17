// The login last filled on each site, so its lists put that one first (docs/last-used.md). Only
// the latest per site is kept, never a history, and only as hashes: the site, and the login's ref
// (an Apple Passwords ref holds the username). Kept in this browser alone, and forgotten with the
// account it's from.

import { registrableSite } from "../same-site-frame.ts";

/** At most this many sites are remembered: the ones used longest ago go first. */
export const LAST_USED_SITES = 500;

/** A site's last used login: the account it's from (to forget it with it), and its ref's hash. */
interface Entry {
  account: string;
  ref: string;
}

/** Site hash → its last used login, the oldest first. */
export type LastUsedMap = Record<string, Entry>;

export interface LastUsedDeps {
  load(): Promise<unknown>;
  save(entries: LastUsedMap): Promise<void>;
  /** SHA-256, hex. */
  hash?(text: string): Promise<string>;
}

export class LastUsed {
  #entries: Promise<LastUsedMap>;
  /** One change at a time: each reads what the last one left. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: LastUsedDeps) {
    this.#entries = deps.load().then(valid, () => ({}));
  }

  /** `ref`, from `account`, was just filled on the page at `hostname`. */
  used(hostname: string, account: string, ref: string): Promise<void> {
    return this.#serial(async () => {
      const [site, item] = await Promise.all([this.#hash(registrableSite(hostname)), this.#hash(ref)]);
      const entries = { ...(await this.#entries) };
      // the newest last: the oldest are the first to go
      delete entries[site];
      entries[site] = { account, ref: item };
      const sites = Object.keys(entries);
      for (const old of sites.slice(0, Math.max(0, sites.length - LAST_USED_SITES))) delete entries[old];
      this.#entries = Promise.resolve(entries);
      await this.deps.save(entries);
    });
  }

  /** Of `refs`, the one last filled on the page at `hostname`, if one of them was. */
  async lastOf(hostname: string, refs: readonly string[]): Promise<string | undefined> {
    if (refs.length === 0) return undefined;
    const entry = (await this.#entries)[await this.#hash(registrableSite(hostname))];
    if (!entry) return undefined;
    for (const ref of refs) if ((await this.#hash(ref)) === entry.ref) return ref;
    return undefined;
  }

  /** The account was removed: what it filled is forgotten. */
  forget(account: string): Promise<void> {
    return this.#serial(async () => {
      const entries = await this.#entries;
      const kept = Object.fromEntries(Object.entries(entries).filter(([, entry]) => entry.account !== account));
      if (Object.keys(kept).length === Object.keys(entries).length) return;
      this.#entries = Promise.resolve(kept);
      await this.deps.save(kept);
    });
  }

  #hash(text: string): Promise<string> {
    return (this.deps.hash ?? sha256)(text);
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(work);
    this.#queue = next.catch(() => {});
    return next;
  }
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** What was stored, as far as it reads right: anything else is dropped. */
function valid(stored: unknown): LastUsedMap {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
  const entries: LastUsedMap = {};
  for (const [site, entry] of Object.entries(stored)) {
    const { account, ref } = (entry ?? {}) as Partial<Entry>;
    if (typeof account === "string" && typeof ref === "string") entries[site] = { account, ref };
  }
  return entries;
}
