// The last fill in each tab, for a report of its page: what was filled, from where, and how it ended
// ("menu-hidden": refused, the menu didn't look visible long enough). A fill that fails leaves no
// trace on the page, so a report's copy of the forms can't show why; this can. It holds no login,
// address or value: only what kind of thing, and the answer. Kept in the session's storage, so a
// background that stopped in between still has it, and forgotten with the tab.

import { type AfterFill, FILL_RESULTS, HIDDEN_REASONS, type HiddenReason, type LastFill } from "./types.ts";

/** The requests that fill something, and what each fills. */
const FILLS: Record<string, { what: LastFill["what"]; from?: LastFill["from"] }> = {
  fill: { what: "login", from: "popup" },
  "fill-found": { what: "login", from: "popup" },
  "fill-bank-connection": { what: "login", from: "popup" },
  "fill-from-menu": { what: "login", from: "menu" },
  "use-generated-password": { what: "password", from: "menu" },
  "fill-email": { what: "email", from: "menu" },
  "use-hide-my-email": { what: "email", from: "menu" },
  "create-hide-my-email": { what: "email", from: "menu" },
  "fill-one-time-code": { what: "code", from: "popup" },
  "fill-one-time-code-from-menu": { what: "code", from: "menu" },
  // from the menu with its nonce, else from the popup
  "add-code": { what: "code" },
  "fill-added-code": { what: "code" },
  "fill-card-from-menu": { what: "card", from: "menu" },
};

/** Older than this, a fill says nothing about what the user reports now. */
export const LAST_FILL_MS = 30 * 60_000;

/** What a request fills, if it fills anything. */
export function fillOf(request: { type: string; nonce?: unknown }): Pick<LastFill, "what" | "from"> | undefined {
  const fill = FILLS[request.type];
  if (!fill) return undefined;
  return { what: fill.what, from: fill.from ?? (typeof request.nonce === "string" ? "menu" : "popup") };
}

/** A fill's answer as a report gives it: `{ result }`, or the error it failed with. */
export function resultOf(outcome: { value: unknown } | { error: unknown }): LastFill["result"] {
  if ("error" in outcome) return "error";
  const { result } = (outcome.value ?? {}) as { result?: unknown };
  return (FILL_RESULTS as readonly unknown[]).includes(result) ? (result as LastFill["result"]) : "other";
}

/** Why a frame says its menu wasn't trusted, in its answer to a fill (see fillChecked in autofill.content.ts). */
export function hiddenReasonIn(reply: unknown): HiddenReason | undefined {
  const why = typeof reply === "string" ? reply : ((reply ?? {}) as { why?: unknown }).why;
  return (HIDDEN_REASONS as readonly unknown[]).includes(why) ? (why as HiddenReason) : undefined;
}

/** What became of a fill's values comes a second after it: later than this, it's about another. */
const AFTER_MS = 5_000;

interface StoredFill extends Omit<LastFill, "ago"> {
  /** The page's origin then. */
  origin: string;
  at: number;
}

/** By tab. */
export type StoredFills = Record<string, StoredFill>;

export interface LastFillStore {
  load(): Promise<StoredFills | undefined>;
  save(fills: StoredFills): Promise<void>;
}

export class LastFills {
  // one change at a time: each reads what the one before saved
  #queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: LastFillStore,
    private readonly now: () => number = Date.now,
  ) {}

  #change(change: (fills: StoredFills) => void): Promise<void> {
    const next = this.#queue.then(async () => {
      const fills = { ...(await this.store.load()) };
      change(fills);
      await this.store.save(fills);
    });
    this.#queue = next.catch(() => {});
    return next;
  }

  /** A fill on the page at `origin` in the tab ended with `result`. */
  record(tabId: number, origin: string, fill: Omit<LastFill, "ago" | "after">): Promise<void> {
    return this.#change((fills) => {
      fills[tabId] = { ...fill, origin, at: this.now() };
    });
  }

  /** What became of the values just filled in the tab. */
  settled(tabId: number, after: AfterFill): Promise<void> {
    return this.#change((fills) => {
      const fill = fills[tabId];
      if (fill?.result === "filled" && this.now() - fill.at < AFTER_MS) fills[tabId] = { ...fill, after };
    });
  }

  tabClosed(tabId: number): Promise<void> {
    return this.#change((fills) => {
      delete fills[tabId];
    });
  }

  /** The tab's last fill, if it was on the site at `address` and recent enough to be what's reported. */
  async forReport(tabId: number, address: string | undefined): Promise<LastFill | undefined> {
    await this.#queue;
    const fill = (await this.store.load())?.[tabId];
    if (!fill || !address || !URL.canParse(address) || new URL(address).origin !== fill.origin) return undefined;
    const ago = this.now() - fill.at;
    if (ago < 0 || ago > LAST_FILL_MS) return undefined;
    const { origin: _, at: __, ...said } = fill;
    return { ...said, ago: Math.round(ago / 1000) };
  }
}

/** A fill counts as just now for this long. */
const JUST_NOW_S = 5 * 60;
const NOTHING_FILLED: readonly LastFill["result"][] = ["menu-hidden", "no-fields", "origin-mismatch"];

/** Whether the user just chose something and the page got nothing. Not "error": they may have cancelled. */
export function didNothing(fill: LastFill | undefined): boolean {
  return fill !== undefined && fill.ago <= JUST_NOW_S && NOTHING_FILLED.includes(fill.result);
}
