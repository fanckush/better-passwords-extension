// The reports this browser sent, kept on this device only, so the popup can say how one ended
// (docs/reports.md). The site's Worker gives each report a random id. An update that fixes one lists
// that id in fixed.json, and answers.json says how others ended. Both are looked up here: nobody is
// asked, and nobody learns who reported what.

import answersHere from "./answers.json";
import fixedIds from "./fixed.json";

/**
 * How a report ended other than fixed. "unclear": we couldn't reproduce it. "asked": there's a public
 * issue about it, as we couldn't reproduce it, or have a question, or need help. "not-ours": only
 * someone else can change it: Apple, or the user, whose setting it is.
 */
export type Answer =
  | { end: "unclear" }
  | { end: "asked"; issue: number; why: AskedWhy }
  | { end: "not-ours"; cause: NotOursCause };
export const ASKED_WHY = ["unclear", "question", "help"] as const;
export type AskedWhy = (typeof ASKED_WHY)[number];
export const NOT_OURS_CAUSES = ["apple", "setting"] as const;
export type NotOursCause = (typeof NOT_OURS_CAUSES)[number];
/** By report id. */
export type Answers = Record<string, Answer>;

export interface SentReport {
  id: string;
  /** The page's host, to name it by. "": it wasn't about a page, but about having to unlock. */
  site: string;
  at: number;
  /** Fixed, and the popup has shown it: the toolbar icon needn't point at it any more. */
  seen?: true;
  /** The answer the user put away. Another one shows again. */
  away?: string;
}

/** How the reports of a site ended, for the popup on that site. */
export interface SiteAnswer {
  site: string;
  answer: Answer;
}

/** The most useful of several: a place to say more, a reason, then that we don't know. */
const BEST = ["asked", "not-ours", "unclear"];
const nameOf = (answer: Answer) => JSON.stringify(answer);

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
    readonly answers: Answers = answersHere as Answers,
  ) {
    this.#fixed = new Set(fixed);
  }

  /** How a report ended, unless it's fixed or still open. */
  #answer({ id }: SentReport): Answer | undefined {
    return this.#fixed.has(id) || !Object.hasOwn(this.answers, id) ? undefined : this.answers[id];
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
    return this.#change((reports) => {
      // (reporting it again is what an answer asked for: that one is done with)
      const kept = reports.filter((sent) => at - sent.at < KEPT_MS).map((sent) => this.#putAway(sent, site));
      return { reports: [...kept, { id, site, at }].slice(-KEPT), answer: undefined };
    });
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

  /** How the reports of `site` ended that aren't fixed, until the user puts it away. */
  answered(site: string): Promise<SiteAnswer | undefined> {
    return this.#change((reports) => {
      const [best] = reports
        .filter((sent) => sent.site === site && this.now() - sent.at < KEPT_MS)
        .flatMap((sent) => {
          const answer = this.#answer(sent);
          return answer && sent.away !== nameOf(answer) ? [answer] : [];
        })
        .sort((a, b) => BEST.indexOf(a.end) - BEST.indexOf(b.end));
      return { answer: best && { site, answer: best } };
    });
  }

  /** Whether an earlier report of `site` ended, whatever the user did with the news. */
  hasEnded(site: string): Promise<boolean> {
    return this.#change((reports) => ({
      answer: reports.some((sent) => sent.site === site && (this.#fixed.has(sent.id) || this.#answer(sent))),
    }));
  }

  /** When `site` was reported last, if that has no answer yet. */
  waiting(site: string): Promise<number | undefined> {
    return this.#change((reports) => ({
      answer: bySite(
        reports.filter(
          (sent) =>
            sent.site === site && !this.#fixed.has(sent.id) && !this.#answer(sent) && this.now() - sent.at < KEPT_MS,
        ),
      )[0]?.at,
    }));
  }

  /** The user put the news of `site` being fixed away. */
  dismiss(site: string): Promise<void> {
    return this.#change((reports) => ({
      reports: reports.filter((sent) => !(sent.site === site && this.#fixed.has(sent.id))),
      answer: undefined,
    }));
  }

  /** The user put the answers about `site` away. The reports stay: they may be fixed one day. */
  dismissAnswer(site: string): Promise<void> {
    return this.#change((reports) => ({
      reports: reports.map((sent) => this.#putAway(sent, site)),
      answer: undefined,
    }));
  }

  #putAway(sent: SentReport, site: string): SentReport {
    const answer = sent.site === site ? this.#answer(sent) : undefined;
    return answer ? { ...sent, away: nameOf(answer) } : sent;
  }
}
