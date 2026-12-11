// Local http hosts the user allowed filling on, from the popup (see docs/local-http.md). A host
// fills while it's listed here and the browser grants `http://<host>/*`. The list is needed
// because a self-hosted Bitwarden server on plain http is granted the same permission, which alone
// never makes its host fillable; and a host taken off in the browser's own settings stays off
// until the user allows it again here, whoever grants the permission later.

import { hostPattern, setAllowedInsecureHosts } from "../url-policy.ts";

export { hostPattern };

/** How long a Firefox popup, closed as the browser's prompt opened, waits for the answer. */
export const PENDING_MS = 2 * 60_000;

export interface InsecureHostsDeps {
  load(): Promise<string[]>;
  save(hosts: string[]): Promise<void>;
  /** Whether the browser grants this match pattern. */
  granted(pattern: string): Promise<boolean>;
  removePermission(pattern: string): Promise<void>;
  /** Whether something else needs the host's permission still: a Bitwarden server on it. */
  neededElsewhere(host: string): Promise<boolean>;
  /** Runs our content scripts on exactly these hosts' pages from now on. */
  register(hosts: string[]): Promise<void>;
  /** Puts our content scripts into the host's pages open already. */
  inject(host: string): Promise<void>;
  now?(): number;
}

export class InsecureHosts {
  /** Done once the stored list is read and checked against the browser's grants. */
  readonly ready: Promise<void>;
  /** Listed and granted: these fill. */
  #allowed = new Set<string>();
  #listed: string[] = [];
  /** The host a popup asked the browser for, until the permission arrives. */
  #pending: { host: string; at: number } | undefined;
  /** One change at a time: each reads what the last one left. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: InsecureHostsDeps) {
    this.ready = this.#serial(async () => {
      this.#listed = await deps.load();
      await this.#sync();
    });
  }

  has(host: string): boolean {
    return this.#allowed.has(host);
  }

  /** Match patterns for the hosts that fill. */
  patterns(): string[] {
    return [...this.#allowed].map(hostPattern);
  }

  /**
   * The popup asks for `host`: allowed at once if the browser grants it already (a Bitwarden server
   * on it, or the popup's prompt said yes), otherwise waiting for the permission to arrive.
   */
  allow(host: string): Promise<"allowed" | "pending"> {
    return this.#serial(async () => {
      if (await this.deps.granted(hostPattern(host))) {
        await this.#add(host);
        return "allowed" as const;
      }
      this.#pending = { host, at: this.#now() };
      return "pending" as const;
    });
  }

  /** The browser granted something: maybe the host a popup asked for (Firefox closes it as it asks). */
  permissionsAdded(): Promise<void> {
    return this.#serial(async () => {
      const pending = this.#pending;
      if (!pending || this.#now() - pending.at > PENDING_MS) return;
      if (!(await this.deps.granted(hostPattern(pending.host)))) return;
      await this.#add(pending.host);
    });
  }

  /** The browser took permissions away (its settings, or ours): hosts without theirs come off the list. */
  permissionsRemoved(): Promise<void> {
    return this.#serial(async () => {
      const kept: string[] = [];
      for (const host of this.#listed) if (await this.deps.granted(hostPattern(host))) kept.push(host);
      if (kept.length !== this.#listed.length) {
        this.#listed = kept;
        await this.deps.save(kept);
      }
      await this.#sync();
    });
  }

  /** Stop Filling Here: off the list, and the permission goes too unless Bitwarden needs it. */
  stop(host: string): Promise<void> {
    return this.#serial(async () => {
      if (this.#pending?.host === host) this.#pending = undefined;
      this.#listed = this.#listed.filter((listed) => listed !== host);
      await this.deps.save(this.#listed);
      await this.#sync();
      if (!(await this.deps.neededElsewhere(host))) await this.deps.removePermission(hostPattern(host));
    });
  }

  async #add(host: string) {
    if (this.#pending?.host === host) this.#pending = undefined;
    if (!this.#listed.includes(host)) {
      this.#listed = [...this.#listed, host];
      await this.deps.save(this.#listed);
    }
    await this.#sync();
    await this.deps.inject(host).catch(() => {});
  }

  /** What fills now: the listed hosts the browser grants. */
  async #sync() {
    const allowed = new Set<string>();
    for (const host of this.#listed) if (await this.deps.granted(hostPattern(host))) allowed.add(host);
    this.#allowed = allowed;
    setAllowedInsecureHosts(allowed);
    await this.deps.register([...allowed]);
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(work);
    this.#queue = next.catch(() => {});
    return next;
  }

  #now() {
    return this.deps.now?.() ?? Date.now();
  }
}
