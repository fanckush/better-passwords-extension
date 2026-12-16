import { type FakeDatabase, FakeStrongbox, type FakeStrongboxOptions } from "@app/fake-strongbox";
import { StrongboxClient } from "@app/strongbox";
import { describe, expect, it } from "vitest";
import { Accounts, type AccountsStore, type Entry, type StoredAccount } from "../../src/accounts/registry.ts";
import {
  STRONGBOX_PROVIDER,
  StrongboxAccount,
  strongboxAccountId,
  syncStrongboxAccounts,
} from "../../src/accounts/strongbox/index.ts";
import { type LinkRecord, StrongboxLink } from "../../src/accounts/strongbox/link.ts";

const PERSONAL = "6E7A1A40-1F43-4A0B-9A54-0C3C2B0F7A11";
const WORK = "9B2D7C61-3E85-4C7F-8D19-5A4E6F0B2C22";
const PAGE = new URL("https://example.com/login");
const TAB = { tabId: 1 };

function databases(): FakeDatabase[] {
  return [
    {
      uuid: PERSONAL,
      nickName: "Personal",
      locked: false,
      entries: [
        { uuid: "e1", title: "Example", username: "alice", password: "alice-pw", url: "https://example.com" },
        {
          uuid: "e2",
          username: "bob",
          password: "bob-pw",
          url: "https://example.com",
          totp: "otpauth://totp/Example:bob?secret=JBSWY3DPEHPK3PXP&issuer=Example",
        },
        { uuid: "e3", username: "carol", password: "carol-pw", url: "https://other.test" },
      ],
    },
    {
      uuid: WORK,
      nickName: "Work",
      entries: [{ uuid: "w1", username: "alice@work", password: "work-pw", url: "https://example.com" }],
    },
  ];
}

/** A link to a fake Strongbox, on a clock that moves only when the link waits. */
function setup(options: Partial<FakeStrongboxOptions> = {}, record: LinkRecord = { linked: true, names: {} }) {
  const fake = new FakeStrongbox({ databases: databases(), ...options });
  let clock = 0;
  const store = {
    saved: record as LinkRecord | undefined,
    load: async () => store.saved,
    save: async (next: LinkRecord) => {
      store.saved = next;
    },
  };
  let sent = 0;
  const client = new StrongboxClient(async (message) => {
    sent++;
    return fake.afproxy(message);
  });
  const link = new StrongboxLink({
    client,
    store,
    now: () => clock,
    wait: async (ms) => {
      clock += ms;
      await Promise.resolve();
    },
  });
  return {
    fake,
    link,
    store,
    sent: () => sent,
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

/** The fake's database at `index`, as the test set it up. */
function db(fake: FakeStrongbox, index: number): FakeDatabase {
  const found = fake.databases[index];
  if (!found) throw new Error(`no database ${index}`);
  return found;
}

function memoryStore(): AccountsStore {
  let saved: StoredAccount[] | undefined;
  return {
    load: async () => saved,
    save: async (accounts) => {
      saved = accounts;
    },
    legacy: async () => ({}),
  };
}

describe("Strongbox link", () => {
  it("answers for the databases with AutoFill on, and keeps every one's name", async () => {
    const { fake, link, store } = setup();
    db(fake, 1).autoFillEnabled = false;
    await link.refresh(true);
    expect(link.databases.map((db) => db.nickName)).toEqual(["Personal"]);
    expect(link.listed.map((db) => db.nickName)).toEqual(["Personal", "Work"]);
    expect(store.saved?.names).toEqual({ [PERSONAL]: "Personal", [WORK]: "Work" });
  });

  it("adds only what Strongbox answers for now: not a database whose AutoFill went off, nothing while it's closed", async () => {
    const { fake, link } = setup();
    db(fake, 1).autoFillEnabled = false;
    await link.add([PERSONAL, WORK]);
    expect(link.added).toEqual([PERSONAL]);
    fake.running = false;
    db(fake, 1).autoFillEnabled = true;
    await link.add([WORK]);
    expect(link.added).toEqual([PERSONAL]);
  });

  it("shows setup every database, whether it can be added and whether it is", async () => {
    const { fake, link } = setup();
    db(fake, 1).autoFillEnabled = false;
    await link.add([PERSONAL]);
    expect((await link.setup()).databases).toEqual([
      { account: strongboxAccountId(PERSONAL), name: "Personal", autoFill: true, added: true },
      { account: strongboxAccountId(WORK), name: "Work", autoFill: false, added: false },
    ]);
  });

  it("asks Strongbox at most once a second unless forced", async () => {
    const { link, sent, tick } = setup();
    await link.refresh();
    const after = sent();
    await link.refresh();
    expect(sent()).toBe(after);
    tick(1_000);
    await link.refresh();
    expect(sent()).toBe(after + 1);
    await link.refresh(true);
    expect(sent()).toBe(after + 2);
  });

  it("asks nothing while not linked", async () => {
    const { link, sent } = setup({}, { linked: false, names: {} });
    await link.refresh(true);
    expect(sent()).toBe(0);
    expect(link.known).toBe(false);
  });

  it("says Strongbox isn't open, and opens it to unlock", async () => {
    const { fake, link } = setup({ running: false });
    await link.refresh(true);
    expect(link.problem?.kind).toBe("not-running");
    fake.unlockBehaviour = "unlock";
    await link.unlock(WORK);
    expect(fake.launches).toBe(1);
    expect(link.problem).toBeUndefined();
    expect(link.database(WORK)?.locked).toBe(false);
  });

  it("says Browser AutoFill is off when opening Strongbox doesn't make it answer", async () => {
    const { fake, link } = setup({ running: false, autoFillOn: false });
    const setupState = await link.open();
    expect(fake.launches).toBeGreaterThan(0);
    expect(setupState).toMatchObject({ linked: true, problem: "not-running", notAnswering: true });
  });

  it("tells a missing host apart: the companion app's link is gone", async () => {
    const link = new StrongboxLink({
      client: new StrongboxClient(async () => {
        throw new Error("Specified native messaging host not found.");
      }),
      store: { load: async () => ({ linked: true, names: {} }), save: async () => {} },
    });
    await link.refresh(true);
    expect(link.problem?.kind).toBe("no-host");
  });

  it("keeps a database unlocking while Strongbox's window waits for the user", async () => {
    const { fake, link } = setup({ unlock: "late" });
    let unlocking = false;
    link.onChange(() => {
      unlocking ||= link.isUnlocking(WORK);
    });
    const finished = link.unlock(WORK);
    await finished;
    expect(unlocking).toBe(true);
    // the user finishes there after the request gave up: the next look sees it unlocked
    fake.finishUnlock(WORK);
    await link.refresh(true);
    expect(link.isUnlocking(WORK)).toBe(false);
    expect(link.database(WORK)?.locked).toBe(false);
  });

  it("stops waiting for an unlock after two minutes", async () => {
    const { link } = setup({ unlock: "cancel" });
    let seen = false;
    const ended = new Promise<void>((resolve) => {
      const stop = link.onChange(() => {
        seen ||= link.isUnlocking(WORK);
        if (seen && !link.isUnlocking(WORK)) {
          stop();
          resolve();
        }
      });
    });
    await link.unlock(WORK);
    await ended;
    expect(link.isUnlocking(WORK)).toBe(false);
    expect(link.database(WORK)?.locked).toBe(true);
  });

  it("asks once for a page several accounts read at the same time", async () => {
    const { fake, link } = setup();
    await link.refresh(true);
    const before = fake.taken.length;
    const [a, b] = await Promise.all([link.credentialsForUrl(PAGE.href), link.credentialsForUrl(PAGE.href)]);
    expect(a).toBe(b);
    expect(fake.taken.length - before).toBe(1);
  });

  it("reads the next page when one comes back full", async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      username: `user${i}`,
      password: `pw${i}`,
      url: "https://example.com",
    }));
    const { link } = setup({ databases: [{ uuid: PERSONAL, nickName: "Big", locked: false, entries: many }] });
    expect(await link.credentialsForUrl(PAGE.href)).toHaveLength(30);
  });

  it("forgets the databases, added and named, when unlinked", async () => {
    const { link, store } = setup();
    await link.add([PERSONAL]);
    await link.refresh(true);
    await link.setLinked(false);
    expect(store.saved).toEqual({ linked: false, names: {}, added: [] });
    expect(link.known).toBe(false);
  });
});

describe("Strongbox account", () => {
  it("is unlocked, locked or offline as Strongbox says", async () => {
    const { fake, link } = setup();
    const personal = new StrongboxAccount(strongboxAccountId(PERSONAL), PERSONAL, link);
    const work = new StrongboxAccount(strongboxAccountId(WORK), WORK, link);
    await link.refresh(true);
    expect(personal.status.state).toBe("unlocked");
    expect(work.status.state).toBe("locked");
    expect(work.detail).toBe("Work");
    fake.running = false;
    await link.refresh(true);
    expect(personal.status).toMatchObject({ state: "offline" });
  });

  it("lists only its own database's logins, and no secret in the list", async () => {
    const { fake, link } = setup();
    db(fake, 1).locked = false;
    const personal = new StrongboxAccount(strongboxAccountId(PERSONAL), PERSONAL, link);
    const logins = await personal.logins.forPage(PAGE);
    expect(logins.map((l) => l.username).sort()).toEqual(["alice", "bob"]);
    expect(JSON.stringify(logins)).not.toContain("alice-pw");
    expect(await personal.logins.credential(PAGE, "E1", TAB)).toEqual({
      username: "alice",
      password: "alice-pw",
    });
  });

  it("computes a verification code from the entry's otpauth setup", async () => {
    const { link } = setup();
    const personal = new StrongboxAccount(strongboxAccountId(PERSONAL), PERSONAL, link);
    const codes = await personal.oneTimeCodes.forPage(PAGE);
    expect(codes.map((c) => c.username)).toEqual(["bob"]);
    const bob = "E2";
    expect(await personal.oneTimeCodes.code(PAGE, bob, TAB)).toMatch(/^\d{6}$/);
  });

  it("searches its database by text and fills what it found", async () => {
    const { link } = setup();
    const personal = new StrongboxAccount(strongboxAccountId(PERSONAL), PERSONAL, link);
    const [carol] = await personal.logins.search.find("carol");
    expect(carol?.username).toBe("carol");
    expect(await personal.logins.search.credential(carol?.id ?? "", TAB)).toEqual({
      username: "carol",
      password: "carol-pw",
    });
  });

  it("saves a new login, and refuses to change a saved password", async () => {
    const { fake, link } = setup();
    const personal = new StrongboxAccount(strongboxAccountId(PERSONAL), PERSONAL, link);
    const login = { hostname: "example.com", username: "dave", password: "dave-pw" };
    expect(await personal.logins.saving.change(login)).toEqual({ kind: "new" });
    await personal.logins.saving.save(login, TAB);
    expect(fake.created).toMatchObject([
      { databaseId: PERSONAL, title: "example.com", username: "dave", url: "https://example.com/" },
    ]);
    const changed = { hostname: "example.com", username: "Alice", password: "new-pw" };
    expect(await personal.logins.saving.change(changed)).toEqual({ kind: "update", username: "alice" });
    await expect(personal.logins.saving.save(changed, TAB)).rejects.toThrow();
    expect(fake.created).toHaveLength(1);
  });

  it("says so while its AutoFill is off in Strongbox", async () => {
    const { fake, link } = setup();
    const work = new StrongboxAccount(strongboxAccountId(WORK), WORK, link);
    db(fake, 1).autoFillEnabled = false;
    await link.refresh(true);
    expect(work.status).toEqual({ state: "offline", error: expect.stringContaining("AutoFill") });
    db(fake, 1).autoFillEnabled = true;
    await link.refresh(true);
    expect(work.status.state).toBe("locked");
  });

  it("removed by the user, leaves the other databases, and unlinks Strongbox with the last", async () => {
    const { link } = setup();
    await link.add([PERSONAL, WORK]);
    await link.refresh(true);
    await new StrongboxAccount(strongboxAccountId(WORK), WORK, link).remove();
    expect(link.added).toEqual([PERSONAL]);
    expect(link.linked).toBe(true);
    await new StrongboxAccount(strongboxAccountId(PERSONAL), PERSONAL, link).remove();
    expect(link.linked).toBe(false);
  });
});

describe("Strongbox accounts in sync with its databases", () => {
  async function synced(options: Partial<FakeStrongboxOptions> = {}) {
    const s = setup(options);
    const accounts = new Accounts([] as Entry[], memoryStore());
    await accounts.ready;
    const sync = async () => {
      await s.link.refresh(true);
      await syncStrongboxAccounts(accounts, s.link);
    };
    const ids = () => accounts.all.filter((a) => a.provider === STRONGBOX_PROVIDER).map((a) => a.id);
    return { ...s, accounts, sync, ids };
  }

  it("adds only the databases the user picked", async () => {
    const { link, sync, ids } = await synced();
    await sync();
    expect(ids()).toEqual([]);
    await link.add([WORK]);
    await sync();
    expect(ids()).toEqual([strongboxAccountId(WORK)]);
  });

  it("keeps a picked database whose AutoFill is turned off", async () => {
    const { fake, link, sync, ids } = await synced();
    await link.add([PERSONAL, WORK]);
    await sync();
    db(fake, 1).autoFillEnabled = false;
    await sync();
    expect(ids()).toEqual([strongboxAccountId(PERSONAL), strongboxAccountId(WORK)]);
  });

  it("removes a database gone from Strongbox, and brings it back if it's back", async () => {
    const { fake, link, sync, ids } = await synced();
    await link.add([PERSONAL, WORK]);
    await sync();
    const work = fake.databases.splice(1, 1);
    await sync();
    expect(ids()).toEqual([strongboxAccountId(PERSONAL)]);
    expect(link.linked).toBe(true);
    fake.databases.push(...work);
    await sync();
    expect(ids()).toEqual([strongboxAccountId(PERSONAL), strongboxAccountId(WORK)]);
  });

  it("keeps the accounts while Strongbox is closed", async () => {
    const { fake, link, sync, ids } = await synced();
    await link.add([PERSONAL, WORK]);
    await sync();
    fake.running = false;
    await sync();
    expect(ids()).toHaveLength(2);
  });

  it("removes only the one the user removed, which doesn't come back", async () => {
    const { accounts, link, sync, ids } = await synced();
    await link.add([PERSONAL, WORK]);
    await sync();
    await accounts.remove(strongboxAccountId(WORK));
    await sync();
    expect(ids()).toEqual([strongboxAccountId(PERSONAL)]);
    await accounts.remove(strongboxAccountId(PERSONAL));
    await sync();
    expect(ids()).toEqual([]);
    expect(link.linked).toBe(false);
  });

  it("is never locked by the extension's own locking", async () => {
    const { fake, accounts, link, sync } = await synced();
    await link.add([PERSONAL, WORK]);
    await sync();
    await accounts.lock();
    expect(db(fake, 0).locked).toBe(false);
    await accounts.lock(strongboxAccountId(PERSONAL));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(db(fake, 0).locked).toBe(true);
  });
});
