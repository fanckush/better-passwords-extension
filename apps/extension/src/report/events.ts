// What we did on the page in each tab, for a report of it (docs/reports.md): whether a field's menu
// opened, and if not why; what became of the page's passkey requests. A copy of the page can't show
// any of that. Only words from the lists in types.ts, never a login, an address or how many there
// are. Kept in the session's storage, so a background that stopped in between still has it, and
// forgotten with the tab.

import type { FieldKind } from "../autofill/fields.ts";
import { MAX_EVENTS, type MENU_OFFERS, type MenuResult, type PasskeyResult, type TabEvent } from "./types.ts";

/** Older than this, it says nothing about what the user reports now. */
const EVENTS_MS = 30 * 60_000;

type Offered = (typeof MENU_OFFERS)[number];
type What =
  | { what: "menu"; kind: FieldKind; result: MenuResult; offered?: Offered }
  | { what: "passkey"; result: PasskeyResult };

type StoredEvent = What & {
  /** The page's origin then. */
  origin: string;
  at: number;
  /** The menu it's about, whose result is still to come. */
  nonce?: string;
};

/** By tab. */
export type StoredEvents = Record<string, StoredEvent[]>;

export interface TabEventStore {
  load(): Promise<StoredEvents | undefined>;
  save(events: StoredEvents): Promise<void>;
}

export class TabEvents {
  // one change at a time: each reads what the one before saved
  #queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: TabEventStore,
    private readonly now: () => number = Date.now,
  ) {}

  /** `change` returns whether it changed anything: most sizes a menu reports don't. */
  #change(change: (events: StoredEvents) => boolean): Promise<void> {
    const next = this.#queue.then(async () => {
      const events = { ...(await this.store.load()) };
      if (change(events)) await this.store.save(events);
    });
    this.#queue = next.catch(() => {});
    return next;
  }

  /** Something happened on the page at `origin` in the tab. The same again only counts as later. */
  note(tabId: number, origin: string, event: What): Promise<void> {
    return this.#add(tabId, { ...event, origin, at: this.now() });
  }

  /**
   * A field's menu may open. Until it's heard of (see below) it counts as one that never drew, which
   * is what it is if nothing more comes.
   */
  menuAsked(
    tabId: number,
    origin: string,
    menu: { nonce: string; kind: FieldKind; offered: Offered | undefined },
  ): Promise<void> {
    const { nonce, kind, offered } = menu;
    const event = { what: "menu", kind, result: "never-drew", ...(offered ? { offered } : {}) } as const;
    return this.#add(tabId, { ...event, origin, at: this.now(), nonce });
  }

  /** The menu's page drew, this high: 0 while it has nothing to show. */
  menuDrew(tabId: number, nonce: string, height: number): Promise<void> {
    return this.#menu(tabId, nonce, (result) => {
      if (height > 0) return result === "never-drew" || result === "empty" ? "opened" : result;
      return result === "never-drew" ? "empty" : result;
    });
  }

  /** The menu listed the site's logins: whether there were any. Without, it says so, or stays hidden. */
  menuListed(tabId: number, nonce: string, any: boolean): Promise<void> {
    return this.#menu(tabId, nonce, (result) => {
      if (!any) return "nothing-saved";
      return result === "nothing-saved" ? "opened" : result;
    });
  }

  /** The field's content script didn't open the menu after all. */
  menuNotOpened(tabId: number, nonce: string, why: MenuResult): Promise<void> {
    return this.#menu(tabId, nonce, (result) => (result === "never-drew" ? why : result));
  }

  /** A click in the open menu `nonce` that the browser says it wasn't seen for long enough. */
  clickIgnored(tabId: number, origin: string, nonce: string): Promise<void> {
    return this.#change((events) => {
      const menu = events[tabId]?.find((of) => of.nonce === nonce);
      if (menu?.what !== "menu") return false;
      const event = { what: "menu", kind: menu.kind, result: "click-ignored", origin, at: this.now() } as const;
      events[tabId] = [...(events[tabId] ?? []), event].slice(-MAX_EVENTS);
      return true;
    });
  }

  tabClosed(tabId: number): Promise<void> {
    return this.#change((events) => {
      const had = String(tabId) in events;
      delete events[tabId];
      return had;
    });
  }

  /** What happened lately in the tab on the site at `address`, the newest last. */
  async forReport(tabId: number, address: string | undefined): Promise<TabEvent[]> {
    await this.#queue;
    if (!address || !URL.canParse(address)) return [];
    const { origin } = new URL(address);
    const events = (await this.store.load())?.[tabId] ?? [];
    return events
      .filter((event) => event.origin === origin && this.now() - event.at <= EVENTS_MS && event.at <= this.now())
      .map(({ origin: _, at, nonce: __, ...event }) => ({ ...event, ago: Math.round((this.now() - at) / 1000) }));
  }

  #add(tabId: number, event: StoredEvent): Promise<void> {
    return this.#change((events) => {
      const before = events[tabId] ?? [];
      const last = before.at(-1);
      const again = last && !event.nonce && !last.nonce && sameEvent(last, event);
      events[tabId] = [...(again ? before.slice(0, -1) : before), event].slice(-MAX_EVENTS);
      return true;
    });
  }

  #menu(tabId: number, nonce: string, next: (result: MenuResult) => MenuResult): Promise<void> {
    return this.#change((events) => {
      const event = events[tabId]?.find((of) => of.nonce === nonce);
      if (event?.what !== "menu") return false;
      const result = next(event.result);
      if (result === event.result) return false;
      events[tabId] = (events[tabId] ?? []).map((of) => (of === event ? { ...event, result } : of));
      return true;
    });
  }
}

function sameEvent(a: StoredEvent, b: StoredEvent): boolean {
  const kind = (event: StoredEvent) => (event.what === "menu" ? event.kind : undefined);
  return a.origin === b.origin && a.what === b.what && a.result === b.result && kind(a) === kind(b);
}
