// What the background remembers per tab, fed the browser's events in the orders they really come
// in, the awkward ones on purpose: the next page loading before the settings are read, the URL
// changing before the page's last message arrives, a content script not listening yet.

import { afterEach, describe, expect, it, vi } from "vitest";
import { type FoundLogin, itemRef } from "../../src/accounts/registry.ts";
import { SAVE_TO_ALL } from "../../src/accounts/save-to.ts";
import {
  CHOSEN_LOGIN_MS,
  SENT_LOGIN_MS,
  SIGN_IN_STATE_RETRY_MS,
  TabMemory,
  type TabMemoryDeps,
} from "../../src/background/tab-memory.ts";
import type { SignInState } from "../../src/messages.ts";
import { type AskPlan, NOT_SAVED, type SaveFlow } from "../../src/saving/offer-save.ts";
import { type AllPlan, Saving } from "../../src/saving/plan.ts";
import { MemoryAccount, type MemoryCard, type MemoryLogin } from "../support/memory-account.ts";

const TAB = 1;
const FRAME = 0;
const SITE = "example.com";
const card = (number = "4111111111111111", code = "123") => ({ holder: "Ada", number, code });

interface Options {
  vault?: MemoryLogin[];
  cards?: MemoryCard[];
  unlocked?: boolean;
  /** Like Apple Passwords, whose provider (macOS) asks the user itself: no card on the page. */
  asksFirst?: boolean;
  /** What the user answers on the page's save card. */
  answer?: "save" | "not-now";
  /** Other accounts, with "All accounts" picked to save to. */
  others?: MemoryAccount[];
}

/** A background with one account, the page's answers, and what the user is asked. */
async function background({
  vault = [],
  cards,
  unlocked = true,
  asksFirst = true,
  answer = "save",
  others,
}: Options = {}) {
  const account = new MemoryAccount("apple", "Apple Passwords", vault, "secret", cards);
  Object.assign(account.logins.saving, { asksFirst });
  if (unlocked) await account.unlock.unlock("secret");
  const saving = new Saving({ all: [account, ...(others ?? [])], ready: Promise.resolve() }, async () =>
    others ? SAVE_TO_ALL : undefined,
  );
  const askedForAll: { flow: SaveFlow; plan: AllPlan }[] = [];
  const asked: { plan: AskPlan; subject: ReturnType<SaveFlow["subject"]> }[] = [];
  /** What the tab's page says when asked; change it as the page changes. */
  const page = {
    signIn: "moved-on" as SignInState | undefined,
    /** The generated password's username as the form has it now; undefined: no page to ask. */
    username: undefined as string | undefined,
  };
  const saved: string[] = [];
  const settings = { cards: true, offers: { new: true, update: true } };
  const deps: TabMemoryDeps = {
    saving,
    usernames: async (hostname) => account.vault.filter((l) => l.hostname === hostname).map((l) => l.username),
    cardsOn: async () => settings.cards,
    offersFor: async () => settings.offers,
    prompt: () => async (flow, plan) => {
      if (plan.step === "all") {
        askedForAll.push({ flow, plan });
        return answer === "save" ? { status: "saved", username: "", confirmed: true } : NOT_SAVED;
      }
      asked.push({ plan, subject: flow.subject(plan) });
      if (answer === "not-now" || plan.to.state !== "ready") return NOT_SAVED;
      const result = await flow.write(plan.to.account, plan.step);
      return result.status === "written" ? result.outcome : NOT_SAVED;
    },
    signInState: vi.fn(async () => page.signIn),
    formUsername: vi.fn(async () => page.username),
    tellSaved: (_tab, _frame, password) => saved.push(password),
  };
  const memory = new TabMemory(deps);
  return { account, memory, deps, page, asked, askedForAll, saved, settings };
}

const logins = (account: MemoryAccount) => account.saved.map(({ username, password }) => ({ username, password }));

afterEach(() => {
  vi.useRealTimers();
});

describe("a generated password", () => {
  async function filled(options: Options = {}, username = "new@example.com", password = "Gen-1") {
    const bg = await background(options);
    bg.memory.generatedFilled(TAB, { hostname: SITE, password, username, frameId: FRAME });
    return bg;
  }

  it("is saved with the form's username once the tab moves on (a form that navigates, or Enter)", async () => {
    const { account, memory, saved } = await filled();
    expect(account.saved).toEqual([]);
    await memory.tabUpdated(TAB, { status: "loading" });
    expect(logins(account)).toEqual([{ username: "new@example.com", password: "Gen-1" }]);
    // the field is told: it says it's saved
    expect(saved).toEqual(["Gen-1"]);
  });

  it("is saved when its field goes away without a new page (a dialog closes, or is dismissed)", async () => {
    const { account, memory } = await filled();
    await memory.generatedFormGone(TAB, SITE, "dialog@example.com");
    expect(logins(account)).toEqual([{ username: "dialog@example.com", password: "Gen-1" }]);
  });

  it("is asked about once, however often the page moves on after, even if declined", async () => {
    const { memory, asked } = await filled({ asksFirst: false, answer: "not-now" });
    await memory.tabUpdated(TAB, { url: `https://${SITE}/welcome` });
    await memory.tabUpdated(TAB, { status: "loading" });
    await memory.generatedFormGone(TAB, SITE, "new@example.com");
    expect(asked).toHaveLength(1);
  });

  it("is offered with the offers after signing in turned off: nothing else has it", async () => {
    const { account, memory, settings } = await filled();
    settings.offers = { new: false, update: false };
    await memory.tabUpdated(TAB, { status: "loading" });
    expect(account.saved).toHaveLength(1);
  });

  it("goes with the username typed after it was filled", async () => {
    const { account, memory } = await filled({}, "");
    memory.generatedUsername(TAB, SITE, "typed@example.com");
    // another site's page in the tab says nothing about this one's form
    memory.generatedUsername(TAB, "elsewhere.test", "other@example.com");
    await memory.tabUpdated(TAB, { status: "loading" });
    expect(logins(account)).toEqual([{ username: "typed@example.com", password: "Gen-1" }]);
  });

  it("asks the page for the username as the URL changes: one changed just before may not have come in yet", async () => {
    // the user fixed the email and clicked Create: the URL changed before the page's message came
    const { account, memory, page } = await filled({}, "old@example.com");
    page.username = "renamed@example.com";
    await memory.tabUpdated(TAB, { url: `https://${SITE}/welcome` });
    // the late message changes nothing now
    memory.generatedUsername(TAB, SITE, "renamed@example.com");
    expect(logins(account)).toEqual([{ username: "renamed@example.com", password: "Gen-1" }]);
  });

  it("goes with the username the page last told when the page is gone and can't say", async () => {
    const { account, memory, deps } = await filled({}, "told@example.com");
    vi.mocked(deps.formUsername).mockRejectedValue(new Error("Receiving end does not exist"));
    await memory.tabUpdated(TAB, { status: "loading" });
    expect(logins(account)).toEqual([{ username: "told@example.com", password: "Gen-1" }]);
  });

  it("isn't saved over by an older one's answer when a newer one was filled meanwhile", async () => {
    const { account, memory, deps } = await filled({}, "first@example.com", "Gen-1");
    let answer: (username: string) => void = () => {};
    vi.mocked(deps.formUsername).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const moving = memory.tabUpdated(TAB, { url: `https://${SITE}/step-2` });
    memory.generatedFilled(TAB, { hostname: SITE, password: "Gen-2", username: "second@example.com", frameId: 0 });
    answer("first@example.com");
    await moving;
    expect(account.saved).toEqual([]);
    await memory.tabUpdated(TAB, { status: "loading" });
    expect(logins(account)).toEqual([{ username: "second@example.com", password: "Gen-2" }]);
  });

  it("stays in the popup's list until a save is confirmed, the newest one per tab", async () => {
    const { memory } = await filled({ answer: "not-now", asksFirst: false }, "a@example.com", "Gen-1");
    memory.generatedFilled(TAB, { hostname: SITE, password: "Gen-2", username: "a@example.com", frameId: 0 });
    expect(memory.unconfirmed(SITE)).toEqual([{ id: expect.any(String), username: "a@example.com" }]);
    expect(memory.unconfirmed("elsewhere.test")).toEqual([]);
    // Not Now on the page: still listed
    await memory.tabUpdated(TAB, { status: "loading" });
    expect(memory.unconfirmed(SITE)).toHaveLength(1);
    const [entry] = memory.unconfirmed(SITE);
    // saved from the popup: off the list
    expect(await memory.saveUnconfirmed(TAB, entry?.id ?? "", SITE)).toEqual({
      saved: true,
      account: "Apple Passwords",
    });
    expect(memory.unconfirmed(SITE)).toEqual([]);
    await expect(memory.saveUnconfirmed(TAB, entry?.id ?? "", SITE)).rejects.toThrow();
  });

  it("is saved from the popup's list to all accounts by the card on the page, never or not", async () => {
    const others = [new MemoryAccount("work", "Work", [])];
    const { memory, account, askedForAll } = await filled({ asksFirst: false, others }, "a@example.com", "Gen-1");
    const [entry] = memory.unconfirmed(SITE);
    expect(await memory.saveUnconfirmed(TAB, entry?.id ?? "", SITE)).toEqual({
      saved: false,
      account: "",
      onPage: true,
    });
    await vi.waitFor(() => expect(memory.unconfirmed(SITE)).toEqual([]));
    expect(askedForAll).toHaveLength(1);
    expect(askedForAll[0]?.flow.asked).toBe(true);
    expect(askedForAll[0]?.plan.rows.map((row) => row.check)).toEqual(["new", "locked"]);
    expect(account.saved).toEqual([]);
  });

  it("is asked about on the page that loads next for an account that doesn't ask itself", async () => {
    const { account, memory, asked } = await filled({ asksFirst: false });
    await memory.tabUpdated(TAB, { status: "loading" });
    expect(asked.map((a) => [a.plan.step, a.subject])).toEqual([
      ["new", { kind: "login", username: "new@example.com" }],
    ]);
    expect(account.saved).toHaveLength(1);
  });

  it("replacing a saved password updates that login, and the field is told it's saved", async () => {
    const vault = [{ id: "u", hostname: SITE, username: "e2e-user", password: "old" }];
    const { account, memory, saved } = await filled({ vault }, "e2e-user");
    await memory.generatedFormGone(TAB, SITE, "e2e-user");
    expect(account.vault[0]?.password).toBe("Gen-1");
    expect(saved).toEqual(["Gen-1"]);
  });

  it("is forgotten when an account locks, or the tab closes", async () => {
    const { account, memory } = await filled();
    memory.forgetAll();
    await memory.tabUpdated(TAB, { status: "loading" });
    expect(memory.unconfirmed(SITE)).toEqual([]);
    memory.generatedFilled(TAB, { hostname: SITE, password: "Gen-2", username: "a@example.com", frameId: 0 });
    memory.tabClosed(TAB);
    await memory.generatedFormGone(TAB, SITE, "a@example.com");
    expect(account.saved).toEqual([]);
  });

  it("can be read back for its field's menu, in its tab and on its site only, until locked", async () => {
    const { memory } = await filled({}, "a@example.com", "Gen-1");
    expect(memory.filledPassword(TAB, SITE)).toBe("Gen-1");
    expect(memory.filledPassword(2, SITE)).toBeUndefined();
    expect(memory.filledPassword(TAB, "elsewhere.test")).toBeUndefined();
    expect(memory.filledPassword(2, undefined)).toBeUndefined();
    memory.forgetAll();
    expect(memory.filledPassword(TAB, SITE)).toBeUndefined();
  });

  it("offered in a menu is picked by that menu's nonce, in that tab only", async () => {
    const { memory } = await background();
    const passwords = { strong: { password: "S", strength: "strong" as const } };
    memory.generatedForMenu(TAB, "n1", passwords);
    expect(memory.menuPasswords(TAB, "n1")).toBe(passwords);
    expect(memory.menuPasswords(2, "n1")).toBeUndefined();
    memory.tabClosed(TAB);
    expect(memory.menuPasswords(TAB, "n1")).toBeUndefined();
  });
});

describe("a reset form's new password, which has no username", () => {
  const vault = [
    { id: "a", hostname: SITE, username: "alice@example.com", password: "pa" },
    { id: "b", hostname: SITE, username: "bob@example.com", password: "pb" },
  ];

  it("is for the login chosen on the forgot-password form, in any tab, and only once", async () => {
    const { account, memory } = await background({ vault });
    memory.loginChosen(2, SITE, "bob@example.com", itemRef("apple", "b"));
    // the link opened a new tab
    const forWhom = await memory.accountFor(SITE);
    expect(forWhom).toBe("bob@example.com");
    memory.generatedFilled(TAB, { hostname: SITE, password: "Gen-1", account: forWhom, username: "", frameId: 0 });
    await memory.tabUpdated(TAB, { status: "loading" });
    expect(account.vault.find((l) => l.username === "bob@example.com")?.password).toBe("Gen-1");
    // used up: a later reset doesn't guess
    expect(await memory.accountFor(SITE)).toBeUndefined();
  });

  it("guesses nothing with several logins and none chosen, the site's only one otherwise", async () => {
    expect(await (await background({ vault })).memory.accountFor(SITE)).toBeUndefined();
    expect(await (await background({ vault: vault.slice(0, 1) })).memory.accountFor(SITE)).toBe("alice@example.com");
  });

  it("forgets a choice ten minutes on", async () => {
    vi.useFakeTimers();
    const { memory } = await background({ vault });
    memory.loginChosen(TAB, SITE, "bob@example.com", itemRef("apple", "b"));
    vi.advanceTimersByTime(CHOSEN_LOGIN_MS);
    expect(memory.chosenLogin(SITE)).toBeUndefined();
  });
});

describe("a login sent with a form", () => {
  it("is saved once the next page has loaded and gone past the sign-in", async () => {
    const { account, memory, deps } = await background();
    memory.loginSent(TAB, 3, SITE, "new@example.com", "typed-1");
    await memory.tabUpdated(TAB, { status: "loading" });
    expect(account.saved).toEqual([]);
    await memory.tabUpdated(TAB, { status: "complete" });
    expect(logins(account)).toEqual([{ username: "new@example.com", password: "typed-1" }]);
    // asked of the frame it came from
    expect(deps.signInState).toHaveBeenCalledWith(TAB, 3);
  });

  it("is saved when its field goes away without a new page", async () => {
    const { account, memory } = await background();
    memory.loginSent(TAB, FRAME, SITE, "spa@example.com", "typed-2");
    await memory.loginFormGone(TAB);
    expect(logins(account)).toEqual([{ username: "spa@example.com", password: "typed-2" }]);
  });

  it("isn't saved when the next page asks for the password again, or it was typed over", async () => {
    const { account, memory, page } = await background();
    page.signIn = "failed";
    memory.loginSent(TAB, FRAME, SITE, "wrong@example.com", "not-it");
    await memory.tabUpdated(TAB, { status: "complete" });
    page.signIn = "moved-on";
    await memory.tabUpdated(TAB, { status: "complete" });
    memory.loginSent(TAB, FRAME, SITE, "wrong@example.com", "not-it-either");
    memory.loginEdited(TAB);
    await memory.tabUpdated(TAB, { status: "complete" });
    expect(account.saved).toEqual([]);
  });

  it("waits while the page still shows its field, and is saved once it goes", async () => {
    const { account, memory, page } = await background();
    page.signIn = "watching";
    memory.loginSent(TAB, FRAME, SITE, "slow@example.com", "typed-3");
    await memory.tabUpdated(TAB, { status: "complete" });
    expect(account.saved).toEqual([]);
    page.signIn = "moved-on";
    await memory.loginFormGone(TAB);
    expect(account.saved).toHaveLength(1);
  });

  it("asks again a page whose content script isn't listening yet", async () => {
    vi.useFakeTimers();
    const { account, memory, deps } = await background();
    vi.mocked(deps.signInState)
      .mockRejectedValueOnce(new Error("Receiving end does not exist"))
      .mockResolvedValueOnce(undefined);
    memory.loginSent(TAB, FRAME, SITE, "late@example.com", "typed-4");
    const saving = memory.tabUpdated(TAB, { status: "complete" });
    await vi.advanceTimersByTimeAsync(2 * SIGN_IN_STATE_RETRY_MS);
    await saving;
    expect(deps.signInState).toHaveBeenCalledTimes(3);
    expect(account.saved).toHaveLength(1);
  });

  it("gives up on a page that never answers", async () => {
    vi.useFakeTimers();
    const { account, memory, deps, page } = await background();
    page.signIn = undefined;
    memory.loginSent(TAB, FRAME, SITE, "gone@example.com", "typed-5");
    const saving = memory.tabUpdated(TAB, { status: "complete" });
    await vi.advanceTimersByTimeAsync(10 * SIGN_IN_STATE_RETRY_MS);
    await saving;
    expect(deps.signInState).toHaveBeenCalledTimes(5);
    expect(account.saved).toEqual([]);
  });

  it("is forgotten a minute on, or when an account locks, or the tab closes", async () => {
    vi.useFakeTimers();
    const { account, memory } = await background();
    memory.loginSent(TAB, FRAME, SITE, "a@example.com", "p1");
    await vi.advanceTimersByTimeAsync(SENT_LOGIN_MS);
    await memory.tabUpdated(TAB, { status: "complete" });
    memory.loginSent(TAB, FRAME, SITE, "a@example.com", "p2");
    memory.forgetAll();
    await memory.tabUpdated(TAB, { status: "complete" });
    memory.loginSent(TAB, FRAME, SITE, "a@example.com", "p3");
    memory.tabClosed(TAB);
    await memory.tabUpdated(TAB, { status: "complete" });
    expect(account.saved).toEqual([]);
  });

  it("while locked, is asked about on the page (to unlock), never saved by itself", async () => {
    const { account, memory, asked } = await background({ unlocked: false });
    memory.loginSent(TAB, FRAME, SITE, "locked@example.com", "typed-6");
    await memory.tabUpdated(TAB, { status: "complete" });
    expect(asked.map((a) => a.plan.to.state)).toEqual(["locked"]);
    expect(account.saved).toEqual([]);
  });

  it("asks nothing about a login saved as is; only once its password changed", async () => {
    const vault = [{ id: "b", hostname: SITE, username: "bob@example.com", password: "bob-pass" }];
    const { memory, asked } = await background({ vault, asksFirst: false });
    memory.loginSent(TAB, FRAME, SITE, "bob@example.com", "bob-pass");
    await memory.tabUpdated(TAB, { status: "complete" });
    expect(asked).toEqual([]);
    memory.loginSent(TAB, FRAME, SITE, "bob@example.com", "bob-changed");
    await memory.tabUpdated(TAB, { status: "complete" });
    expect(asked.map((a) => a.plan.step)).toEqual(["update"]);
  });

  it("isn't offered when new, with that turned off; a changed password still is, and the other way round", async () => {
    const vault = [{ id: "b", hostname: SITE, username: "bob@example.com", password: "bob-pass" }];
    for (const asksFirst of [true, false]) {
      for (const off of ["new", "update"] as const) {
        const { account, memory, asked, settings } = await background({ vault: structuredClone(vault), asksFirst });
        settings.offers[off] = false;
        const send = async (username: string, password: string) => {
          const before = asked.length + account.saved.length;
          memory.loginSent(TAB, FRAME, SITE, username, password);
          await memory.tabUpdated(TAB, { status: "complete" });
          return asked.length + account.saved.length > before;
        };
        const offered = {
          new: await send("new@example.com", "typed"),
          update: await send("bob@example.com", "changed"),
        };
        expect(offered, `asksFirst ${asksFirst}`).toEqual({ new: off !== "new", update: off !== "update" });
      }
    }
  });

  it("with all accounts picked, leaves out those the offers turned off are about", async () => {
    const vault = [{ id: "b", hostname: SITE, username: "bob@example.com", password: "bob-pass" }];
    const work = new MemoryAccount("work", "Work", []);
    await work.unlock.unlock("secret");
    const { memory, askedForAll, settings } = await background({ vault, asksFirst: false, others: [work] });
    const rows = async (offers: { new: boolean; update: boolean }) => {
      settings.offers = offers;
      askedForAll.length = 0;
      memory.loginSent(TAB, FRAME, SITE, "bob@example.com", "bob-changed");
      await memory.tabUpdated(TAB, { status: "complete" });
      const [card] = askedForAll;
      // the card works its plan out again as accounts change: what's off stays out
      const again = await card?.flow.plan();
      if (card) expect(again).toEqual(card.plan);
      return card?.plan.rows.map((row) => row.check);
    };
    expect(await rows({ new: true, update: true })).toEqual(["changed", "new"]);
    expect(await rows({ new: false, update: true })).toEqual(["changed"]);
    expect(await rows({ new: true, update: false })).toEqual(["new"]);
    expect(await rows({ new: false, update: false })).toBeUndefined();
  });

  it("on a password-only step, is for the login chosen on the username step", async () => {
    const vault = [{ id: "b", hostname: SITE, username: "bob@example.com", password: "bob-pass" }];
    const { account, memory } = await background({ vault });
    memory.loginChosen(TAB, SITE, "bob@example.com", itemRef("apple", "b"));
    memory.loginSent(TAB, FRAME, SITE, "", "bob-new");
    await memory.tabUpdated(TAB, { status: "complete" });
    expect(account.vault[0]?.password).toBe("bob-new");
    expect(memory.signedInAs(TAB, SITE)).toBe("bob@example.com");
  });

  it("without a username, is saved without one only when no unlocked account has any for the site", async () => {
    const none = await background();
    none.memory.loginSent(TAB, FRAME, SITE, "", "pin-1");
    await none.memory.tabUpdated(TAB, { status: "complete" });
    expect(logins(none.account)).toEqual([{ username: "", password: "pin-1" }]);

    const vault = [{ id: "a", hostname: SITE, username: "alice", password: "pa" }];
    const some = await background({ vault });
    some.memory.loginSent(TAB, FRAME, SITE, "", "pin-2");
    await some.memory.tabUpdated(TAB, { status: "complete" });
    // locked: it can't tell
    const locked = await background({ unlocked: false });
    locked.memory.loginSent(TAB, FRAME, SITE, "", "pin-3");
    await locked.memory.tabUpdated(TAB, { status: "complete" });
    expect([some.account.saved, locked.asked]).toEqual([[], []]);
  });

  it("isn't kept from a page that can't be filled, or when it's the generated password", async () => {
    const { account, memory } = await background();
    memory.loginSent(TAB, FRAME, undefined, "a@example.com", "p");
    await memory.tabUpdated(TAB, { status: "complete" });
    memory.generatedFilled(TAB, { hostname: SITE, password: "Gen-1", username: "a@example.com", frameId: 0 });
    memory.loginSent(TAB, FRAME, SITE, "a@example.com", "Gen-1");
    await memory.tabUpdated(TAB, { status: "complete" });
    // the generated one has its own save, once the tab moves on
    expect(logins(account)).toEqual([]);
  });
});

describe("a login of another site linked to the tab", () => {
  const bank: FoundLogin = {
    ref: itemRef("apple", "bank"),
    username: "customer-42",
    account: "apple",
    site: "my-bank.test",
    thisSite: false,
  } as FoundLogin;

  it("isn't offered for saving on the page's site, and counts as the one signed in with", async () => {
    const { account, memory } = await background();
    memory.link(TAB, SITE, bank);
    memory.loginSent(TAB, FRAME, SITE, "customer-42", "bank-pw");
    await memory.tabUpdated(TAB, { status: "complete" });
    expect(account.saved).toEqual([]);
    expect(memory.signedInAs(TAB, SITE)).toBe("customer-42");
  });

  it("holds while the tab stays on the page's site, and goes when it leaves", async () => {
    const { memory } = await background();
    memory.link(TAB, "www.example.com", bank);
    await memory.tabUpdated(TAB, { url: "https://login.example.com/step-2" });
    expect(memory.linkedLogin(TAB, "login.example.com")).toBe(bank);
    expect(memory.linkedLogin(TAB, "elsewhere.test")).toBeUndefined();
    await memory.tabUpdated(TAB, { url: "https://elsewhere.test/" });
    expect(memory.linkedLogin(TAB, "login.example.com")).toBeUndefined();
  });

  it("is put back as it was when the fill that linked it didn't happen", async () => {
    const { memory } = await background();
    const other = { ...bank, ref: itemRef("apple", "other") };
    memory.link(TAB, SITE, bank);
    const undo = memory.link(TAB, SITE, other);
    expect(memory.linkedLogin(TAB, SITE)).toBe(other);
    undo();
    expect(memory.linkedLogin(TAB, SITE)).toBe(bank);
    memory.link(2, SITE, other)();
    expect(memory.linkedLogin(2, SITE)).toBeUndefined();
  });
});

describe("a card sent with a payment form", () => {
  const travel: MemoryCard = { id: "t", name: "Travel", ...card("4111111111111111", "123") };

  it("is offered once the next page has loaded, even before the settings were read", async () => {
    const { account, memory, deps, asked } = await background({ cards: [], asksFirst: false });
    let read: (on: boolean) => void = () => {};
    deps.cardsOn = () => new Promise((resolve) => (read = resolve));
    memory.cardSent(TAB, SITE, card("5555555555554444"));
    // the page reloaded itself before the settings came back
    const loaded = memory.tabUpdated(TAB, { status: "complete" });
    read(true);
    await loaded;
    expect(asked.map((a) => a.subject)).toEqual([{ kind: "card", title: "Mastercard", last4: "4444" }]);
    expect(await account.cards?.list()).toHaveLength(1);
  });

  it("is offered when its form goes away without a new page", async () => {
    const { memory, asked } = await background({ cards: [], asksFirst: false });
    memory.cardSent(TAB, SITE, card());
    await memory.cardFormGone(TAB);
    expect(asked).toHaveLength(1);
  });

  it("isn't offered with cards turned off, nor from a page that can't be filled", async () => {
    const { memory, settings, asked } = await background({ cards: [], asksFirst: false });
    settings.cards = false;
    memory.cardSent(TAB, SITE, card());
    await memory.tabUpdated(TAB, { status: "complete" });
    settings.cards = true;
    memory.cardSent(TAB, undefined, card());
    await memory.tabUpdated(TAB, { status: "complete" });
    expect(asked).toEqual([]);
  });

  it("asks nothing about a card just filled, as saved", async () => {
    const { memory, asked } = await background({ cards: [travel], asksFirst: false });
    memory.cardFilled(TAB, "apple");
    memory.cardSent(TAB, SITE, card("4111111111111111", "123"));
    await memory.tabUpdated(TAB, { status: "complete" });
    expect(asked).toEqual([]);
  });

  it("asks to unlock a locked account that keeps cards", async () => {
    const { memory, asked } = await background({ cards: [], asksFirst: false, unlocked: false });
    memory.cardSent(TAB, SITE, card());
    await memory.tabUpdated(TAB, { status: "complete" });
    expect(asked.map((a) => a.plan.to.state)).toEqual(["locked"]);
  });

  it("is forgotten a minute on", async () => {
    vi.useFakeTimers();
    const { memory, asked } = await background({ cards: [], asksFirst: false });
    memory.cardSent(TAB, SITE, card());
    await vi.advanceTimersByTimeAsync(SENT_LOGIN_MS);
    await memory.tabUpdated(TAB, { status: "complete" });
    expect(asked).toEqual([]);
  });
});

describe("the account just signed in with", () => {
  it("is the tab's, on its site, for ten minutes", async () => {
    vi.useFakeTimers();
    const { memory } = await background();
    memory.loginChosen(TAB, SITE, "bob", itemRef("apple", "b"));
    memory.signedInWith(TAB, SITE, "bob");
    // signed in: no reset to save for
    expect(memory.chosenLogin(SITE)).toBeUndefined();
    expect(memory.signedInAs(TAB, SITE)).toBe("bob");
    expect(memory.signedInAs(2, SITE)).toBeUndefined();
    expect(memory.signedInAs(TAB, "elsewhere.test")).toBeUndefined();
    vi.advanceTimersByTime(CHOSEN_LOGIN_MS);
    expect(memory.signedInAs(TAB, SITE)).toBeUndefined();
  });
});
