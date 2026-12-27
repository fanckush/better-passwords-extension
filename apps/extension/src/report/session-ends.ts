// Why each password manager that was unlocked no longer is, for a report about having to unlock too
// often (docs/reports.md). Kept on the device for a week, across restarts: a session that ended with
// the browser, or with our background, is only noticed at the next start.

import { MAX_SESSIONS, type SessionEnd, type SessionEndReason } from "./types.ts";

const KEPT_MS = 7 * 24 * 60 * 60_000;
const HOUR = 60 * 60_000;

type Provider = SessionEnd["provider"];

export interface SessionLog {
  /** The accounts unlocked now, by id: since when, and in which version of the extension. */
  open: Record<string, { provider: Provider; since: number; version: string }>;
  ended: { provider: Provider; why: SessionEndReason; since: number; at: number }[];
}

export interface SessionLogStore {
  load(): Promise<SessionLog | undefined>;
  save(log: SessionLog): Promise<void>;
}

/** What's known as the background starts. */
export interface Start {
  /** This version of the extension. */
  version: string;
  /** Whether the background ran before since the browser opened. */
  sameBrowserSession: boolean;
}

export class SessionEnds {
  #queue: Promise<unknown>;
  #version = "";
  /** What we're locking an account for, until its lock is heard of. */
  readonly #expected = new Map<string, SessionEndReason>();

  constructor(
    private readonly store: SessionLogStore,
    start: Promise<Start>,
    private readonly now: () => number = Date.now,
  ) {
    this.#queue = this.#started(start).catch(() => {});
  }

  /** Whatever was still unlocked last time ended since, without anyone there to note it. */
  async #started(start: Promise<Start>): Promise<void> {
    const { version, sameBrowserSession } = await start;
    this.#version = version;
    const log = await this.#log();
    for (const [id, session] of Object.entries(log.open)) {
      // only Apple's session goes with our background: the others are found unlocked again
      if (sameBrowserSession && session.version === version && session.provider !== "apple") continue;
      const why = session.version !== version ? "update" : sameBrowserSession ? "worker-stopped" : "browser-restart";
      this.#end(log, id, why);
    }
    await this.#save(log);
  }

  /** The account is about to be locked, for `why`. */
  locking(id: string, why: SessionEndReason): void {
    this.#expected.set(id, why);
  }

  unlocked(id: string, provider: Provider): Promise<void> {
    this.#expected.delete(id);
    return this.#change((log) => {
      log.open[id] ??= { provider, since: this.now(), version: this.#version };
    });
  }

  /** The account locked: for what `locking` said, else for `why`. */
  locked(id: string, why: SessionEndReason): Promise<void> {
    const reason = this.#expected.get(id) ?? why;
    this.#expected.delete(id);
    return this.#change((log) => this.#end(log, id, reason));
  }

  /** The last ones, the newest last. `times`: with how many hours ago each was. */
  async forReport({ times }: { times: boolean }): Promise<SessionEnd[]> {
    await this.#queue;
    return (await this.#log()).ended.map(({ provider, why, since, at }) => ({
      provider,
      why,
      lasted: lasted(at - since),
      ...(times ? { ago: Math.max(0, Math.floor((this.now() - at) / HOUR)) } : {}),
    }));
  }

  #end(log: SessionLog, id: string, why: SessionEndReason) {
    const session = log.open[id];
    if (!session) return;
    delete log.open[id];
    log.ended.push({ provider: session.provider, why, since: session.since, at: this.now() });
  }

  async #log(): Promise<SessionLog> {
    const { open = {}, ended = [] } = (await this.store.load()) ?? {};
    return { open: { ...open }, ended: ended.filter(({ at }) => this.now() - at < KEPT_MS).slice(-MAX_SESSIONS) };
  }

  #save(log: SessionLog) {
    return this.store.save({ ...log, ended: log.ended.slice(-MAX_SESSIONS) });
  }

  /** One change at a time: each reads what the one before saved. */
  #change(change: (log: SessionLog) => void): Promise<void> {
    const next = this.#queue.then(async () => {
      const log = await this.#log();
      change(log);
      await this.#save(log);
    });
    this.#queue = next.catch(() => {});
    return next;
  }
}

function lasted(ms: number): SessionEnd["lasted"] {
  if (ms < HOUR) return "minutes";
  return ms < 24 * HOUR ? "hours" : "days";
}
