// The reports this browser sent, kept on this device only, so the popup can say when one is fixed
// (docs/reports.md). The site's Worker gives each report a random id. An update that fixes one lists
// that id in fixed.json, and it's looked up here: nobody is asked, and nobody learns who reported what.

import fixedIds from "./fixed.json";

export interface SentReport {
  id: string;
  /** The page's host, to name it by. */
  site: string;
  at: number;
  /** Fixed, and the popup has shown it: the toolbar icon needn't point at it any more. */
  seen?: true;
}

/** What the popup says of a site's reports. */
export interface SiteReport {
  site: string;
  /** When it was reported last. */
  at: number;
}

const KEPT = 30;
const KEPT_MS = 180 * 24 * 60 * 60_000;

export interface SentStore {
  load(): Promise<SentReport[] | undefined>;
  save(reports: SentReport[]): Promise<void>;
}

/** The latest report of each site. */
function bySite(reports: SentReport[]): SiteReport[] {
  const sites = new Map<string, number>();
  for (const { site, at } of reports) sites.set(site, Math.max(at, sites.get(site) ?? 0));
  return [...sites].map(([site, at]) => ({ site, at })).sort((a, b) => b.at - a.at);
}

export class SentReports {
  #queue: Promise<unknown> = Promise.resolve();
  readonly #fixed: ReadonlySet<string>;

  constructor(
    readonly store: SentStore,
    fixed: readonly string[] = fixedIds,
    readonly now: () => number = Date.now,
  ) {
    this.#fixed = new Set(fixed);
  }

  /** One change at a time: each reads what the one before it saved. */
  #change<T>(change: (reports: SentReport[]) => { reports?: SentReport[]; answer: T }): Promise<T> {
    const done = this.#queue.then(async () => {
      const { reports, answer } = change((await this.store.load()) ?? []);
      if (reports) await this.store.save(reports);
      return answer;
    });
    this.#queue = done.catch(() => {});
    return done;
  }

  add(id: string, site: string): Promise<void> {
    const at = this.now();
    return this.#change((reports) => ({
      reports: [...reports.filter((sent) => at - sent.at < KEPT_MS), { id, site, at }].slice(-KEPT),
      answer: undefined,
    }));
  }

  /** The sites whose reports this version fixes, until the user puts the news away. */
  fixed(): Promise<SiteReport[]> {
    return this.#change((reports) => ({ answer: bySite(reports.filter((sent) => this.#fixed.has(sent.id))) }));
  }

  /** Whether there's a fix the user hasn't seen yet. Asked at each start, which also forgets the old ones. */
  news(): Promise<boolean> {
    return this.#change((reports) => {
      const kept = reports.filter((sent) => this.now() - sent.at < KEPT_MS);
      return {
        ...(kept.length < reports.length ? { reports: kept } : {}),
        answer: kept.some((sent) => this.#fixed.has(sent.id) && !sent.seen),
      };
    });
  }

  /** The popup showed what's fixed. */
  seen(): Promise<void> {
    return this.#change((reports) => {
      const unseen = (sent: SentReport) => this.#fixed.has(sent.id) && !sent.seen;
      if (!reports.some(unseen)) return { answer: undefined };
      return {
        reports: reports.map((sent) => (unseen(sent) ? { ...sent, seen: true as const } : sent)),
        answer: undefined,
      };
    });
  }

  /** When `site` was reported last, if that isn't fixed yet. */
  waiting(site: string): Promise<number | undefined> {
    return this.#change((reports) => ({
      answer: bySite(
        reports.filter((sent) => sent.site === site && !this.#fixed.has(sent.id) && this.now() - sent.at < KEPT_MS),
      )[0]?.at,
    }));
  }

  /** The user put the news of `site` away. */
  dismiss(site: string): Promise<void> {
    return this.#change((reports) => ({
      reports: reports.filter((sent) => !(sent.site === site && this.#fixed.has(sent.id))),
      answer: undefined,
    }));
  }
}
