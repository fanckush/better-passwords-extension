import { describe, expect, it } from "vitest";
import { SAVE_TO_ALL } from "../../src/accounts/save-to.ts";
import type { LoginToSave, SaveOutcome, SettledSave } from "../../src/accounts/types.ts";
import type { ContentMessage, SaveCardAnswer } from "../../src/messages.ts";
import { offerSave, settled } from "../../src/saving/offer-save.ts";
import { type AllRowView, type SaveItem, Saving } from "../../src/saving/plan.ts";
import { SaveCards } from "../../src/saving/save-cards.ts";
import { MemoryAccount } from "../support/memory-account.ts";

// "All accounts" (docs/saving.md): what an account can do decides its row, never which provider it
// is, so accounts here are described by that. Every mix of two accounts, and of three, goes through
// the real plan and card.

const TAB = 7;
const hostname = "example.com";
const item: SaveItem = { kind: "login", login: { hostname, username: "ada", password: "new-pass" } };

/**
 * "plain" changes saved passwords (Bitwarden); "adds" can only add logins (Strongbox); "asks" asks
 * the user itself and can't tell whether a saved password is the same (Apple Passwords).
 */
const KINDS = ["plain", "adds", "asks"] as const;
const STATES = ["unlocked", "locked", "unavailable"] as const;
const SAVED = ["nothing", "same", "other"] as const;
interface Setup {
  kind: (typeof KINDS)[number];
  state: (typeof STATES)[number];
  saved: (typeof SAVED)[number];
}

const describeSetup = ({ kind, state, saved }: Setup) => `${kind}/${state}/${saved}`;

/** An account as `setup` says; `answer`: what the user says when it asks them itself. */
async function accountOf(
  setup: Setup,
  id: string,
  answer: () => Promise<SettledSave> = async () => ({ status: "saved", username: "ada", confirmed: true }),
) {
  const vault =
    setup.saved === "nothing"
      ? []
      : [{ id: "l1", hostname, username: "ada", password: setup.saved === "same" ? "new-pass" : "old-pass" }];
  const account = new MemoryAccount(id, id, vault);
  const { saving } = account.logins;
  const { change, save } = saving;
  if (setup.kind === "adds") Object.assign(saving, { updates: false });
  if (setup.kind === "asks") {
    Object.assign(saving, {
      asksFirst: true,
      comparesPasswords: false,
      change: async (login: LoginToSave) => {
        const found = await change(login);
        return found.kind === "new" ? found : { ...found, kind: "update" };
      },
      save: async (login: LoginToSave, tab: { tabId: number }): Promise<SaveOutcome> => {
        const had = (await change(login)).kind !== "new";
        const outcome = await save(login, tab);
        return had
          ? ({ ...(outcome as SettledSave), confirmed: false } as SaveOutcome)
          : { status: "asking", settle: answer };
      },
    });
  }
  if (setup.state === "unlocked") await account.unlock.unlock("secret");
  if (setup.state === "unavailable") account.makeUnavailable();
  return account;
}

/** Cards over `accounts`, with all of them picked to save to. */
function open(accounts: MemoryAccount[], { never = [] as string[], answerMs = 60_000, asked = false } = {}) {
  const told: ContentMessage[] = [];
  const unlocks: string[] = [];
  let picked: string | undefined = SAVE_TO_ALL;
  const saving = new Saving({ all: accounts, ready: Promise.resolve() }, async () => picked);
  const listeners = new Set<() => void>();
  const cards = new SaveCards({
    tell: async (_, message) => void told.push(message),
    loaded: async () => true,
    // all accounts always ask, with this on too
    saveWithoutAsking: async () => true,
    unlock: async (account) => void unlocks.push(account),
    onAccountsChanged: (listener) => {
      listeners.add(listener);
      for (const account of accounts) account.onChange(listener);
      return () => {};
    },
    neverSites: { get: async () => never, add: async (_, site) => void never.push(site) },
    timing: { answerMs, loadMs: 50, pollMs: 1, doneMs: 0, afterUnlockMs: 0, followMs: 10_000 },
  });
  let outcome: SettledSave | undefined;
  void offerSave(saving, item, { hostname, tab: { tabId: TAB }, prompt: cards.prompt(TAB), asked })
    .then(settled)
    .then((done) => {
      outcome = done;
    });
  const nonce = () => {
    const shown = told.find((m) => m.type === "show-save-card");
    return shown && "nonce" in shown ? shown.nonce : undefined;
  };
  const view = () => cards.details(TAB, nonce() ?? "").view;
  return {
    told,
    unlocks,
    never,
    outcome: () => outcome,
    shown: () => nonce() !== undefined,
    closed: () => told.some((m) => m.type === "save-card-close"),
    view,
    details: () => cards.details(TAB, nonce() ?? ""),
    rows: (): AllRowView[] => {
      const now = view();
      if (now.phase !== "all") throw new Error(`the card shows ${now.phase}`);
      return now.rows;
    },
    states: () => {
      const now = view();
      return now.phase === "all" ? now.rows.map((row) => row.progress ?? row.check) : now.phase;
    },
    answer: (answer: SaveCardAnswer) => cards.answer(TAB, nonce() ?? "", answer),
    loadPage: (url: string) => cards.pageLoaded(TAB, url),
    remove: (account: MemoryAccount) => {
      accounts.splice(accounts.indexOf(account), 1);
      for (const listener of listeners) listener();
    },
    pick: (account: string) => {
      picked = account;
      for (const listener of listeners) listener();
    },
  };
}

/** Everything already on its way happens. */
async function idle() {
  for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Walks one mix of accounts to its end, checking what must hold at each step. */
async function walk(setups: Setup[]) {
  const mix = setups.map(describeSetup).join(" + ");
  const accounts = await Promise.all(setups.map((setup, i) => accountOf(setup, `a${i}`)));
  const card = open(accounts);
  await idle();
  const each = setups.map((setup, i) => ({ ...setup, account: accounts[i] as MemoryAccount }));
  const usable = each.filter((a) => a.state !== "unavailable");
  const written = () => each.filter((a) => a.account.saved.length > 0).map((a) => a.account.id);

  if (usable.length === 0) {
    expect(card.shown(), mix).toBe(false);
    expect(written(), mix).toEqual([]);
    expect(card.outcome(), mix).toEqual({ status: "not-saved" });
    return;
  }

  // asked unless every account has it, as far as it can tell
  const has = (a: (typeof each)[number]) => a.saved === "same" || (a.kind === "asks" && a.saved === "other");
  const asks = usable.some((a) => a.state === "locked" || !has(a));
  expect(card.shown(), mix).toBe(asks);
  const compared = each.filter((a) => a.kind === "asks" && a.state === "unlocked" && a.saved !== "nothing");
  if (!asks) {
    // only an account that can't compare the password gets it: the provider does
    expect(written(), mix).toEqual(compared.map((a) => a.account.id));
    return;
  }
  expect(written(), `${mix}: before any answer`).toEqual([]);
  expect(card.rows().map((row) => row.to.account)).toEqual(each.map((a) => a.account.id));

  // the lazy way first, where it's offered: never to a locked account
  const locked = usable.filter((a) => a.state === "locked");
  if (locked.length > 0) {
    await card.answer({ choice: "save-all" });
    await idle();
    expect(written(), `${mix}: all, with some locked`).toEqual([]);
    for (const { account } of locked) {
      await card.answer({ choice: "unlock", account: account.id });
      expect(card.unlocks.at(-1), mix).toBe(account.id);
      await account.unlock.unlock("secret");
      await idle();
    }
  }
  if (!card.closed()) {
    const stillAsks = usable.some((a) => !has(a));
    if (stillAsks) expect(written(), `${mix}: unlocked, before the answer`).toEqual([]);
    await card.answer({ choice: "save-all" });
    await idle();
  }

  // where it can't be changed from here, the user is given the password, and says when they're done
  const byHand = usable.filter((a) => a.kind === "adds" && a.saved === "other");
  expect(card.closed(), `${mix}: closes by itself`).toBe(byHand.length === 0);
  if (byHand.length > 0) {
    expect(card.details().copy, mix).toBe("new-pass");
    // never tried there: it isn't a failure
    for (const { account } of byHand) {
      expect(
        card.rows().find((row) => row.to.account === account.id),
        mix,
      ).not.toHaveProperty("progress");
    }
    await card.answer({ choice: "not-now" });
    await idle();
  }

  for (const a of each) {
    const { account, saved, kind, state } = a;
    const touched = state !== "unavailable" && !(kind === "adds" && saved === "other");
    const passwords = account.vault.map((login) => login.password);
    if (!touched)
      expect(passwords, mix).toEqual(saved === "nothing" ? [] : [saved === "same" ? "new-pass" : "old-pass"]);
    else expect(passwords, `${mix}: ${account.id}`).toEqual(["new-pass"]);
    // once at most, and not at all where it was as is, unless that can't be told
    const needed = touched && (saved !== "same" || kind === "asks");
    expect(account.saved.length, `${mix}: ${account.id}`).toBe(needed ? 1 : 0);
  }
  const sure = usable.every((a) =>
    a.kind === "asks" ? a.saved === "nothing" : !(a.kind === "adds" && a.saved === "other"),
  );
  const any = sure || usable.some((a) => a.account.saved.length > 0);
  expect(card.outcome(), mix).toEqual(
    any ? { status: "saved", username: "ada", confirmed: sure } : { status: "not-saved" },
  );
}

const ALL: Setup[] = KINDS.flatMap((kind) => STATES.flatMap((state) => SAVED.map((saved) => ({ kind, state, saved }))));

describe("saving to all accounts", () => {
  it("holds for every mix of two accounts", async () => {
    await Promise.all(ALL.flatMap((a) => ALL.map((b) => walk([a, b]))));
  });

  it("holds for every mix of three accounts", async () => {
    for (const a of ALL) await Promise.all(ALL.flatMap((b) => ALL.map((c) => walk([a, b, c]))));
  }, 120_000);

  const plain = (state: Setup["state"], saved: Setup["saved"]): Setup => ({ kind: "plain", state, saved });
  const asker = (state: Setup["state"], saved: Setup["saved"]): Setup => ({ kind: "asks", state, saved });

  it("saves to the unlocked ones only when the user says so, keeping a password not everywhere unconfirmed", async () => {
    const a = await accountOf(plain("unlocked", "nothing"), "a");
    const b = await accountOf(plain("locked", "nothing"), "b");
    const card = open([a, b]);
    await idle();
    expect(card.states()).toEqual(["new", "locked"]);
    await card.answer({ choice: "save-unlocked" });
    await idle();
    expect(a.saved).toHaveLength(1);
    expect(b.saved).toHaveLength(0);
    expect(card.closed()).toBe(true);
    expect(card.outcome()).toEqual({ status: "saved", username: "ada", confirmed: false });
  });

  it("shows one that fails without stopping the others, and tries only that one again", async () => {
    const a = await accountOf(plain("unlocked", "nothing"), "a");
    const b = await accountOf(plain("unlocked", "nothing"), "b");
    const { save } = a.logins.saving;
    Object.assign(a.logins.saving, { save: async () => Promise.reject(new Error("offline")) });
    const card = open([a, b]);
    await idle();
    await card.answer({ choice: "save-all" });
    await idle();
    expect(card.states()).toEqual(["failed", "saved"]);
    expect(card.rows()[0]?.error).toBe("offline");
    expect(card.closed()).toBe(false);
    await expect(card.answer({ choice: "retry", account: "b" })).rejects.toThrow("not allowed");
    Object.assign(a.logins.saving, { save });
    await card.answer({ choice: "retry", account: "a" });
    await idle();
    expect([a.saved.length, b.saved.length]).toEqual([1, 1]);
    expect(card.closed()).toBe(true);
    expect(card.outcome()).toMatchObject({ confirmed: true });
  });

  it("says which one is missing when the user leaves it at that", async () => {
    const a = await accountOf(plain("unlocked", "nothing"), "a");
    const b = await accountOf(plain("unlocked", "nothing"), "b");
    Object.assign(b.logins.saving, { save: async () => Promise.reject(new Error("offline")) });
    const card = open([a, b]);
    await idle();
    await card.answer({ choice: "save-all" });
    await idle();
    await card.answer({ choice: "not-now" });
    await idle();
    expect(card.outcome()).toEqual({ status: "saved", username: "ada", confirmed: false });
  });

  it("writes nothing to one that locks before or during the save, asking to unlock it again", async () => {
    const a = await accountOf(plain("unlocked", "nothing"), "a");
    const b = await accountOf(plain("unlocked", "nothing"), "b");
    const card = open([a, b]);
    await idle();
    b.lock();
    await card.answer({ choice: "save-all" });
    await idle();
    expect([a.saved.length, b.saved.length]).toEqual([0, 0]);
    expect(card.states()).toEqual(["new", "locked"]);

    await b.unlock.unlock("secret");
    await idle();
    const { save } = a.logins.saving;
    Object.assign(a.logins.saving, {
      save: async (login: LoginToSave, tab: { tabId: number }) => {
        b.lock();
        return save(login, tab);
      },
    });
    await card.answer({ choice: "save-all" });
    await idle();
    expect([a.saved.length, b.saved.length]).toEqual([1, 0]);
    expect(card.states()).toEqual(["saved", "locked"]);
    expect(card.closed()).toBe(false);
    await b.unlock.unlock("secret");
    await idle();
    await card.answer({ choice: "save-all" });
    await idle();
    expect([a.saved.length, b.saved.length]).toEqual([1, 1]);
  });

  it("doesn't count one that locks during the save among those the user left out", async () => {
    const a = await accountOf(plain("unlocked", "nothing"), "a");
    const b = await accountOf(plain("unlocked", "nothing"), "b");
    const c = await accountOf(plain("locked", "nothing"), "c");
    const { save } = a.logins.saving;
    Object.assign(a.logins.saving, {
      save: async (login: LoginToSave, tab: { tabId: number }) => {
        b.lock();
        return save(login, tab);
      },
    });
    const card = open([a, b, c]);
    await idle();
    await card.answer({ choice: "save-unlocked" });
    await idle();
    expect(card.states()).toEqual(["saved", "locked", "locked"]);
    expect(card.closed()).toBe(false);
  });

  it("asks again about one that turned out to have it with another password", async () => {
    const a = await accountOf(plain("unlocked", "nothing"), "a");
    const b = await accountOf(plain("unlocked", "nothing"), "b");
    const card = open([a, b]);
    await idle();
    // a sync brings it just before the answer
    b.vault.push({ id: "synced", hostname, username: "ada", password: "older" });
    await card.answer({ choice: "save-all" });
    await idle();
    expect(card.states()).toEqual(["saved", "changed"]);
    expect(b.vault[0]?.password).toBe("older");
    await card.answer({ choice: "save-all" });
    await idle();
    expect(b.vault[0]?.password).toBe("new-pass");
    expect(a.saved).toHaveLength(1);
    expect(card.closed()).toBe(true);
  });

  it("drops a removed account, and asks as usual with one left", async () => {
    const a = await accountOf(plain("unlocked", "nothing"), "a");
    const b = await accountOf(plain("locked", "nothing"), "b");
    const c = await accountOf(plain("locked", "nothing"), "c");
    const card = open([a, b, c]);
    await idle();
    card.remove(c);
    await idle();
    expect(card.rows().map((row) => row.to.account)).toEqual(["a", "b"]);
    card.remove(b);
    await idle();
    expect(card.view()).toMatchObject({ phase: "ask", plan: { step: "new", to: { account: "a" } } });
    await card.answer({ choice: "save", account: "a" });
    await idle();
    expect(a.saved).toHaveLength(1);
  });

  it("ends with what's saved when the others are removed, or one account is picked meanwhile", async () => {
    for (const change of ["remove", "pick"] as const) {
      const a = await accountOf(plain("unlocked", "nothing"), "a");
      const b = await accountOf(plain("unlocked", "nothing"), "b");
      Object.assign(b.logins.saving, { save: async () => Promise.reject(new Error("offline")) });
      const card = open([a, b]);
      await idle();
      await card.answer({ choice: "save-all" });
      await idle();
      if (change === "remove") card.remove(b);
      else card.pick("a");
      await idle();
      expect(card.closed(), change).toBe(true);
      expect(card.outcome(), change).toMatchObject({ status: "saved" });
    }
  });

  it("waits for a provider that asks the user itself, last, and says when they said no", async () => {
    let say: (done: SettledSave) => void = () => {};
    const answer = () => new Promise<SettledSave>((resolve) => (say = resolve));
    const a = await accountOf(asker("unlocked", "nothing"), "a", answer);
    const b = await accountOf(plain("unlocked", "nothing"), "b");
    const order: string[] = [];
    for (const account of [a, b]) {
      const { save } = account.logins.saving;
      Object.assign(account.logins.saving, {
        save: (login: LoginToSave, tab: { tabId: number }) => {
          order.push(account.id);
          return save(login, tab);
        },
      });
    }
    const card = open([a, b], { answerMs: 20 });
    await idle();
    await card.answer({ choice: "save-all" });
    await idle();
    expect(order).toEqual(["b", "a"]);
    expect(card.states()).toEqual(["asking", "saved"]);
    // longer than a card waits for an answer: the provider's dialog is still up
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(card.closed()).toBe(false);
    say({ status: "not-saved" });
    await idle();
    expect(card.states()).toEqual(["failed", "saved"]);
  });

  it("stays quiet about new logins on a site the user said never to, but not about a changed one", async () => {
    const quiet = open(
      [await accountOf(plain("unlocked", "nothing"), "a"), await accountOf(plain("locked", "same"), "b")],
      { never: [hostname] },
    );
    await idle();
    expect(quiet.shown()).toBe(false);
    expect(quiet.outcome()).toEqual({ status: "not-saved" });

    const a = await accountOf(plain("unlocked", "nothing"), "a");
    const b = await accountOf(plain("unlocked", "other"), "b");
    const asked = open([a, b], { never: [hostname] });
    await idle();
    expect(asked.rows().map((row) => row.to.account)).toEqual(["b"]);
    await asked.answer({ choice: "save-all" });
    await idle();
    expect([a.saved.length, b.saved.length]).toEqual([0, 1]);
    expect(asked.closed()).toBe(true);
  });

  it("asks on such a site when the user asked for the save themselves (the popup)", async () => {
    const accounts = [
      await accountOf(plain("unlocked", "nothing"), "a"),
      await accountOf(plain("locked", "same"), "b"),
    ];
    const card = open(accounts, { never: [hostname], asked: true });
    await idle();
    expect(card.states()).toEqual(["new", "locked"]);
  });

  it("offers never unless one has it with another password, and keeps it", async () => {
    const changed = open([
      await accountOf(plain("unlocked", "other"), "a"),
      await accountOf(plain("unlocked", "nothing"), "b"),
    ]);
    await idle();
    expect(changed.view()).toMatchObject({ never: false });
    await changed.answer({ choice: "never" });
    expect(changed.never).toEqual([]);

    const fresh = open([
      await accountOf(plain("unlocked", "nothing"), "a"),
      await accountOf(plain("locked", "nothing"), "b"),
    ]);
    await idle();
    expect(fresh.view()).toMatchObject({ never: true });
    await fresh.answer({ choice: "never" });
    expect(fresh.never).toEqual([hostname]);
  });

  it("saves nothing when ignored, and comes along to the next page of a sign-in", async () => {
    const a = await accountOf(plain("unlocked", "nothing"), "a");
    const b = await accountOf(plain("locked", "nothing"), "b");
    const card = open([a, b], { answerMs: 100 });
    await idle();
    card.loadPage(`https://${hostname}/welcome`);
    await idle();
    expect(card.told.filter((m) => m.type === "show-save-card")).toHaveLength(2);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(card.closed()).toBe(true);
    expect(a.saved).toHaveLength(0);
    expect(card.outcome()).toEqual({ status: "not-saved" });
  });

  it("only takes answers the card offers", async () => {
    const card = open([
      await accountOf(plain("unlocked", "nothing"), "a"),
      await accountOf(plain("locked", "nothing"), "b"),
    ]);
    await idle();
    for (const answer of [
      { choice: "save", account: "a" },
      { choice: "unlock", account: "a" },
      { choice: "unlock", account: "elsewhere" },
      { choice: "retry", account: "b" },
      { choice: "elsewhere" },
    ] as const) {
      await expect(card.answer(answer), answer.choice).rejects.toThrow("not allowed");
    }
  });
});
