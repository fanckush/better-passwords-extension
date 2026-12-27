import { describe, expect, it, vi } from "vitest";
import type { SaveKind } from "../../src/accounts/save-to.ts";
import type { Card } from "../../src/accounts/types.ts";
import type { ContentMessage, SaveCardDetails } from "../../src/messages.ts";
import { offerSave } from "../../src/saving/offer-save.ts";
import { type SaveItem, Saving } from "../../src/saving/plan.ts";
import { SaveCards } from "../../src/saving/save-cards.ts";
import { MemoryAccount, type MemoryCard } from "../support/memory-account.ts";

const TAB = 7;
const hostname = "shop.example";
const VISA: MemoryCard = { id: "c1", name: "Travel", holder: "Ada", number: "4111111111111111", code: "123" };
const NEW_CARD: Card = { holder: "Ada", number: "5555555555554444", code: "321" };

interface SetUp {
  accounts: MemoryAccount[];
  picked?: Partial<Record<SaveKind, string>>;
  loaded?: (tabId: number) => Promise<boolean>;
  followMs?: number;
  /** The setting to save new logins without asking. */
  unasked?: boolean;
}

/** Save cards over real accounts (in memory), as the background runs them. */
function setUp({ accounts, picked = {}, loaded = async () => true, followMs = 10_000, unasked = false }: SetUp) {
  const told: { tabId: number; message: ContentMessage }[] = [];
  const never: string[] = [];
  const unlocks: string[] = [];
  const saving = new Saving({ all: accounts, ready: Promise.resolve() }, async (kind) => picked[kind]);
  const cards = new SaveCards({
    tell: async (tabId, message) => {
      told.push({ tabId, message });
    },
    loaded,
    saveWithoutAsking: async () => unasked,
    unlock: async (account) => {
      unlocks.push(account);
    },
    onAccountsChanged: (listener) => {
      const stops = accounts.map((account) => account.onChange(listener));
      return () => {
        for (const stop of stops) stop();
      };
    },
    neverSites: {
      get: async (kind) => never.filter((n) => n.startsWith(`${kind}:`)).map((n) => n.slice(kind.length + 1)),
      add: async (kind, site) => {
        never.push(`${kind}:${site}`);
      },
    },
    timing: { answerMs: 200, loadMs: 50, pollMs: 1, doneMs: 100, followMs },
  });
  const offer = (item: SaveItem, filledFrom?: string) =>
    offerSave(saving, item, { hostname, tab: { tabId: TAB }, prompt: cards.prompt(TAB), filledFrom });
  /** The nonce of the card last shown. */
  const shown = async () => {
    await vi.waitFor(() => expect(told.some((t) => t.message.type === "show-save-card")).toBe(true));
    const show = told.findLast((t) => t.message.type === "show-save-card")?.message;
    return show && "nonce" in show ? show.nonce : "";
  };
  const closed = (nonce: string) => told.some((t) => t.message.type === "save-card-close" && t.message.nonce === nonce);
  const view = (nonce: string): SaveCardDetails["view"] => cards.details(TAB, nonce).view;
  /** How many times the card `nonce` was shown on the page. */
  const shows = (nonce: string) =>
    told.filter((t) => t.message.type === "show-save-card" && t.message.nonce === nonce).length;
  return { cards, told, never, unlocks, offer, shown, closed, view, shows };
}

function wallet(id: string, label: string, cards: MemoryCard[] = []) {
  return new MemoryAccount(
    id,
    label,
    [],
    "secret",
    cards.map((c) => ({ ...c })),
  );
}

const card = (c: Card): SaveItem => ({ kind: "card", card: c });
const save = (account: string) => ({ choice: "save", account }) as const;

describe("SaveCards", () => {
  it("asks on the page, and saves to the account it names", async () => {
    const work = wallet("work", "Work");
    await work.unlock.unlock("secret");
    const { cards, offer, shown, closed, view } = setUp({ accounts: [work] });
    const outcome = offer(card(NEW_CARD));
    const nonce = await shown();
    expect(cards.details(TAB, nonce)).toMatchObject({
      hostname,
      subject: { kind: "card", title: "Mastercard", last4: "4444" },
      view: { phase: "ask", plan: { step: "new", to: { account: "work", name: "Work", state: "ready" } } },
    });
    expect(JSON.stringify(cards.details(TAB, nonce))).not.toContain("5555");
    await cards.answer(TAB, nonce, save("work"));
    expect(view(nonce)).toMatchObject({ phase: "done", result: "saved", in: { account: "work" } });
    expect(await outcome).toMatchObject({ status: "saved" });
    expect((await work.cards?.list())?.map((c) => c.last4)).toEqual(["4444"]);
    // it still resizes as it says "Saved", then closes
    await cards.resize(TAB, nonce, 100);
    await vi.waitFor(() => expect(closed(nonce)).toBe(true));
  });

  it("gives a changed password to copy, only where the account can't update it (Strongbox)", async () => {
    const strongbox = new MemoryAccount("strongbox", "Strongbox", [
      { id: "s", hostname, username: "alice", password: "old-pw" },
    ]);
    Object.assign(strongbox.logins.saving, { updates: false });
    await strongbox.unlock.unlock("secret");
    const { cards, offer, shown } = setUp({ accounts: [strongbox] });
    void offer({ kind: "login", login: { hostname, username: "alice", password: "new-pw" } });
    const nonce = await shown();
    expect(cards.details(TAB, nonce)).toMatchObject({
      view: { plan: { step: "update", to: { updates: false } } },
      copy: "new-pw",
    });
  });

  it("never sends a password the account can update itself", async () => {
    const work = new MemoryAccount("work", "Work", [{ id: "w", hostname, username: "alice", password: "old-pw" }]);
    await work.unlock.unlock("secret");
    const { cards, offer, shown } = setUp({ accounts: [work] });
    void offer({ kind: "login", login: { hostname, username: "alice", password: "new-pw" } });
    const nonce = await shown();
    expect(JSON.stringify(cards.details(TAB, nonce))).not.toContain("new-pw");
  });

  it("answers only its own tab's card page, and saves only to an account it offers", async () => {
    const work = wallet("work", "Work");
    const other = wallet("other", "Other");
    await work.unlock.unlock("secret");
    const { cards, offer, shown } = setUp({ accounts: [work, other], picked: { card: "work" } });
    void offer(card(NEW_CARD));
    const nonce = await shown();
    expect(() => cards.details(TAB + 1, nonce)).toThrow("not allowed");
    expect(() => cards.details(undefined, nonce)).toThrow("not allowed");
    await expect(cards.answer(TAB + 1, nonce, save("work"))).rejects.toThrow("not allowed");
    await expect(cards.answer(TAB, nonce, save("made-up"))).rejects.toThrow("not allowed");
    expect(() => cards.details(TAB, "made-up")).toThrow("not allowed");
  });

  it("saves to another account only when the user picks it", async () => {
    const work = wallet("work", "Work");
    const personal = wallet("personal", "Personal");
    await work.unlock.unlock("secret");
    await personal.unlock.unlock("secret");
    const { cards, offer, shown, view } = setUp({ accounts: [work, personal], picked: { card: "work" } });
    void offer(card(NEW_CARD));
    const nonce = await shown();
    expect(view(nonce)).toMatchObject({ plan: { to: { account: "work" }, others: [{ account: "personal" }] } });
    await cards.answer(TAB, nonce, save("personal"));
    expect((await personal.cards?.list())?.length).toBe(1);
    expect((await work.cards?.list())?.length).toBe(0);
  });

  it("unlocks a locked account first, then saves there", async () => {
    const work = wallet("work", "Work");
    const { cards, offer, shown, view, unlocks } = setUp({ accounts: [work] });
    const outcome = offer(card(NEW_CARD));
    const nonce = await shown();
    expect(view(nonce)).toMatchObject({ phase: "ask", plan: { to: { account: "work", state: "locked" } } });
    await cards.answer(TAB, nonce, save("work"));
    expect(unlocks).toEqual(["work"]);
    expect(view(nonce)).toMatchObject({ phase: "ask", waiting: "work" });
    await work.unlock.unlock("secret");
    await vi.waitFor(() => expect(view(nonce)).toMatchObject({ phase: "done", result: "saved" }));
    expect(await outcome).toMatchObject({ status: "saved" });
  });

  it("says it's saved already once unlocked, writing nothing", async () => {
    const work = wallet("work", "Work", [VISA]);
    const { cards, offer, shown, view } = setUp({ accounts: [work] });
    const outcome = offer(card({ holder: VISA.holder, number: VISA.number, code: VISA.code }));
    const nonce = await shown();
    await cards.answer(TAB, nonce, save("work"));
    await work.unlock.unlock("secret");
    await vi.waitFor(() =>
      expect(view(nonce)).toMatchObject({ phase: "done", result: "already", in: { account: "work" } }),
    );
    expect(await outcome).toMatchObject({ status: "saved", confirmed: true });
  });

  it("asks again once unlocked shows it's saved with something else: an update needs its own yes", async () => {
    const work = wallet("work", "Work", [VISA]);
    const { cards, offer, shown, view } = setUp({ accounts: [work] });
    void offer(card({ ...VISA, code: "999" }));
    const nonce = await shown();
    await cards.answer(TAB, nonce, save("work"));
    await work.unlock.unlock("secret");
    await vi.waitFor(() =>
      expect(view(nonce)).toMatchObject({
        phase: "ask",
        found: true,
        plan: { step: "update", to: { account: "work" }, changes: [{ part: "code" }] },
      }),
    );
    expect(cards.details(TAB, nonce).subject).toMatchObject({ title: "Travel" });
    await cards.answer(TAB, nonce, save("work"));
    expect(view(nonce)).toMatchObject({ phase: "done", result: "updated" });
  });

  it("leaves it to a provider that asks itself once unlocked, closing", async () => {
    const apple = new MemoryAccount("apple", "Apple", [{ id: "a", hostname, username: "alice", password: "old" }]);
    Object.assign(apple.logins.saving, { asksFirst: true });
    const { cards, offer, shown, view, closed } = setUp({ accounts: [apple] });
    const outcome = offer({ kind: "login", login: { hostname, username: "alice", password: "new" } });
    const nonce = await shown();
    expect(view(nonce)).toMatchObject({ plan: { to: { state: "locked", asksFirst: true } } });
    await cards.answer(TAB, nonce, save("apple"));
    await apple.unlock.unlock("secret");
    // no "different password" question from us: Apple can't tell without Touch ID, macOS asks
    expect(await outcome).toMatchObject({ status: "saved" });
    expect(apple.saved).toEqual([{ hostname, username: "alice", password: "new" }]);
    await vi.waitFor(() => expect(closed(nonce)).toBe(true));
  });

  it("follows the accounts while it asks: one locking turns its Save into Unlock & Save", async () => {
    const work = wallet("work", "Work");
    await work.unlock.unlock("secret");
    const { offer, shown, view, told } = setUp({ accounts: [work] });
    void offer(card(NEW_CARD));
    const nonce = await shown();
    work.lock();
    await vi.waitFor(() => expect(view(nonce)).toMatchObject({ plan: { to: { state: "locked" } } }));
    // the card's page was told to fetch it again
    expect(told.some((t) => t.message.type === "save-card-refresh")).toBe(true);
  });

  it("saves when the user answers just as another account changes, rather than dropping the answer", async () => {
    const work = wallet("work", "Work");
    const home = wallet("home", "Home");
    await work.unlock.unlock("secret");
    await home.unlock.unlock("secret");
    const { cards, offer, shown, view } = setUp({ accounts: [work, home], picked: { card: "work" } });
    const outcome = offer(card(NEW_CARD));
    const nonce = await shown();
    // the card works its plan out again (busy) as the click arrives
    home.lock();
    await cards.answer(TAB, nonce, save("work"));
    expect(view(nonce)).toMatchObject({ phase: "done", result: "saved" });
    expect(await outcome).toMatchObject({ status: "saved" });
  });

  it("writes nothing to an account that locked as the user said save", async () => {
    const work = wallet("work", "Work");
    await work.unlock.unlock("secret");
    const { cards, offer, shown, view } = setUp({ accounts: [work] });
    void offer(card(NEW_CARD));
    const nonce = await shown();
    // the card still shows it unlocked; the background finds it locked
    work.lock = () => {};
    Object.defineProperty(work, "isUnlocked", { value: false, configurable: true });
    await cards.answer(TAB, nonce, save("work"));
    expect(view(nonce)).toMatchObject({ phase: "ask" });
    expect(await work.cards?.anySaved()).toBe(false);
  });

  it("shows a failed save, to try again", async () => {
    const work = wallet("work", "Work");
    await work.unlock.unlock("secret");
    const { cards, offer, shown, view } = setUp({ accounts: [work] });
    const saving = work.cards?.saving;
    if (!saving) throw new Error("no saving");
    const real = saving.save;
    let fail = true;
    saving.save = async (c) => {
      if (fail) throw new Error("offline");
      return real(c);
    };
    void offer(card(NEW_CARD));
    const nonce = await shown();
    await cards.answer(TAB, nonce, save("work"));
    expect(view(nonce)).toMatchObject({ phase: "ask", error: "offline" });
    fail = false;
    await cards.answer(TAB, nonce, save("work"));
    expect(view(nonce)).toMatchObject({ phase: "done", result: "saved" });
  });

  it("doesn't save on Not Now", async () => {
    const work = wallet("work", "Work");
    await work.unlock.unlock("secret");
    const { cards, offer, shown, closed } = setUp({ accounts: [work] });
    const outcome = offer(card(NEW_CARD));
    const nonce = await shown();
    await cards.answer(TAB, nonce, { choice: "not-now" });
    expect(await outcome).toEqual({ status: "not-saved" });
    expect(await work.cards?.anySaved()).toBe(false);
    await vi.waitFor(() => expect(closed(nonce)).toBe(true));
  });

  it("never asks again for a site the user said never to, for that kind of item only", async () => {
    const work = new MemoryAccount("work", "Work", [], "secret", []);
    await work.unlock.unlock("secret");
    const { cards, offer, shown, never, told } = setUp({ accounts: [work] });
    const outcome = offer(card(NEW_CARD));
    await cards.answer(TAB, await shown(), { choice: "never" });
    expect(await outcome).toEqual({ status: "not-saved" });
    expect(never).toEqual([`card:${hostname}`]);
    told.length = 0;
    expect(await offer(card(NEW_CARD))).toEqual({ status: "not-saved" });
    expect(told).toEqual([]);
    // a login there is still asked about
    void offer({ kind: "login", login: { hostname, username: "bob", password: "pw" } });
    expect(await shown()).not.toBe("");
  });

  it("still asks about an update on a site the user said never to: never is for new items", async () => {
    const work = new MemoryAccount("work", "Work", [{ id: "w", hostname, username: "alice", password: "old" }]);
    await work.unlock.unlock("secret");
    const { offer, shown, never, view } = setUp({ accounts: [work] });
    never.push(`login:${hostname}`);
    void offer({ kind: "login", login: { hostname, username: "alice", password: "new" } });
    expect(view(await shown())).toMatchObject({ plan: { step: "update", to: { account: "work" } } });
    // a new login there isn't
    expect(await offer({ kind: "login", login: { hostname, username: "bob", password: "pw" } })).toEqual({
      status: "not-saved",
    });
  });

  it("leaves never to a provider that asks itself: it's neither offered nor kept for it", async () => {
    const apple = new MemoryAccount("apple", "Apple", []);
    Object.assign(apple.logins.saving, { asksFirst: true });
    const { cards, offer, shown, never } = setUp({ accounts: [apple] });
    never.push(`login:${hostname}`);
    const login: SaveItem = { kind: "login", login: { hostname, username: "alice", password: "pw" } };
    // locked: our card asks, though the site is on the list
    const outcome = offer(login);
    const nonce = await shown();
    // a "never" sent anyway (the card shows none) only closes it
    await cards.answer(TAB, nonce, { choice: "never" });
    expect(await outcome).toEqual({ status: "not-saved" });
    expect(never).toEqual([`login:${hostname}`]);
    // unlocked: straight to the provider, which asks
    await apple.unlock.unlock("secret");
    expect(await offer(login)).toMatchObject({ status: "saved" });
    expect(apple.saved).toEqual([{ hostname, username: "alice", password: "pw" }]);
  });

  it("gives up on a card left unanswered, or waiting for an unlock that never comes", async () => {
    const work = wallet("work", "Work");
    const { cards, offer, shown, closed } = setUp({ accounts: [work] });
    const outcome = offer(card(NEW_CARD));
    const nonce = await shown();
    await cards.answer(TAB, nonce, save("work"));
    expect(await outcome).toEqual({ status: "not-saved" });
    await vi.waitFor(() => expect(closed(nonce)).toBe(true));
    await expect(cards.answer(TAB, nonce, save("work"))).rejects.toThrow("not allowed");
  });

  it("waits for the page to load before showing the card, and gives up on one that never does", async () => {
    const work = wallet("work", "Work");
    await work.unlock.unlock("secret");
    let loaded = false;
    const { offer, told, shown } = setUp({ accounts: [work], loaded: async () => loaded });
    void offer(card(NEW_CARD));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(told).toEqual([]);
    loaded = true;
    expect(await shown()).not.toBe("");

    const never = setUp({ accounts: [work], loaded: async () => false });
    expect(await never.offer(card(NEW_CARD))).toEqual({ status: "not-saved" });
    expect(never.told.filter((t) => t.message.type === "show-save-card")).toEqual([]);
  });

  it("follows a sign-in's redirects: shows again on the site's next pages in its tab", async () => {
    const work = wallet("work", "Work");
    await work.unlock.unlock("secret");
    const { cards, offer, shown, shows } = setUp({ accounts: [work] });
    void offer(card(NEW_CARD));
    const nonce = await shown();
    expect(shows(nonce)).toBe(1);
    cards.pageLoaded(TAB, `https://www.${hostname}/account`);
    expect(shows(nonce)).toBe(2);
    // not in another tab, on another site, or on a page we don't fill (plain http)
    cards.pageLoaded(TAB + 1, `https://${hostname}/`);
    cards.pageLoaded(TAB, "https://other.example/");
    cards.pageLoaded(TAB, `http://${hostname}/`);
    cards.pageLoaded(TAB, undefined);
    expect(shows(nonce)).toBe(2);
  });

  it("follows only the tab's newest card, and only while it asks", async () => {
    const work = wallet("work", "Work");
    await work.unlock.unlock("secret");
    const { cards, offer, shown, shows } = setUp({ accounts: [work] });
    void offer(card(NEW_CARD));
    const first = await shown();
    void offer(card({ ...NEW_CARD, number: "4000056655665556" }));
    await vi.waitFor(async () => expect(await shown()).not.toBe(first));
    const second = await shown();
    cards.pageLoaded(TAB, `https://${hostname}/`);
    expect([shows(first), shows(second)]).toEqual([1, 2]);
    // the newest ended: the one it replaced on the page doesn't come back
    await cards.answer(TAB, second, { choice: "not-now" });
    cards.pageLoaded(TAB, `https://${hostname}/`);
    expect([shows(first), shows(second)]).toEqual([1, 2]);

    const saved = setUp({ accounts: [work] });
    void saved.offer(card(NEW_CARD));
    const nonce = await saved.shown();
    await saved.cards.answer(TAB, nonce, save("work"));
    saved.cards.pageLoaded(TAB, `https://${hostname}/`);
    expect(saved.shows(nonce)).toBe(1);
  });

  it("stops following once its time is up: the user is browsing on, not being redirected", async () => {
    const work = wallet("work", "Work");
    await work.unlock.unlock("secret");
    const { cards, offer, shown, shows } = setUp({ accounts: [work], followMs: 0 });
    void offer(card(NEW_CARD));
    const nonce = await shown();
    cards.pageLoaded(TAB, `https://${hostname}/`);
    expect(shows(nonce)).toBe(1);
  });
});

describe("saving new logins without asking", () => {
  const login = (username: string, password = "pw"): SaveItem => ({
    kind: "login",
    login: { hostname, username, password },
  });
  const vault = async (...logins: { id: string; hostname: string; username: string; password: string }[]) => {
    const work = new MemoryAccount("work", "Work", logins);
    // like Bitwarden: we ask, not the provider
    Object.assign(work.logins.saving, { asksFirst: false });
    await work.unlock.unlock("secret");
    return work;
  };

  it("saves one to the account the card would name, says so once the page has loaded, and closes", async () => {
    const work = await vault();
    // the next page is still loading as it's saved
    let checks = 0;
    const { offer, told, shown, closed, view } = setUp({
      accounts: [work, new MemoryAccount("home", "Home", [])],
      unasked: true,
      loaded: async () => {
        expect(told).toEqual([]);
        return ++checks > 3;
      },
    });
    const outcome = offer(login("ada"));
    const nonce = await shown();
    expect(work.vault).toHaveLength(1);
    expect(view(nonce)).toMatchObject({ phase: "done", result: "saved", in: { account: "work" } });
    expect(await outcome).toMatchObject({ status: "saved" });
    await vi.waitFor(() => expect(closed(nonce)).toBe(true));
  });

  it("still asks with the setting off, about a changed password, a login without a username, or a locked account", async () => {
    const asks = async (work: MemoryAccount, item: SaveItem, unasked = true) => {
      const before = structuredClone(work.vault);
      const { offer, shown, view } = setUp({ accounts: [work], unasked });
      void offer(item);
      expect(view(await shown())).toMatchObject({ phase: "ask" });
      expect(work.vault).toEqual(before);
    };
    await asks(await vault(), login("ada"), false);
    await asks(await vault({ id: "w", hostname, username: "ada", password: "old" }), login("ada", "new"));
    await asks(await vault(), login(""));
    const locked = await vault();
    locked.lock();
    await asks(locked, login("ada"));
  });

  it("asks when it couldn't be saved", async () => {
    const work = await vault();
    vi.spyOn(work.logins.saving as NonNullable<typeof work.logins.saving>, "save").mockRejectedValue(
      new Error("offline"),
    );
    const { offer, shown, view } = setUp({ accounts: [work], unasked: true });
    void offer(login("ada"));
    expect(view(await shown())).toMatchObject({ phase: "ask" });
  });

  it("asks again after a few on a site in an hour, so a page can't fill the vault unseen", async () => {
    const work = await vault();
    const { offer, shown, view } = setUp({ accounts: [work], unasked: true });
    for (const name of ["a", "b", "c"]) await offer(login(name));
    expect(work.vault).toHaveLength(3);
    void offer(login("d"));
    await vi.waitFor(async () => expect(view(await shown())).toMatchObject({ phase: "ask" }));
    expect(work.vault).toHaveLength(3);
  });

  it("leaves a site the user said never to save for alone", async () => {
    const work = await vault();
    const { never, offer, told } = setUp({ accounts: [work], unasked: true });
    never.push(`login:${hostname}`);
    expect(await offer(login("ada"))).toEqual({ status: "not-saved" });
    expect(work.vault).toEqual([]);
    expect(told).toEqual([]);
  });
});
