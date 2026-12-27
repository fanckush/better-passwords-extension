import { BitwardenClient, type Server } from "@app/bitwarden";
import { FakeBitwarden, type FakeBitwardenOptions } from "@app/fake-bitwarden";
import { type OtpSetup, parseOtp, totp } from "@app/otp";
import { describe, expect, it, vi } from "vitest";
import {
  BitwardenAccount,
  type BitwardenRecord,
  type BitwardenStore,
  type TouchIdKeeper,
  type UnlockedKey,
} from "../../src/accounts/bitwarden/account.ts";
import { withServer } from "../../src/accounts/bitwarden/index.ts";
import { CompanionError } from "../../src/companion.ts";
import type { UserCheck } from "../../src/user-check.ts";
import { words } from "../support/messages.ts";

const SECRET = "JBSWY3DPEHPK3PXP";
const LOGINS = [
  { name: "Example", username: "alice", password: "pw-alice", uris: ["https://example.com/login"], totp: SECRET },
  { name: "Other", username: "bob", password: "pw-bob", uris: ["https://other.org"] },
];
const PAGE = new URL("https://www.example.com/signin");
const TAB = { tabId: 1 };

interface Memory extends BitwardenStore {
  record: BitwardenRecord | undefined;
  key: UnlockedKey | undefined;
}

function memoryStore(): Memory {
  const store: Memory = {
    record: undefined,
    key: undefined,
    load: async () => store.record && structuredClone(store.record),
    save: async (record) => {
      store.record = structuredClone(record);
    },
    loadKey: async () => store.key,
    saveKey: async (key) => {
      store.key = key;
    },
    clearKey: async () => {
      store.key = undefined;
    },
    clear: async () => {
      store.record = undefined;
      store.key = undefined;
    },
  };
  return store;
}

/** The companion app's keys, in memory; `fail` answers the next request with that error. */
function fakeKeeper() {
  const keeper = {
    keys: new Map<string, string>(),
    ready: true,
    check: "touch-id" as UserCheck | undefined,
    /** Accounts whose key the Mac's password opens too. */
    macPassword: new Set<string>(),
    fail: undefined as string | undefined,
    asked: 0,
    /** Holds Touch ID open until resolved (the user looking at the prompt). */
    waiting: undefined as Promise<void> | undefined,
  };
  const failing = () => {
    const code = keeper.fail;
    keeper.fail = undefined;
    return code ? new CompanionError(code, code) : undefined;
  };
  const touchId: TouchIdKeeper = {
    ready: async () => keeper.ready,
    check: async () => keeper.check,
    keep: async (account, key, macPassword) => {
      keeper.asked++;
      await keeper.waiting;
      const error = failing();
      if (error) throw error;
      keeper.keys.set(account, key);
      if (macPassword) keeper.macPassword.add(account);
      else keeper.macPassword.delete(account);
    },
    read: async (account) => {
      keeper.asked++;
      const error = failing();
      if (error?.code === "touch-id-changed") keeper.keys.delete(account);
      if (error) throw error;
      const key = keeper.keys.get(account);
      if (!key) throw new CompanionError("no key", "no-unlock-key");
      return key;
    },
    forget: async (account) => {
      keeper.keys.delete(account);
    },
  };
  return { keeper, touchId };
}

async function setUp(options: FakeBitwardenOptions = { logins: LOGINS }, lockAfterMinutes = 0) {
  const server = await FakeBitwarden.create(options);
  const store = memoryStore();
  const clock = { now: Date.now() };
  const opened: string[] = [];
  const { keeper, touchId } = fakeKeeper();
  const make = () =>
    new BitwardenAccount("bw", {
      store,
      client: async (where: Server) =>
        new BitwardenClient({
          server: where,
          deviceId: "device",
          deviceType: 2,
          deviceName: "test",
          clientVersion: "test",
          fetch: server.fetch,
        }),
      lockAfterMinutes: async () => lockAfterMinutes,
      now: () => clock.now,
      openTab: async (url) => {
        opened.push(url);
      },
      touchId,
    });
  const account = make();
  const credentials = { server: "us" as const, email: server.email, password: server.password };
  return { server, store, clock, account, make, credentials, opened, keeper };
}

async function signedIn(options?: FakeBitwardenOptions, lockAfterMinutes?: number) {
  const setup = await setUp(options, lockAfterMinutes);
  expect(await setup.account.signIn(setup.credentials)).toEqual({ status: "signed-in" });
  return setup;
}

describe("BitwardenAccount", () => {
  it("needs setting up until signed in, then lists the page's logins", async () => {
    const { account, credentials } = await setUp();
    await account.connect();
    expect(account.status.state).toBe("needs-setup");
    await account.signIn(credentials);
    expect(account.status.state).toBe("unlocked");
    expect(account.detail).toBe(credentials.email);
    const logins = await account.logins.forPage(PAGE);
    expect(logins.map((l) => l.username)).toEqual(["alice"]);
    // the saved URI it matched by, for the menu to show which site it's for
    expect(logins[0]?.sites).toEqual(["https://example.com/login"]);
    expect(await account.logins.credential(PAGE, logins[0]?.id ?? "", TAB)).toEqual({
      username: "alice",
      password: "pw-alice",
    });
  });

  it("takes sign-in steps for two-step login", async () => {
    const { account, credentials } = await setUp({ twoFactorSecret: SECRET, logins: LOGINS });
    expect(await account.signIn(credentials)).toEqual({ status: "two-factor", providers: [0] });
    const code = await totp(SECRET, Date.now());
    expect(await account.signIn({ ...credentials, twoFactor: { provider: 0, code } })).toEqual({ status: "signed-in" });
  });

  it("never gives a password for a page the login isn't saved for", async () => {
    const { account } = await signedIn();
    const [alice] = await account.logins.forPage(PAGE);
    expect(await account.logins.credential(new URL("https://evil.example.net/"), alice?.id ?? "", TAB)).toBeUndefined();
  });

  it("finds logins by any text, those without a site too, and gives their passwords anywhere", async () => {
    const { account } = await signedIn({
      logins: [
        ...LOGINS,
        { name: "Home Wi-Fi", username: "", password: "pw-wifi", uris: [] },
        { name: "Bank", username: "12345678", password: "pw-bank", uris: ["https://my-bank.de"], reprompt: true },
      ],
    });
    expect(account.logins.search.matches).toBe("text");
    const [wifi] = await account.logins.search.find("wi-fi");
    expect(wifi).toMatchObject({ username: "", sites: [] });
    expect(await account.logins.search.credential(wifi?.id ?? "", TAB)).toEqual({ username: "", password: "pw-wifi" });
    const [other] = await account.logins.search.find("other.org");
    expect(other).toMatchObject({ username: "bob", sites: ["https://other.org"] });
    // a login that asks for the master password first is found, but not given out
    const [bank] = await account.logins.search.find("my-bank");
    await expect(account.logins.search.credential(bank?.id ?? "", TAB)).rejects.toThrow("master password");
    account.lock();
    await expect(account.logins.search.find("bob")).rejects.toThrow("locked");
  });

  it("keeps only encrypted data on disk, and the key in memory", async () => {
    const { store } = await signedIn();
    const disk = JSON.stringify(store.record);
    expect(disk).not.toContain("pw-alice");
    expect(disk).not.toContain("alice");
    expect(store.key?.key).toBeTruthy();
  });

  it("locks, and unlocks with the master password only", async () => {
    const { account, server, store } = await signedIn();
    account.lock();
    expect(account.status.state).toBe("locked");
    expect(store.key).toBeUndefined();
    await expect(account.logins.forPage(PAGE)).rejects.toThrow("locked");
    await expect(account.unlock.unlock("wrong")).rejects.toThrow("Wrong master password.");
    await account.unlock.unlock(server.password);
    expect((await account.logins.forPage(PAGE)).length).toBe(1);
  });

  it("stays unlocked across a new background worker, from the key in memory", async () => {
    const { make } = await signedIn();
    const restarted = make();
    await restarted.connect();
    expect(restarted.status.state).toBe("unlocked");
    expect((await restarted.logins.forPage(PAGE)).map((l) => l.username)).toEqual(["alice"]);
  });

  it("stays locked when the lock comes while the vault is being opened", async () => {
    const { make, store } = await signedIn();
    const key = store.key;
    // at every point of opening it, from reading the record to saving the key
    for (let steps = 0; steps < 60; steps++) {
      store.key = key;
      const restarted = make();
      const connecting = restarted.connect();
      for (let i = 0; i < steps; i++) await (steps % 2 ? Promise.resolve() : new Promise((r) => setTimeout(r)));
      restarted.lock();
      await connecting;
      expect(restarted.status.state).toBe("locked");
      expect(store.key).toBeUndefined();
    }
  });

  it("doesn't write the key back when locked while the vault is being used", async () => {
    const { account, clock, store } = await signedIn();
    clock.now += 60_000;
    const listing = account.logins.forPage(PAGE);
    account.lock();
    await expect(listing).rejects.toThrow("locked");
    expect(store.key).toBeUndefined();
  });

  it("is locked in a new browser session (no key in memory), and opens offline", async () => {
    const { make, store, server } = await signedIn();
    store.key = undefined;
    const next = make();
    await next.connect();
    expect(next.status.state).toBe("locked");
    server.revoked = true; // Bitwarden can't be used, but the copy on disk can
    await next.unlock.unlock(server.password);
    expect((await next.logins.forPage(PAGE)).length).toBe(1);
  });

  it("locks after sitting unused for the set time", async () => {
    const { account, clock, make } = await signedIn(undefined, 15);
    clock.now += 14 * 60_000;
    expect((await account.logins.forPage(PAGE)).length).toBe(1);
    clock.now += 15 * 60_000;
    await account.lockIfIdle();
    expect(account.status.state).toBe("locked");
    // a worker that starts after the time is up doesn't reopen it either
    const restarted = make();
    await restarted.connect();
    expect(restarted.status.state).toBe("locked");
  });

  it("gives verification codes from saved authenticator setups", async () => {
    const { account } = await signedIn();
    const [code] = await account.oneTimeCodes.forPage(PAGE);
    expect(code).toMatchObject({ username: "alice", domain: "www.example.com" });
    expect(await account.oneTimeCodes.code(PAGE, code?.id ?? "", TAB)).toBe(await totp(SECRET, Date.now()));
  });

  it("adds a code to a saved login, or a new one, and replaces another only when told to", async () => {
    const { account, server } = await signedIn({
      logins: [...LOGINS, { name: "Old", username: "ann", password: "pw-ann", uris: ["https://example.com"] }],
    });
    const { adding } = account.oneTimeCodes;
    if (adding?.kind !== "direct") throw new Error("not direct");
    const uri = "otpauth://totp/Example:ann?secret=GEZDGNBVGY3TQOJQ&issuer=Example";
    const setup = parseOtp(uri) as OtpSetup;
    const states = async (page = PAGE) =>
      Object.fromEntries((await adding.logins(page, setup)).map(({ username, code }) => [username, code]));
    expect(await states()).toEqual({ alice: "other", ann: "none" });

    const [alice, ann] = ["alice", "ann"].map((name) => async () => {
      const login = (await adding.logins(PAGE, setup)).find((l) => l.username === name);
      return { id: login?.id ?? "", uri, username: name };
    }) as [
      () => Promise<{ id: string; uri: string; username: string }>,
      () => Promise<{ id: string; uri: string; username: string }>,
    ];
    await adding.add(PAGE, { ...(await ann()), replace: false });
    expect(await states()).toEqual({ alice: "other", ann: "same" });
    const code = (await account.oneTimeCodes.forPage(PAGE)).find((c) => c.username === "ann");
    expect(await account.oneTimeCodes.code(PAGE, code?.id ?? "", TAB)).toBe(await totp("GEZDGNBVGY3TQOJQ", Date.now()));
    // everything else in the login stays
    expect((await account.logins.credential(PAGE, (await ann()).id, TAB))?.password).toBe("pw-ann");
    // adding it again changes nothing
    const requests = server.requests.length;
    await adding.add(PAGE, { ...(await ann()), replace: false });
    expect(server.requests).toHaveLength(requests);

    await expect(adding.add(PAGE, { ...(await alice()), replace: false })).rejects.toThrow(
      words("error_login_has_code"),
    );
    expect(await states()).toMatchObject({ alice: "other" });
    await adding.add(PAGE, { ...(await alice()), replace: true });
    expect(await states()).toMatchObject({ alice: "same" });

    const site = new URL("https://new.example.org/2fa");
    await adding.add(site, { uri, username: "ann", replace: false });
    expect(await states(site)).toEqual({ ann: "same" });
    expect(await account.logins.credential(site, (await account.logins.forPage(site))[0]?.id ?? "", TAB)).toEqual({
      username: "ann",
      password: "",
    });
  });

  it("adding a code, sees one added elsewhere meanwhile, and leaves it and reprompt logins alone", async () => {
    const { account, server } = await signedIn({
      logins: [
        { name: "Example", username: "ann", password: "pw", uris: ["https://example.com"] },
        { name: "Asks", username: "asks", password: "pw", uris: ["https://example.com"], reprompt: true },
      ],
    });
    const { adding } = account.oneTimeCodes;
    if (adding?.kind !== "direct") throw new Error("not direct");
    const uri = "otpauth://totp/Example:ann?secret=GEZDGNBVGY3TQOJQ";
    const logins = await adding.logins(PAGE, parseOtp(uri) as OtpSetup);
    const idOf = (name: string) => logins.find((l) => l.username === name)?.id ?? "";
    expect(logins.find((l) => l.username === "asks")?.reprompt).toBe(true);
    await expect(adding.add(PAGE, { uri, id: idOf("asks"), username: "", replace: true })).rejects.toThrow(
      "master password",
    );
    // another app gives ann a code: ours is based on the login as it was
    const elsewhere = server.ciphers.find((c) => c.id === idOf("ann"));
    const other = await server.addLogin({ name: "x", username: "x", password: "x", uris: [], totp: SECRET });
    server.ciphers.splice(server.ciphers.indexOf(other), 1);
    if (elsewhere?.login) elsewhere.login = { ...elsewhere.login, totp: other.login?.totp ?? null };
    if (elsewhere) elsewhere.revisionDate = new Date(Date.now() + 5_000).toISOString();
    const add = () => adding.add(PAGE, { uri, id: idOf("ann"), username: "ann", replace: false });
    await expect(add()).rejects.toThrow(words("error_login_has_code"));
    const [code] = await account.oneTimeCodes.forPage(PAGE);
    expect(await account.oneTimeCodes.code(PAGE, code?.id ?? "", TAB)).toBe(await totp(SECRET, Date.now()));
  });

  it("lists cards without their numbers, and gives one in full to fill", async () => {
    const { account } = await signedIn({
      logins: LOGINS,
      cards: [
        {
          name: "Travel",
          holder: "Ada Lovelace",
          brand: "Visa",
          number: "4111 1111 1111 1111",
          expMonth: "8",
          expYear: "29",
          code: "123",
        },
        { name: "", number: "5555555555554444" },
      ],
    });
    const cards = await account.cards.list();
    expect(cards.map(({ id: _, ...card }) => card)).toEqual([
      { name: "Travel", brand: "Visa", last4: "1111", expiry: { month: 8, year: 2029 } },
      // no network saved: the number says
      { name: "", brand: "Mastercard", last4: "4444" },
    ]);
    expect(JSON.stringify(cards)).not.toContain("4111");
    expect(await account.cards.get(cards[0]?.id ?? "", TAB)).toEqual({
      holder: "Ada Lovelace",
      number: "4111 1111 1111 1111",
      expiry: { month: 8, year: 2029 },
      code: "123",
    });
  });

  it("says whether it has cards while locked, but lists none until unlocked", async () => {
    const { account } = await signedIn({ logins: LOGINS, cards: [{ name: "Travel", number: "4111111111111111" }] });
    account.lock();
    expect(await account.cards.anySaved()).toBe(true);
    await expect(account.cards.list()).rejects.toThrow("locked");
    const { account: none } = await signedIn();
    expect(await none.cards.anySaved()).toBe(false);
  });

  it("won't fill a card that asks for the master password first", async () => {
    const { account } = await signedIn({ cards: [{ name: "Locked", number: "4111111111111111", reprompt: true }] });
    const [card] = await account.cards.list();
    await expect(account.cards.get(card?.id ?? "", TAB)).rejects.toThrow("master password");
  });

  it("saves a new card, and a renewed card's new expiry over the saved one", async () => {
    const { account, server } = await signedIn({
      cards: [
        { name: "Travel", holder: "Ada", number: "4111 1111 1111 1111", expMonth: "8", expYear: "2025", code: "123" },
      ],
    });
    const fresh = { holder: "Ada Lovelace", number: "5555555555554444", expiry: { month: 1, year: 2030 }, code: "321" };
    expect(await account.cards.saving.change(fresh)).toEqual({ kind: "new" });
    await account.cards.saving.save(fresh);
    const saved = (await account.cards.list()).find((c) => c.last4 === "4444");
    // named by its network, as Bitwarden's own apps would show it
    expect(saved).toMatchObject({ name: "Mastercard", brand: "Mastercard", expiry: { month: 1, year: 2030 } });
    expect(await account.cards.get(saved?.id ?? "", TAB)).toEqual(fresh);
    expect(server.ciphers.filter((c) => c.type === 3)).toHaveLength(2);

    // the same card renewed, typed without its code: the expiry changes, the rest stays
    const renewed = { holder: "", number: "4111111111111111", expiry: { month: 8, year: 2029 }, code: "" };
    expect(await account.cards.saving.change(renewed)).toEqual({
      kind: "update",
      name: "Travel",
      changes: [{ part: "expiry", from: { month: 8, year: 2025 }, to: { month: 8, year: 2029 } }],
    });
    await account.cards.saving.save(renewed);
    const travel = (await account.cards.list()).find((c) => c.name === "Travel");
    expect(await account.cards.get(travel?.id ?? "", TAB)).toEqual({
      holder: "Ada",
      number: "4111 1111 1111 1111",
      expiry: { month: 8, year: 2029 },
      code: "123",
    });
    expect(await account.cards.saving.change(renewed)).toEqual({ kind: "unchanged", name: "Travel" });
    expect(server.ciphers.filter((c) => c.type === 3)).toHaveLength(2);
  });

  it("says when a sync brought changes to its cards", async () => {
    const { account, server } = await signedIn();
    let changes = 0;
    account.cards.onChanged?.(() => changes++);
    await server.addCard({ name: "New", number: "4111111111111111" });
    await account.sync();
    expect(changes).toBe(1);
    expect((await account.cards.list()).map((c) => c.name)).toEqual(["New"]);
  });

  it("saves a new login, and a new password for a saved one", async () => {
    const { account, server, make } = await signedIn();
    await account.logins.saving.save({ hostname: "github.com", username: "carol", password: "pw-carol" }, TAB);
    const github = new URL("https://github.com/login");
    expect((await account.logins.forPage(github)).map((l) => l.username)).toEqual(["carol"]);

    await account.logins.saving.save({ hostname: "example.com", username: "Alice", password: "pw-new" }, TAB);
    const [alice] = await account.logins.forPage(PAGE);
    expect((await account.logins.credential(PAGE, alice?.id ?? "", TAB))?.password).toBe("pw-new");
    expect(server.ciphers).toHaveLength(3);
    // and it's what the next worker sees too
    const restarted = make();
    await restarted.connect();
    expect((await restarted.logins.forPage(github)).length).toBe(1);
  });

  it("tells a new login, a new password and one saved as is apart, whatever the username's case", async () => {
    const { account } = await signedIn();
    const change = (username: string, password: string, hostname = "example.com") =>
      account.logins.saving.change({ hostname, username, password });
    expect(await change("ALICE", "pw-alice")).toEqual({ kind: "unchanged", username: "alice" });
    expect(await change("Alice", "pw-new")).toEqual({ kind: "update", username: "alice" });
    expect(await change("carol", "pw-alice")).toEqual({ kind: "new" });
    expect(await change("alice", "pw-alice", "github.com")).toEqual({ kind: "new" });
  });

  it("says a save is done, with the username as saved", async () => {
    const { account } = await signedIn();
    expect(
      await account.logins.saving.save({ hostname: "example.com", username: "ALICE", password: "pw-new" }, TAB),
    ).toEqual({
      status: "saved",
      username: "alice",
      confirmed: true,
    });
  });

  it("saves over a change made elsewhere since the last sync", async () => {
    const { account, server } = await signedIn();
    const cipher = server.ciphers[0];
    if (!cipher) throw new Error("no cipher");
    cipher.revisionDate = new Date(Date.now() + 1000).toISOString(); // edited on another device
    await account.logins.saving.save({ hostname: "example.com", username: "alice", password: "pw-newer" }, TAB);
    const [alice] = await account.logins.forPage(PAGE);
    expect((await account.logins.credential(PAGE, alice?.id ?? "", TAB))?.password).toBe("pw-newer");
  });

  it("says when a sync brought changes to its logins, and only then", async () => {
    const { account, server } = await signedIn();
    let changes = 0;
    account.logins.onChanged?.(() => changes++);
    await account.sync();
    expect(changes).toBe(0);
    await server.addLogin({ name: "New", username: "dave", password: "pw", uris: ["example.com"] });
    await account.sync();
    expect(changes).toBe(1);
    expect((await account.logins.forPage(PAGE)).map((l) => l.username).sort()).toEqual(["alice", "dave"]);
  });

  it("refreshes an expired access token by itself", async () => {
    const { account, server, clock } = await signedIn();
    clock.now += 2 * 3600_000;
    await server.addLogin({ name: "New", username: "erin", password: "pw", uris: ["example.com"] });
    await account.sync();
    expect((await account.logins.forPage(PAGE)).length).toBe(2);
    expect(server.requests.filter((r) => r === "POST /connect/token")).toHaveLength(2);
  });

  it("asks to sign in again when Bitwarden ends the session, forgetting the vault", async () => {
    const { account, server, store } = await signedIn();
    server.revoked = true;
    await expect(account.sync()).rejects.toMatchObject({ code: "unauthorized" });
    expect(account.status).toEqual({ state: "needs-setup", error: "Signed out. Sign in again." });
    expect(store.record?.vault).toBeNull();
    expect(store.record?.email).toBe(server.email);
    expect(store.key).toBeUndefined();
  });

  it("opens the web vault of its server, searching for the page's site", async () => {
    const { account, opened, store, make } = await signedIn();
    await account.openApp("https://www.example.com/login");
    await account.openApp();
    if (store.record) store.record.server = "eu";
    await make().openApp("https://github.com/");
    expect(opened).toEqual([
      "https://vault.bitwarden.com/#/vault?search=example.com",
      "https://vault.bitwarden.com/#/vault",
      "https://vault.bitwarden.eu/#/vault?search=github.com",
    ]);
  });

  it("signs in to a self-hosted server, and opens its web vault", async () => {
    const { account, opened, store, server } = await setUp({ logins: LOGINS, url: "https://vault.example.net/bw" });
    const self = { url: "https://vault.example.net/bw" };
    expect(await account.signIn({ ...{ email: server.email, password: server.password }, server: self })).toEqual({
      status: "signed-in",
    });
    expect(store.record?.server).toEqual(self);
    expect(await account.server()).toEqual(self);
    expect(server.requests).toContain("POST /bw/identity/connect/token");
    expect(server.requests).toContain("GET /bw/api/sync");
    await account.openApp("https://example.com/");
    expect(opened).toEqual(["https://vault.example.net/bw/#/vault?search=example.com"]);
  });

  it("reads records saved with a region as on that server", () => {
    expect(withServer(undefined)).toBeUndefined();
    expect(withServer({ region: "eu", email: "a@b.c" })).toEqual({ server: "eu", email: "a@b.c" });
    expect(withServer({ server: { url: "https://x.test" } })).toEqual({ server: { url: "https://x.test" } });
  });

  it("forgets everything when removed", async () => {
    const { account, store } = await signedIn();
    await account.remove();
    expect(store.record).toBeUndefined();
    expect(store.key).toBeUndefined();
    expect(account.status.state).toBe("needs-setup");
  });

  describe("Touch ID", () => {
    const touchIdOf = (account: BitwardenAccount) => {
      const touchId = account.unlock.touchId;
      if (!touchId) throw new Error("no Touch ID");
      return touchId;
    };

    it("turns on only while unlocked, and then unlocks without the master password", async () => {
      const { account, keeper, store, make, server } = await signedIn();
      const touchId = touchIdOf(account);
      expect(touchId.isOn()).toBe(false);
      expect(await touchId.ready()).toBe(false);
      account.lock();
      await expect(touchId.turnOn()).rejects.toThrow("Unlock Bitwarden first.");
      expect(keeper.keys.size).toBe(0);

      await account.unlock.unlock(server.password);
      await touchId.turnOn();
      expect(touchId.isOn()).toBe(true);
      expect(await touchId.ready()).toBe(true);
      // the companion keeps random bytes, not the account's key
      expect(keeper.keys.get("bw")).not.toBe(store.key?.key);
      expect(JSON.stringify(store.record)).not.toContain(store.key?.key ?? "none");

      // a new browser session: nothing in memory, Touch ID opens it
      store.key = undefined;
      const next = make();
      await next.connect();
      expect(next.status.state).toBe("locked");
      await touchIdOf(next).unlock();
      expect(next.status.state).toBe("unlocked");
      expect((await next.logins.forPage(PAGE)).map((l) => l.username)).toEqual(["alice"]);
    });

    it("stays on when Touch ID is dismissed, and turns off once its key is gone", async () => {
      const { account, keeper } = await signedIn();
      const touchId = touchIdOf(account);
      await touchId.turnOn();
      account.lock();

      keeper.fail = "cancelled";
      await expect(touchId.unlock()).rejects.toThrow("cancelled");
      expect(touchId.isOn()).toBe(true);

      keeper.fail = "touch-id-changed";
      await expect(touchId.unlock()).rejects.toThrow("touch-id-changed");
      expect(touchId.isOn()).toBe(false);
      expect(account.status.state).toBe("locked");
    });

    it("turns off when the copy no longer opens the account", async () => {
      const { account, keeper, store } = await signedIn();
      const touchId = touchIdOf(account);
      await touchId.turnOn();
      account.lock();
      // another key kept since (say, a second browser profile's)
      keeper.keys.set("bw", btoa(String.fromCharCode(...new Uint8Array(64).fill(9))));
      await expect(touchId.unlock()).rejects.toThrow(words("error_touch_id_turned_off"));
      expect(touchId.isOn()).toBe(false);
      expect(store.record?.touchId).toBeUndefined();
      expect(keeper.keys.size).toBe(0);
    });

    it("with Touch ID alone, doesn't open while the lid is closed; the Mac's password does once allowed", async () => {
      const { account, store, keeper } = await signedIn();
      const touchId = touchIdOf(account);
      await touchId.turnOn();
      keeper.check = "touch-id-away";
      expect(await touchId.ready()).toBe(false);
      expect(touchId.isOn()).toBe(true);

      await touchId.turnOn(true);
      expect(keeper.macPassword.has(account.id)).toBe(true);
      expect(touchId.takesMacPassword()).toBe(true);
      expect(await touchId.ready()).toBe(true);
      expect(await touchId.asksFor()).toBe("mac-password");
      account.lock();
      await touchId.unlock();
      expect(account.isUnlocked).toBe(true);

      // back to Touch ID alone
      keeper.check = "touch-id";
      await touchId.turnOn();
      expect(keeper.macPassword.has(account.id)).toBe(false);
      expect(store.record?.touchId?.macPassword).toBeUndefined();
    });

    it("a key from before the Mac's password would do never starts taking it", async () => {
      const { account, keeper } = await signedIn();
      await touchIdOf(account).turnOn();
      for (const check of ["touch-id-away", "password", "none"] as const) {
        keeper.check = check;
        expect(await touchIdOf(account).ready()).toBe(false);
      }
    });

    it("isn't turned on when Touch ID is dismissed", async () => {
      const { account, keeper, store } = await signedIn();
      keeper.fail = "cancelled";
      await expect(touchIdOf(account).turnOn()).rejects.toThrow("cancelled");
      expect(store.record?.touchId).toBeUndefined();
    });

    it("isn't ready without the companion app", async () => {
      const { account, keeper } = await signedIn();
      await touchIdOf(account).turnOn();
      keeper.ready = false;
      expect(await touchIdOf(account).ready()).toBe(false);
    });

    it("stays on when signed in again to the same account, and the app's key goes on removal", async () => {
      const { account, keeper, credentials, store } = await signedIn();
      await touchIdOf(account).turnOn();
      await account.signIn(credentials);
      expect(store.record?.touchId).toBeDefined();
      await account.remove();
      expect(keeper.keys.size).toBe(0);
    });

    it("leaves no key in the app when the account goes while Touch ID waits", async () => {
      const { account, keeper, store } = await signedIn();
      let confirm = () => {};
      keeper.waiting = new Promise((resolve) => {
        confirm = resolve;
      });
      const turningOn = touchIdOf(account).turnOn();
      // Touch ID is on screen
      await vi.waitFor(() => expect(keeper.asked).toBe(1));
      await account.remove();
      confirm();
      await expect(turningOn).rejects.toThrow(words("error_bitwarden_changed"));
      expect(keeper.keys.size).toBe(0);
      expect(store.record).toBeUndefined();
    });

    it("takes the app's key back when its copy can't be saved", async () => {
      const { account, keeper, store } = await signedIn();
      store.save = async () => {
        throw new Error("disk full");
      };
      await expect(touchIdOf(account).turnOn()).rejects.toThrow("disk full");
      expect(keeper.keys.size).toBe(0);
      expect(touchIdOf(account).isOn()).toBe(false);
    });

    it("turns off and on in the order asked", async () => {
      const { account, store } = await signedIn();
      const touchId = touchIdOf(account);
      await Promise.all([touchId.turnOn(), touchId.turnOff()]);
      expect(store.record?.touchId).toBeUndefined();
    });
  });
});
