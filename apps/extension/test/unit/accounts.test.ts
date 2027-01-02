import { FakeHelper, MemoryTransport } from "@app/fake-helper";
import { describe, expect, it } from "vitest";
import { AppleAccount } from "../../src/accounts/apple/account.ts";
import { QuietConnect } from "../../src/accounts/apple/quiet.ts";
import { Accounts, type AccountsStore, itemRef, parseRef, type StoredAccount } from "../../src/accounts/registry.ts";
import type { AccountSettings } from "../../src/accounts/types.ts";
import { MemoryAccount } from "../support/memory-account.ts";
import { words } from "../support/messages.ts";

const DEFAULTS: AccountSettings = { lockOnScreenLock: false, touchId: true, lockAfterMinutes: 0, passkeys: true };
const PAGE = new URL("https://example.com/login");

type MemoryStore = AccountsStore & { saved: StoredAccount[] | undefined };

function memoryStore(initial?: StoredAccount[], legacy: Partial<AccountSettings> = {}): MemoryStore {
  const store: MemoryStore = {
    saved: initial,
    load: async () => store.saved,
    save: async (accounts) => {
      store.saved = accounts;
    },
    legacy: async () => legacy,
  };
  return store;
}

function twoAccounts() {
  const personal = new MemoryAccount("personal", "Personal", [
    { id: "p1", hostname: "example.com", username: "alice", password: "alice-home" },
  ]);
  const work = new MemoryAccount("work", "Work", [
    { id: "w1", hostname: "example.com", username: "alice", password: "alice-work" },
    { id: "w2", hostname: "example.com", username: "ops", password: "ops-pw" },
  ]);
  const accounts = new Accounts(
    [
      { account: personal, defaults: async () => DEFAULTS },
      { account: work, defaults: async () => DEFAULTS },
    ],
    memoryStore(),
  );
  return { personal, work, accounts };
}

describe("item refs", () => {
  it("round-trip the account and the item's id", () => {
    expect(parseRef(itemRef("work", "w1"))).toEqual({ account: "work", id: "w1" });
  });

  it("refuse anything else", () => {
    expect(() => parseRef("alice")).toThrow(words("error_item_gone"));
    expect(() => parseRef(JSON.stringify(["work", 1]))).toThrow(words("error_item_gone"));
  });
});

describe("Accounts, coming back after a restart", () => {
  function withApple({ confirmed = true, touchId = true } = {}) {
    const helper = new FakeHelper({ vault: [{ hostname: "example.com", username: "alice", password: "pw" }] });
    const apple = new AppleAccount("apple", {
      openTransport: () => new MemoryTransport(helper),
      readCode: async () => helper.currentCode ?? "",
      touchIdReady: async () => true,
      quiet: {
        rules: new QuietConnect({ load: async () => ({ confirmed }), save: async () => {} }, async () => true),
        watch: async () => {},
        readCode: async () => helper.currentCode ?? "",
      },
    });
    const work = new MemoryAccount("work", "Work", []);
    const accounts = new Accounts(
      [
        { account: apple, defaults: async () => ({ ...DEFAULTS, touchId }) },
        { account: work, defaults: async () => DEFAULTS },
      ],
      memoryStore(),
    );
    return { helper, apple, work, accounts };
  }

  it("does with Apple Passwords alone unlocked, connecting without asking", async () => {
    const { apple, accounts } = withApple();
    await accounts.resume();
    expect(apple.isUnlocked).toBe(true);
    expect(await accounts.comesBack()).toBe(true);
  });

  it("doesn't with an account that needs its password again, or one being unlocked", async () => {
    const { apple, work, accounts } = withApple();
    await work.unlock.unlock("secret");
    expect(await accounts.comesBack()).toBe(false);
    work.lock();
    await apple.unlock.requestCode(true);
    expect(apple.status.state).toBe("unlocking");
    expect(await accounts.comesBack()).toBe(false);
  });

  it("doesn't where connecting asks, or the user enters the code", async () => {
    for (const { helper, apple, accounts } of [withApple({ confirmed: false }), withApple({ touchId: false })]) {
      await accounts.resume();
      expect(apple.isUnlocked).toBe(false);
      await apple.unlock.requestCode(true);
      await apple.unlock.verifyCode(helper.currentCode ?? "");
      expect(await accounts.comesBack()).toBe(false);
    }
  });
});

describe("Accounts", () => {
  it("refuses to list logins while every account is locked", async () => {
    const { accounts } = twoAccounts();
    await expect(accounts.logins(PAGE)).rejects.toMatchObject({ code: "locked" });
  });

  it("lists only the unlocked accounts' logins", async () => {
    const { accounts, work } = twoAccounts();
    await work.unlock.unlock("secret");
    const logins = await accounts.logins(PAGE);
    expect(logins.map((l) => [l.account, l.username])).toEqual([
      ["work", "alice"],
      ["work", "ops"],
    ]);
  });

  it("merges logins of several accounts, the same username apart by ref", async () => {
    const { accounts, personal, work } = twoAccounts();
    await personal.unlock.unlock("secret");
    await work.unlock.unlock("secret");
    const logins = await accounts.logins(PAGE);
    expect(logins).toHaveLength(3);
    const alices = logins.filter((l) => l.username === "alice");
    expect(new Set(alices.map((l) => l.ref)).size).toBe(2);
  });

  it("fills each login from the account it came from", async () => {
    const { accounts, personal, work } = twoAccounts();
    await personal.unlock.unlock("secret");
    await work.unlock.unlock("secret");
    const logins = await accounts.logins(PAGE);
    const tab = { tabId: 1 };
    const passwords = await Promise.all(logins.map((l) => accounts.credential(PAGE, l.ref, tab)));
    expect(passwords.map((c) => c.password).sort()).toEqual(["alice-home", "alice-work", "ops-pw"]);
  });

  it("won't fill from an account locked since it was listed", async () => {
    const { accounts, work } = twoAccounts();
    await work.unlock.unlock("secret");
    const [login] = await accounts.logins(PAGE);
    work.lock();
    await expect(accounts.credential(PAGE, login?.ref ?? "", { tabId: 1 })).rejects.toMatchObject({
      code: "locked",
    });
  });

  it("leaves out an account that fails, unless all do", async () => {
    const { accounts, personal, work } = twoAccounts();
    await personal.unlock.unlock("secret");
    await work.unlock.unlock("secret");
    work.logins.forPage = async () => {
      throw new Error("offline");
    };
    expect((await accounts.logins(PAGE)).map((l) => l.account)).toEqual(["personal"]);
    personal.logins.forPage = async () => {
      throw new Error("also offline");
    };
    await expect(accounts.logins(PAGE)).rejects.toThrow();
  });

  it("lists the cards of the unlocked accounts that keep them, and fills one from its account", async () => {
    const store = memoryStore([]);
    const personal = new MemoryAccount("personal", "Personal", [], "secret", [
      { id: "c1", name: "Travel", holder: "Ada", number: "4111111111111111", code: "123" },
    ]);
    const work = new MemoryAccount("work", "Work", []);
    const accounts = new Accounts(
      [
        { account: personal, defaults: async () => DEFAULTS },
        { account: work, defaults: async () => DEFAULTS },
      ],
      store,
    );
    expect(accounts.holdsCards).toBe(true);
    // locked: unlocking is offered for the one with cards only
    expect((await accounts.lockedWithCards(() => true)).map((a) => a.id)).toEqual(["personal"]);
    await work.unlock.unlock("secret");
    expect(await accounts.cards()).toEqual([]);
    await personal.unlock.unlock("secret");
    const [card] = await accounts.cards();
    expect(card).toMatchObject({ account: "personal", name: "Travel", last4: "1111" });
    expect(await accounts.card(card?.ref ?? "", { tabId: 1 })).toMatchObject({ number: "4111111111111111" });
    const views = await accounts.views();
    expect(views.map((v) => v.capabilities.cards)).toEqual([true, false]);
  });

  it("keeps card forms alone without an account that keeps cards", async () => {
    const { accounts } = twoAccounts();
    expect(accounts.holdsCards).toBe(false);
  });

  it("locks one account or all of them", async () => {
    const { accounts, personal, work } = twoAccounts();
    await personal.unlock.unlock("secret");
    await work.unlock.unlock("secret");
    accounts.lock("work");
    expect([personal.isUnlocked, work.isUnlocked]).toEqual([true, false]);
    // and pages see it so
    expect((await accounts.views()).map((v) => v.state)).toEqual(["unlocked", "locked"]);
    expect(accounts.anyUnlocked).toBe(true);
    accounts.lock();
    expect(accounts.anyUnlocked).toBe(false);
  });

  it("tells which account changed", async () => {
    const { accounts, work } = twoAccounts();
    const seen: [string, string][] = [];
    accounts.onChange((account, status) => seen.push([account.id, status.state]));
    await work.unlock.unlock("secret");
    expect(seen).toEqual([["work", "unlocked"]]);
  });

  it("finds no account that unlocks with a code among password accounts", () => {
    const { accounts } = twoAccounts();
    expect(() => accounts.pairingCode()).toThrow(words("error_no_code_account"));
  });
});

describe("our own forms asking for an account's password", () => {
  const VAULT = new URL("https://vault.example.com");

  /** Each account keeps the other's login for the vault the two sign in at, and one of its own. */
  function crossSaved() {
    const personal = new MemoryAccount("personal", "Personal", [
      { id: "p1", hostname: "vault.example.com", username: "me@work.example", password: "work-master" },
    ]);
    const work = new MemoryAccount("work", "Work", [
      { id: "w1", hostname: "vault.example.com", username: "me@home.example", password: "home-master" },
      { id: "w2", hostname: "vault.example.com", username: "me@work.example", password: "work-own" },
    ]);
    const accounts = new Accounts(
      [
        { account: personal, defaults: async () => DEFAULTS },
        { account: work, defaults: async () => DEFAULTS },
      ],
      memoryStore(),
    );
    return { personal, work, accounts };
  }

  it("offer every other unlocked account's logins, never the account's own", async () => {
    const { accounts, personal, work } = crossSaved();
    await personal.unlock.unlock("secret");
    await work.unlock.unlock("secret");
    const logins = await accounts.signInLogins(VAULT, "work");
    expect(logins.map((l) => [l.account, l.username])).toEqual([["personal", "me@work.example"]]);
    const credential = await accounts.signInCredential(VAULT, logins[0]?.ref ?? "", { tabId: 1 }, "work");
    expect(credential.password).toBe("work-master");
  });

  it("offer accounts of the same provider, and with none left out, all of them", async () => {
    const { accounts, personal, work } = crossSaved();
    await personal.unlock.unlock("secret");
    await work.unlock.unlock("secret");
    expect(await accounts.signInLogins(VAULT)).toHaveLength(3);
  });

  it("won't give out the account's own login, even asked by its ref", async () => {
    const { accounts, personal, work } = crossSaved();
    await personal.unlock.unlock("secret");
    await work.unlock.unlock("secret");
    const own = (await accounts.signInLogins(VAULT)).find((l) => l.account === "work");
    await expect(accounts.signInCredential(VAULT, own?.ref ?? "", { tabId: 1 }, "work")).rejects.toMatchObject({
      code: "not-found",
    });
  });

  it("offer nothing while no other account is unlocked, rather than asking to unlock", async () => {
    const { accounts, work } = crossSaved();
    expect(await accounts.signInLogins(VAULT, "work")).toEqual([]);
    await work.unlock.unlock("secret");
    expect(await accounts.signInLogins(VAULT, "work")).toEqual([]);
    expect(await accounts.signInCodes(VAULT, "work")).toEqual([]);
  });
});

describe("searching every saved login (docs/view-all.md)", () => {
  function accountsWithBank() {
    const personal = new MemoryAccount("personal", "Personal", [
      { id: "p1", hostname: "example.com", username: "alice", password: "alice-home" },
      { id: "p2", hostname: "my-bank.de", username: "12345678", password: "bank-pw" },
    ]);
    const work = new MemoryAccount("work", "Work", [
      { id: "w1", hostname: "example.com", username: "alice", password: "alice-work" },
    ]);
    const accounts = new Accounts(
      [
        { account: personal, defaults: async () => DEFAULTS },
        { account: work, defaults: async () => DEFAULTS },
      ],
      memoryStore(),
    );
    return { personal, work, accounts };
  }

  it("finds logins of any site, saying which are the page's own", async () => {
    const { accounts, personal } = accountsWithBank();
    await personal.unlock.unlock("secret");
    const found = await accounts.searchLogins("ali", PAGE);
    expect(found.map((l) => [l.username, l.site, l.thisSite])).toEqual([["alice", "example.com", true]]);
    const bank = await accounts.searchLogins("my-bank", new URL("https://www.klarna.com/"));
    expect(bank).toEqual([
      {
        ref: itemRef("personal", "p2"),
        account: "personal",
        username: "12345678",
        site: "my-bank.de",
        thisSite: false,
      },
    ]);
  });

  it("asks only unlocked accounts, and lists a login found two ways once", async () => {
    const { accounts, personal } = accountsWithBank();
    await personal.unlock.unlock("secret");
    // a site typed in full: the site's logins, and the text matches, the same one
    const found = await accounts.searchLogins("https://my-bank.de/login", PAGE);
    expect(found.map((l) => l.ref)).toEqual([itemRef("personal", "p2")]);
    expect(await accounts.searchLogins("alice")).toHaveLength(1);
  });

  it("finds nothing for an empty query", async () => {
    const { accounts, personal } = accountsWithBank();
    await personal.unlock.unlock("secret");
    expect(await accounts.searchLogins("  ", PAGE)).toEqual([]);
  });

  it("gives a found login's password whatever site the page is", async () => {
    const { accounts, personal, work } = accountsWithBank();
    await personal.unlock.unlock("secret");
    const [bank] = await accounts.searchLogins("my-bank");
    expect(await accounts.foundCredential(bank?.ref ?? "", { tabId: 1 })).toEqual({
      username: "12345678",
      password: "bank-pw",
    });
    // never from a locked account
    await expect(accounts.foundCredential(itemRef("work", "w1"), { tabId: 1 })).rejects.toMatchObject({
      code: "locked",
    });
    await work.unlock.unlock("secret");
    await expect(accounts.foundCredential(itemRef("work", "nope"), { tabId: 1 })).rejects.toMatchObject({
      code: "not-found",
    });
  });
});

describe("logins from other subdomains", () => {
  const HOME = new URL("https://home.example.com/auth");

  function selfHosted() {
    const apple = new MemoryAccount("apple", "Apple", [
      {
        id: "a1",
        hostname: "files.example.com",
        username: "sam",
        password: "files",
        alsoOfferedOn: ["home.example.com"],
      },
      { id: "a2", hostname: "home.example.com", username: "sam", password: "home-apple" },
    ]);
    const bitwarden = new MemoryAccount("bitwarden", "Bitwarden", [
      {
        id: "b1",
        hostname: "media.example.com",
        username: "sam",
        password: "media",
        alsoOfferedOn: ["home.example.com"],
      },
      { id: "b2", hostname: "example.com", username: "admin", password: "parent", alsoOfferedOn: ["home.example.com"] },
    ]);
    const accounts = new Accounts(
      [
        { account: bitwarden, defaults: async () => DEFAULTS },
        { account: apple, defaults: async () => DEFAULTS },
      ],
      memoryStore(),
    );
    return { accounts, apple, bitwarden };
  }

  it("come after the page's own logins of every account, each part in the user's order", async () => {
    const { accounts, apple, bitwarden } = selfHosted();
    await apple.unlock.unlock("secret");
    await bitwarden.unlock.unlock("secret");
    const logins = await accounts.logins(HOME);
    expect(logins.map((l) => [l.account, l.site, l.elsewhere ?? false])).toEqual([
      ["bitwarden", "example.com", false],
      ["apple", "home.example.com", false],
      ["bitwarden", "media.example.com", true],
      ["apple", "files.example.com", true],
    ]);
  });

  it("fill from the site they were listed with", async () => {
    const { accounts, apple } = selfHosted();
    await apple.unlock.unlock("secret");
    const files = (await accounts.logins(HOME)).find((l) => l.site === "files.example.com");
    expect((await accounts.credential(HOME, files?.ref ?? "", { tabId: 1 })).password).toBe("files");
    expect(await accounts.login(HOME, files?.ref ?? "")).toMatchObject({ site: "files.example.com", elsewhere: true });
  });

  it("are all there is when the page has none of its own (Google's sign-in)", async () => {
    const google = new MemoryAccount("apple", "Apple", [
      {
        id: "g",
        hostname: "myaccount.google.com",
        username: "dana",
        password: "pw",
        alsoOfferedOn: ["accounts.google.com"],
      },
    ]);
    const accounts = new Accounts([{ account: google, defaults: async () => DEFAULTS }], memoryStore());
    await google.unlock.unlock("secret");
    expect(await accounts.logins(new URL("https://accounts.google.com/"))).toMatchObject([
      { username: "dana", site: "myaccount.google.com", elsewhere: true },
    ]);
  });
});

describe("the user's order", () => {
  const create = (stored: StoredAccount) =>
    stored.provider === "memory"
      ? { account: new MemoryAccount(stored.id, stored.id.toUpperCase(), []), defaults: async () => DEFAULTS }
      : undefined;
  const stored = (...ids: string[]) => ids.map((id) => ({ id, provider: "memory", settings: {} }));

  it("lists the logins of the account put first first", async () => {
    const { personal, work, accounts } = twoAccounts();
    await personal.unlock.unlock("secret");
    await work.unlock.unlock("secret");
    expect((await accounts.logins(PAGE)).map((l) => l.account)).toEqual(["personal", "work", "work"]);
    await accounts.order(["work", "personal"]);
    expect((await accounts.logins(PAGE)).map((l) => l.account)).toEqual(["work", "work", "personal"]);
    expect((await accounts.views()).map((v) => v.id)).toEqual(["work", "personal"]);
  });

  it("is kept for next time, with the accounts not named after the others, as they were", async () => {
    const store = memoryStore([
      ...stored("a", "b", "c"),
      { id: "future", provider: "from-the-future", settings: { lockAfterMinutes: 5 } },
    ]);
    const accounts = new Accounts([], store, { create });
    await accounts.order(["c", "a", "unknown"]);
    expect(accounts.all.map((a) => a.id)).toEqual(["c", "a", "b"]);
    expect(store.saved?.map((s) => s.id)).toEqual(["c", "a", "b", "future"]);
    const restarted = new Accounts([], store, { create });
    await restarted.ready;
    expect(restarted.all.map((a) => a.id)).toEqual(["c", "a", "b"]);
  });

  it("adds an account after those in use, ahead of any not set up yet", async () => {
    const notSetUp = (account: MemoryAccount) => {
      Object.defineProperty(account, "status", { value: { state: "needs-setup" } });
      return { account, defaults: async () => DEFAULTS };
    };
    const added = (id: string) => ({ account: new MemoryAccount(id, id, []), defaults: async () => DEFAULTS });
    // an Apple Passwords never set up, as on a new install
    const store = memoryStore();
    const accounts = new Accounts([notSetUp(new MemoryAccount("apple", "Apple", []))], store);
    await accounts.add(added("a"));
    expect(accounts.all.map((a) => a.id)).toEqual(["a", "apple"]);
    await accounts.add(added("b"));
    expect(accounts.all.map((a) => a.id)).toEqual(["a", "b", "apple"]);
    expect(store.saved?.map((s) => s.id)).toEqual(["a", "b", "apple"]);
  });
});

describe("a list of accounts", () => {
  const create = (stored: StoredAccount) =>
    stored.provider === "memory"
      ? { account: new MemoryAccount(stored.id, stored.id, []), defaults: async () => DEFAULTS }
      : undefined;

  it("starts a new install with the initial accounts, and keeps them", async () => {
    const store = memoryStore();
    const accounts = new Accounts([], store, { create, initial: [{ id: "first", provider: "memory" }] });
    expect((await accounts.views()).map((v) => v.id)).toEqual(["first"]);
    expect(store.saved).toEqual([{ id: "first", provider: "memory", settings: {} }]);
  });

  it("makes the stored accounts, leaving out providers it doesn't know", async () => {
    const store = memoryStore([
      { id: "a", provider: "memory", settings: { lockAfterMinutes: 5 } },
      { id: "b", provider: "from-the-future", settings: {} },
    ]);
    const accounts = new Accounts([], store, { create, initial: [{ id: "first", provider: "memory" }] });
    await accounts.ready;
    expect(accounts.all.map((a) => a.id)).toEqual(["a"]);
    expect((await accounts.settings("a")).lockAfterMinutes).toBe(5);
  });

  it("keeps an account added after the list was read", async () => {
    const store = memoryStore([{ id: "a", provider: "memory", settings: {} }]);
    const accounts = new Accounts([], store, { create });
    await accounts.views();
    await accounts.add({ account: new MemoryAccount("b", "B", []), defaults: async () => DEFAULTS });
    expect(store.saved?.map((s) => s.id)).toEqual(["a", "b"]);
    const restarted = new Accounts([], store, { create });
    await restarted.ready;
    expect(restarted.all.map((a) => a.id)).toEqual(["a", "b"]);
  });

  it("adds and removes accounts, telling listeners of added ones too", async () => {
    const store = memoryStore([]);
    const accounts = new Accounts([], store, { create });
    const seen: string[] = [];
    accounts.onChange((account, { state }) => seen.push(`${account.id}:${state}`));
    const added = new MemoryAccount("new", "New", [
      { id: "x", hostname: "example.com", username: "zed", password: "z" },
    ]);
    let removed = false;
    added.remove = async () => {
      removed = true;
    };
    await accounts.add({ account: added, defaults: async () => DEFAULTS });
    await expect(accounts.add({ account: added, defaults: async () => DEFAULTS })).rejects.toThrow("already");
    await added.unlock.unlock("secret");
    expect((await accounts.logins(PAGE)).map((l) => l.username)).toEqual(["zed"]);
    expect(store.saved).toEqual([{ id: "new", provider: "memory", settings: {} }]);

    await accounts.remove("new");
    expect(removed).toBe(true);
    expect(accounts.all).toEqual([]);
    expect(store.saved).toEqual([]);
    expect(seen).toEqual(["new:locked", "new:unlocked", "new:locked"]);
    await added.unlock.unlock("secret");
    expect(seen).toHaveLength(3); // not listened to any more
  });
});

describe("Accounts settings", () => {
  it("starts each account from its defaults, then the user's changes", async () => {
    const store = memoryStore([]);
    const account = new MemoryAccount("work", "Work", []);
    const accounts = new Accounts([{ account, defaults: async () => DEFAULTS }], store);
    expect(await accounts.settings("work")).toEqual(DEFAULTS);
    expect(await accounts.setSettings("work", { lockOnScreenLock: true })).toEqual({
      ...DEFAULTS,
      lockOnScreenLock: true,
    });
    expect(store.saved).toEqual([{ id: "work", provider: "memory", settings: { lockOnScreenLock: true } }]);
  });

  it("moves the options set before accounts existed to the first account", async () => {
    const store = memoryStore(undefined, { touchId: false });
    const account = new MemoryAccount("apple", "Apple Passwords", []);
    const accounts = new Accounts([{ account, defaults: async () => DEFAULTS }], store);
    expect(await accounts.settings("apple")).toEqual({ ...DEFAULTS, touchId: false });
    expect(store.saved).toEqual([{ id: "apple", provider: "memory", settings: { touchId: false } }]);
  });

  it("keeps what's stored once accounts exist", async () => {
    const store = memoryStore([{ id: "apple", provider: "memory", settings: { lockOnScreenLock: true } }], {
      touchId: false,
    });
    const account = new MemoryAccount("apple", "Apple Passwords", []);
    const accounts = new Accounts([{ account, defaults: async () => DEFAULTS }], store);
    expect(await accounts.settings("apple")).toEqual({ ...DEFAULTS, lockOnScreenLock: true });
  });
});

describe("AppleAccount", () => {
  const vault = [{ hostname: "example.com", username: "alice", password: "pw" }];

  function apple(touchId?: { code: () => string }) {
    const helper = new FakeHelper({ vault });
    const account = new AppleAccount("apple", {
      openTransport: () => new MemoryTransport(helper),
      ...(touchId ? { readCode: async () => touchId.code(), touchIdReady: async () => true } : {}),
    });
    return { helper, account };
  }

  it("speaks of its states in an account's words", async () => {
    const { helper, account } = apple();
    expect(account.status.state).toBe("offline");
    await account.unlock.requestCode(false);
    expect(account.status.state).toBe("unlocking");
    await account.unlock.verifyCode(helper.currentCode ?? "");
    expect(account.status.state).toBe("unlocked");
    account.lock();
    expect(account.status.state).toBe("offline");
  });

  it("names logins by username, and fills them through the registry", async () => {
    const { helper, account } = apple();
    const accounts = new Accounts([{ account, defaults: async () => DEFAULTS }], memoryStore());
    await account.unlock.requestCode(false);
    await account.unlock.verifyCode(helper.currentCode ?? "");
    const [login] = await accounts.logins(PAGE);
    expect(login).toMatchObject({ account: "apple", username: "alice" });
    const credential = await accounts.credential(PAGE, login?.ref ?? "", { tabId: 1 });
    expect(credential).toEqual({ username: "alice", password: "pw" });
  });

  it("finds the logins of a site typed in full only, as its helper does", async () => {
    const helper = new FakeHelper({
      vault: [...vault, { hostname: "my-bank.de", username: "12345678", password: "bank-pw" }],
    });
    const account = new AppleAccount("apple", { openTransport: () => new MemoryTransport(helper) });
    const accounts = new Accounts([{ account, defaults: async () => DEFAULTS }], memoryStore());
    await account.unlock.requestCode(false);
    await account.unlock.verifyCode(helper.currentCode ?? "");
    expect(account.logins.search.matches).toBe("site");
    // part of a name isn't asked at all: an empty site would make the helper quit
    expect(await accounts.searchLogins("my-bank", new URL("https://www.klarna.com/"))).toEqual([]);
    const [found] = await accounts.searchLogins("My-Bank.de", new URL("https://www.klarna.com/"));
    expect(found).toMatchObject({ username: "12345678", site: "my-bank.de", thisSite: false });
    const credential = await accounts.foundCredential(found?.ref ?? "", { tabId: 1 });
    expect(credential).toEqual({ username: "12345678", password: "bank-pw" });
    expect(account.status.state).toBe("unlocked");
  });

  it("calls a saved username an update, as macOS skips a password it has without asking", async () => {
    const { helper, account } = apple();
    await account.unlock.requestCode(false);
    await account.unlock.verifyCode(helper.currentCode ?? "");
    const change = (username: string) =>
      account.logins.saving.change({ hostname: "example.com", username, password: "pw" });
    expect(await change("ALICE")).toEqual({ kind: "update", username: "alice" });
    expect(await change("bob")).toEqual({ kind: "new" });
    // macOS asks for a username, so it's a new login
    expect(await change("")).toEqual({ kind: "new" });
  });

  it("assumes a changed password saved, and waits for a new login to show up", async () => {
    const { helper, account } = apple();
    await account.unlock.requestCode(false);
    await account.unlock.verifyCode(helper.currentCode ?? "");
    const tab = { tabId: 1 };
    const update = await account.logins.saving.save(
      { hostname: "example.com", username: "Alice", password: "pw2" },
      tab,
    );
    expect(update).toEqual({ status: "saved", username: "alice", confirmed: false });
    const added = await account.logins.saving.save({ hostname: "example.com", username: "bob", password: "pw" }, tab);
    if (added.status !== "asking") throw new Error(`asking, not ${added.status}`);
    expect(await added.settle()).toEqual({ status: "saved", username: "bob", confirmed: true });
  });

  it("unlocks with the code the companion app reads after Touch ID", async () => {
    const holder: { helper?: FakeHelper } = {};
    const { helper, account } = apple({ code: () => holder.helper?.currentCode ?? "" });
    holder.helper = helper;
    await account.unlock.unlockWithTouchId?.();
    expect(account.isUnlocked).toBe(true);
  });

  it("shows a fresh code for Touch ID, in case one shown earlier was closed", async () => {
    const holder: { helper?: FakeHelper } = {};
    const { helper, account } = apple({ code: () => holder.helper?.currentCode ?? "" });
    holder.helper = helper;
    // counts the codes put on screen
    let shown = 0;
    let current: string | undefined;
    Object.defineProperty(helper, "currentCode", {
      get: () => current,
      set: (code: string | undefined) => {
        if (code) shown++;
        current = code;
      },
    });
    // asked for earlier (to type it, say), its window then closed
    await account.unlock.requestCode(false);
    expect(shown).toBe(1);
    await account.unlock.unlockWithTouchId?.();
    expect(shown).toBe(2);
    expect(account.isUnlocked).toBe(true);
  });

  it("shows a fresh code when the companion app read a wrong one", async () => {
    const { helper, account } = apple({ code: () => "000000" });
    await expect(account.unlock.unlockWithTouchId?.()).rejects.toThrow();
    expect(account.isUnlocked).toBe(false);
    expect(helper.currentCode).toBeDefined();
  });

  it("reports Touch ID only when the user wants it and the app is ready", async () => {
    const { account } = apple({ code: () => "" });
    const store = memoryStore();
    const accounts = new Accounts([{ account, defaults: async () => DEFAULTS }], store);
    const [view] = await accounts.views();
    expect(view?.unlock).toEqual({ kind: "pairing-code", digits: 6, touchId: true });
    await accounts.setSettings("apple", { touchId: false });
    const [off] = await accounts.views();
    expect(off?.unlock).toEqual({ kind: "pairing-code", digits: 6 });
  });
});

/** An account whose app decides when it locks (as Strongbox does), for the rules below. */
class SelfLocking extends MemoryAccount {
  readonly locksOnItsOwn = true as const;
}

describe("an account that locks on its own", () => {
  function accountsWith() {
    const app = new SelfLocking("app", "App", []);
    const ours = new MemoryAccount("ours", "Ours", []);
    const accounts = new Accounts(
      [
        { account: app, defaults: async () => DEFAULTS },
        { account: ours, defaults: async () => DEFAULTS },
      ],
      memoryStore(),
    );
    return { app, ours, accounts };
  }

  it("is left unlocked when the extension locks everything it locks (before an update)", async () => {
    const { app, ours, accounts } = accountsWith();
    await app.unlock.unlock("secret");
    await ours.unlock.unlock("secret");
    accounts.lock();
    expect(app.isUnlocked).toBe(true);
    expect(ours.isUnlocked).toBe(false);
  });

  it("locks when the user locks it", async () => {
    const { app, accounts } = accountsWith();
    await app.unlock.unlock("secret");
    accounts.lock("app");
    expect(app.isUnlocked).toBe(false);
  });

  it("doesn't keep an update waiting while unlocked", async () => {
    const { app, ours, accounts } = accountsWith();
    await app.unlock.unlock("secret");
    expect(accounts.busy).toBe(false);
    await ours.unlock.unlock("secret");
    expect(accounts.busy).toBe(true);
  });

  it("is only forgotten when removed, not locked in its app", async () => {
    const { app, accounts } = accountsWith();
    await accounts.ready;
    await app.unlock.unlock("secret");
    await accounts.remove("app");
    expect(app.isUnlocked).toBe(true);
    expect(accounts.all.map((a) => a.id)).toEqual(["ours"]);
  });

  it("offers none of our lock options", async () => {
    const { accounts } = accountsWith();
    const views = await accounts.views();
    expect(views.find((v) => v.id === "app")?.capabilities).toMatchObject({ lockOptions: false });
    expect(views.find((v) => v.id === "ours")?.capabilities).toMatchObject({ lockOptions: true });
  });
});
