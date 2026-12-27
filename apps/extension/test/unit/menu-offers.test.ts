// What a field's menu offers, decided by the background from the settings, the accounts' state and
// what the tab remembers: each case once, without a browser.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Accounts, type FoundLogin, itemRef } from "../../src/accounts/registry.ts";
import type { AccountSettings } from "../../src/accounts/types.ts";
import { MenuOffers, type MenuOffersDeps } from "../../src/background/menu-offers.ts";
import type { CompanionState } from "../../src/companion.ts";
import { DEFAULT_SETTINGS, type Settings } from "../../src/messages.ts";
import { setAllowedInsecureHosts } from "../../src/url-policy.ts";
import { MemoryAccount, type MemoryCard, type MemoryCode, type MemoryLogin } from "../support/memory-account.ts";

const TAB = 1;
const PAGE = "https://example.com/login";
const DEFAULTS: AccountSettings = { lockOnScreenLock: false, touchId: false, lockAfterMinutes: 0, passkeys: true };
const VISA: MemoryCard = { id: "c1", name: "Travel", holder: "Ada", number: "4111111111111111", code: "123" };

interface Options {
  vault?: MemoryLogin[];
  codes?: MemoryCode[];
  cards?: MemoryCard[];
  state?: "unlocked" | "locked" | "needs-setup" | "unavailable";
  settings?: Partial<Settings>;
  companion?: CompanionState;
  /** What the tab is on (null: a page that can't be filled). */
  tabUrl?: string | null;
  consent?: boolean;
}

async function offersFor({
  vault = [],
  codes,
  cards,
  state = "unlocked",
  settings = {},
  companion = "not-installed",
  tabUrl = PAGE,
  consent = true,
}: Options = {}) {
  const account = new MemoryAccount("apple", "Apple Passwords", vault, "secret", cards);
  if (codes) account.keepCodes(codes);
  if (state === "unlocked") await account.unlock.unlock("secret");
  else if (state !== "locked") account.setState(state);
  const accounts = new Accounts([{ account, defaults: async () => DEFAULTS }], {
    load: async () => undefined,
    save: async () => {},
    legacy: async () => ({}),
  });
  await accounts.ready;
  const memory = {
    linkedLogin: vi.fn<MenuOffersDeps["memory"]["linkedLogin"]>(() => undefined),
    chosenLogin: vi.fn<MenuOffersDeps["memory"]["chosenLogin"]>(() => undefined),
    signedInAs: vi.fn<MenuOffersDeps["memory"]["signedInAs"]>(() => undefined),
    accountFor: vi.fn<MenuOffersDeps["memory"]["accountFor"]>(async () => undefined),
  };
  const lastUsed = { lastOf: vi.fn<MenuOffersDeps["lastUsed"]["lastOf"]>(async () => undefined) };
  const deps = {
    accounts,
    memory,
    lastUsed,
    setups: { views: async () => [], unlistedAccount: async () => undefined },
    settings: async () => ({ ...DEFAULT_SETTINGS, ...settings }),
    companion: {
      state: vi.fn(async () => companion),
      myEmails: vi.fn(async (): Promise<string[]> => ["me@example.com"]),
      canCreateHideMyEmail: vi.fn(async () => false),
    },
    aliases: { state: vi.fn(async () => ({ state: "ready" as const, addresses: ["kept@icloud.com"] })) },
    hideMyEmailConsent: async () => consent,
    tabUrl: async () => (tabUrl === null ? undefined : new URL(tabUrl)),
  } satisfies MenuOffersDeps;
  return { offers: new MenuOffers(deps as unknown as MenuOffersDeps), account, deps, memory, lastUsed };
}

const show = async (options: Options, kind: Parameters<MenuOffers["forField"]>[2], signIn = false) =>
  (await (await offersFor(options)).offers.forField(TAB, PAGE, kind, false, signIn)).show;

describe("a login field", () => {
  it("lists logins once unlocked, even with none saved: the menu then says so", async () => {
    expect(await show({}, "login")).toBe("logins");
  });

  it("offers to unlock while locked, to set up before that, and nothing where it can't work", async () => {
    expect(await show({ state: "locked" }, "login")).toBe("locked");
    expect(await show({ state: "needs-setup" }, "login")).toBe("setup");
    // macOS refuses the helper in this browser: the toolbar badge and popup explain
    expect(await show({ state: "unavailable" }, "login")).toBe("none");
  });

  it("gets nothing with suggestions when signing in turned off, or on a page that can't be filled", async () => {
    expect(await show({ settings: { inlineMenu: false } }, "login")).toBe("none");
    const { offers } = await offersFor();
    expect((await offers.forField(TAB, "chrome://settings/", "login")).show).toBe("none");
    expect((await offers.forField(TAB, "http://example.com/login", "login")).show).toBe("none");
  });

  it("that may be a sign-up's offers a new password too, unless suggestions when signing up are off", async () => {
    const { offers } = await offersFor();
    expect(await offers.forField(TAB, PAGE, "login", true)).toEqual({ show: "logins", orGenerate: true });
    expect(await offers.forField(TAB, PAGE, "login", false)).toEqual({ show: "logins" });
    const off = await offersFor({ settings: { generatePasswords: false } });
    expect(await off.offers.forField(TAB, PAGE, "login", true)).toEqual({ show: "logins" });
  });
});

describe("a new-password field", () => {
  it("offers passwords once unlocked (saving them needs the password manager), unlocking before", async () => {
    expect(await show({}, "new-password")).toBe("generate");
    expect(await show({ state: "locked" }, "new-password")).toBe("locked");
    expect(await show({ settings: { generatePasswords: false } }, "new-password")).toBe("none");
  });
});

describe("a verification code field", () => {
  const code: MemoryCode = { id: "k", hostname: "example.com", username: "alice", digits: "123456" };

  it("offers the codes an account keeps for the site, and stays out of the way without (an SMS code)", async () => {
    expect(await show({ codes: [code] }, "one-time-code")).toBe("codes");
    expect(await show({ codes: [] }, "one-time-code")).toBe("none");
    expect(await show({}, "one-time-code")).toBe("none");
  });

  it("with a code setup on the page, offers to set up before there's an account to add it to", async () => {
    const offer = async (state: "needs-setup" | "locked") => {
      const { offers, deps } = await offersFor({ state });
      deps.setups.views = async () => [{}] as never;
      return (await offers.forField(TAB, PAGE, "one-time-code", false, false)).show;
    };
    expect(await offer("needs-setup")).toBe("setup");
    expect(await offer("locked")).toBe("codes");
  });

  it("gets nothing with code suggestions turned off", async () => {
    expect(await show({ codes: [code], settings: { oneTimeCodes: false } }, "one-time-code")).toBe("none");
  });

  it("lists the code of the account just signed in with first, saying so", async () => {
    const codes = [
      { ...code, id: "a", username: "alice" },
      { ...code, id: "b", username: "bob" },
    ];
    const { offers, memory } = await offersFor({ codes });
    memory.signedInAs.mockReturnValue("bob");
    const result = await offers.oneTimeCodes(TAB);
    expect(result.signedInAs).toBe("bob");
    expect(result.codes.map((c) => c.username)).toEqual(["bob", "alice"]);
  });

  it("offers the codes of a login of another site linked to the tab, filled from that site", async () => {
    const bankCodes: MemoryCode[] = [
      { id: "mine", hostname: "my-bank.test", username: "customer-42", digits: "424242" },
      { id: "theirs", hostname: "my-bank.test", username: "someone-else", digits: "000000" },
    ];
    const { offers, memory } = await offersFor({ codes: bankCodes });
    memory.linkedLogin.mockReturnValue({
      ref: itemRef("apple", "bank"),
      account: "apple",
      username: "customer-42",
      site: "my-bank.test",
      thisSite: false,
    } as FoundLogin);
    const { codes } = await offers.oneTimeCodes(TAB);
    expect(codes.map((c) => c.username)).toEqual(["customer-42"]);
    expect(await offers.oneTimeCodeDigits(TAB, codes[0]?.id ?? "")).toEqual({
      origin: "https://example.com",
      code: "424242",
    });
  });

  it("gives no digits for a page that can't be filled", async () => {
    const { offers } = await offersFor({ codes: [code], tabUrl: null });
    await expect(offers.oneTimeCodeDigits(TAB, itemRef("apple", "k"))).rejects.toThrow();
    expect(await offers.oneTimeCodes(TAB)).toEqual({ codes: [] });
  });
});

describe("a payment form", () => {
  it("offers the saved cards, or unlocking an account that has some", async () => {
    expect(await show({ cards: [VISA] }, "card")).toBe("cards");
    expect(await show({ cards: [VISA], state: "locked" }, "card")).toBe("locked");
  });

  it("is left alone with no card saved, no account that keeps cards, or cards turned off", async () => {
    expect(await show({ cards: [] }, "card")).toBe("none");
    expect(await show({ cards: [], state: "locked" }, "card")).toBe("none");
    expect(await show({}, "card")).toBe("none");
    expect(await show({ cards: [VISA], settings: { cards: false } }, "card")).toBe("none");
  });
});

describe("a local http page the user allowed filling on", () => {
  const NAS = "http://192.168.1.10:8080/login";
  beforeEach(() => setAllowedInsecureHosts(["192.168.1.10"]));
  afterEach(() => setAllowedInsecureHosts([]));

  it("offers logins, and says the page isn't secure", async () => {
    const vault = [{ id: "1", hostname: "192.168.1.10", username: "admin", password: "pw" }];
    const { offers } = await offersFor({ tabUrl: NAS, vault });
    expect((await offers.forField(TAB, NAS, "login")).show).toBe("logins");
    expect(await offers.logins(TAB)).toMatchObject({
      hostname: "192.168.1.10",
      logins: [{ username: "admin" }],
      insecure: true,
    });
  });

  it("never offers cards", async () => {
    const { offers } = await offersFor({ tabUrl: NAS, cards: [VISA] });
    expect((await offers.forField(TAB, NAS, "card")).show).toBe("none");
  });

  it("isn't marked on https or this computer", async () => {
    const { offers } = await offersFor();
    expect(await offers.logins(TAB)).not.toHaveProperty("insecure");
    const local = await offersFor({ tabUrl: "http://localhost:3000/" });
    expect(await local.offers.logins(TAB)).not.toHaveProperty("insecure");
  });
});

describe("an email field", () => {
  const noHints = { hideMyEmailHint: false, companionEmailsHint: false };

  it("advertises Hide My Email and the app until dismissed, even while locked", async () => {
    expect(await show({ state: "locked" }, "email")).toBe("email");
    expect(await show({ settings: { companionEmailsHint: false } }, "email")).toBe("email");
    expect(await show({ settings: noHints }, "email")).toBe("none");
  });

  it("with the companion app (or one to set up), suggests the contact card's emails", async () => {
    expect(await show({ settings: noHints, companion: "ready" }, "email")).toBe("email");
    expect(await show({ settings: noHints, companion: "needs-setup" }, "email")).toBe("email");
    // not on this computer (Windows): never mentioned
    expect(await show({ settings: { hideMyEmailHint: false }, companion: "unavailable" }, "email")).toBe("none");
  });

  it("that signs in lists the site's logins, or offers to unlock, but never to set up", async () => {
    expect(await show({ settings: noHints }, "email", true)).toBe("email");
    expect(await show({ settings: noHints, state: "locked" }, "email", true)).toBe("email");
    expect(await show({ settings: noHints, state: "needs-setup" }, "email", true)).toBe("none");
    expect(await show({ settings: { ...noHints, inlineMenu: false } }, "email", true)).toBe("none");
    // suggestions when signing up off: a sign-in's email field still lists logins
    expect(await show({ settings: { ...noHints, generatePasswords: false } }, "email", true)).toBe("email");
    expect(await show({ settings: { generatePasswords: false } }, "email")).toBe("none");
  });

  it("suggests Hide My Email as its state says, once on and allowed", async () => {
    const hint = await offersFor();
    expect((await hint.offers.emailSuggestions(TAB)).hideMyEmail).toEqual({ state: "hint" });
    const on = await offersFor({ settings: { hideMyEmail: true } });
    expect((await on.offers.emailSuggestions(TAB)).hideMyEmail).toEqual({
      state: "ready",
      addresses: ["kept@icloud.com"],
    });
    expect(on.deps.aliases.state).toHaveBeenCalledWith("example.com");
    // Firefox's permissions taken back: as if off
    const revoked = await offersFor({ settings: { hideMyEmail: true, hideMyEmailHint: false }, consent: false });
    expect((await revoked.offers.emailSuggestions(TAB)).hideMyEmail).toEqual({ state: "off" });
  });

  it("signed out of iCloud, offers Apple's sheet where the app can show it, and only then asks", async () => {
    const { offers, deps } = await offersFor({ settings: { hideMyEmail: true } });
    const state = vi.mocked(deps.aliases.state);
    await offers.emailSuggestions(TAB);
    expect(deps.companion.canCreateHideMyEmail).not.toHaveBeenCalled();
    state.mockResolvedValue({ state: "signed-out", keepTip: true } as never);
    expect((await offers.emailSuggestions(TAB)).hideMyEmail).toEqual({ state: "signed-out", keepTip: true });
    deps.companion.canCreateHideMyEmail.mockResolvedValue(true);
    expect((await offers.emailSuggestions(TAB)).hideMyEmail).toEqual({
      state: "signed-out",
      keepTip: true,
      sheet: true,
    });
    // iCloud down isn't signed out, but the sheet doesn't need icloud.com either
    state.mockResolvedValue({ state: "error" } as never);
    expect((await offers.emailSuggestions(TAB)).hideMyEmail).toEqual({ state: "error", sheet: true });
  });

  it("says when the iCloud account has no iCloud+", async () => {
    const { offers, deps } = await offersFor({ settings: { hideMyEmail: true } });
    vi.mocked(deps.aliases.state).mockResolvedValue({ state: "needs-upgrade" } as never);
    expect((await offers.emailSuggestions(TAB)).hideMyEmail).toEqual({ state: "needs-icloud-plus" });
  });

  it("suggests the contact card's emails with the app, says how to allow Contacts, hints without it", async () => {
    const ready = await offersFor({ companion: "ready" });
    expect((await ready.offers.emailSuggestions(TAB)).contacts).toEqual({ state: "ready", emails: ["me@example.com"] });

    const denied = await offersFor({ companion: "ready" });
    denied.deps.companion.myEmails.mockRejectedValue(Object.assign(new Error("no"), { code: "needs-contacts" }));
    expect((await denied.offers.emailSuggestions(TAB)).contacts).toEqual({ state: "needs-contacts" });

    const old = await offersFor({ companion: "ready" });
    old.deps.companion.myEmails.mockRejectedValue(new Error("unknown command"));
    expect((await old.offers.emailSuggestions(TAB)).contacts).toEqual({ state: "off" });

    expect((await (await offersFor()).offers.emailSuggestions(TAB)).contacts).toEqual({ state: "hint" });
    const off = await offersFor({ companion: "ready", settings: { suggestEmails: false } });
    expect((await off.offers.emailSuggestions(TAB)).contacts).toEqual({ state: "off" });
  });

  it("that signs in lists the site's saved logins first, or says they need unlocking", async () => {
    const vault = [{ id: "a", hostname: "example.com", username: "alice", password: "pa" }];
    const unlocked = await offersFor({ vault });
    expect((await unlocked.offers.emailSuggestions(TAB, true)).logins).toEqual({
      state: "ready",
      hostname: "example.com",
      logins: [expect.objectContaining({ username: "alice" })],
    });
    const locked = await offersFor({ vault, state: "locked" });
    expect((await locked.offers.emailSuggestions(TAB, true)).logins).toEqual({ state: "locked" });
    expect((await unlocked.offers.emailSuggestions(TAB)).logins).toBeUndefined();
  });
});

describe("the tab's logins", () => {
  const vault = [
    { id: "a", hostname: "example.com", username: "alice", password: "pa" },
    { id: "b", hostname: "example.com", username: "bob", password: "pb" },
  ];

  it("list the one chosen on the sign-in's previous step first", async () => {
    const { offers, memory } = await offersFor({ vault });
    memory.chosenLogin.mockReturnValue({ username: "bob", ref: itemRef("apple", "b") });
    const listed = await offers.logins(TAB);
    expect(listed.logins.map((l) => l.username)).toEqual(["bob", "alice"]);
    expect(listed.chosen).toBe(itemRef("apple", "b"));
    expect(memory.chosenLogin).toHaveBeenCalledWith("example.com", TAB);
  });

  it("list a login of another site linked to the tab before all", async () => {
    const { offers, memory } = await offersFor({ vault });
    const ref = itemRef("apple", "bank");
    memory.linkedLogin.mockReturnValue({
      ref,
      account: "apple",
      username: "customer-42",
      thisSite: false,
    } as FoundLogin);
    const listed = await offers.logins(TAB);
    expect(listed.logins.map((l) => l.username)).toEqual(["customer-42", "alice", "bob"]);
    expect(listed.linked).toBe(ref);
    expect(listed.logins[0]).not.toHaveProperty("thisSite");
  });

  it("list the one last filled on the site first, after one chosen on the previous step", async () => {
    const vault3 = [...vault, { id: "c", hostname: "example.com", username: "carol", password: "pc" }];
    const { offers, memory, lastUsed } = await offersFor({ vault: vault3 });
    lastUsed.lastOf.mockResolvedValue(itemRef("apple", "c"));
    const listed = await offers.logins(TAB);
    expect(listed.logins.map((l) => l.username)).toEqual(["carol", "alice", "bob"]);
    expect(listed.lastUsed).toBe(itemRef("apple", "c"));
    expect(lastUsed.lastOf).toHaveBeenCalledWith(
      "example.com",
      vault3.map(({ id }) => itemRef("apple", id)),
    );

    memory.chosenLogin.mockReturnValue({ username: "bob", ref: itemRef("apple", "b") });
    expect((await offers.logins(TAB)).logins.map((l) => l.username)).toEqual(["bob", "carol", "alice"]);
  });

  it("keep their order when none was filled here, or remembering fails", async () => {
    const { offers, lastUsed } = await offersFor({ vault });
    expect(await offers.logins(TAB)).not.toHaveProperty("lastUsed");
    lastUsed.lastOf.mockRejectedValue(new Error("storage"));
    expect((await offers.logins(TAB)).logins.map((l) => l.username)).toEqual(["alice", "bob"]);
  });

  it("put the one last filled first in an email field's list too", async () => {
    const { offers, lastUsed } = await offersFor({ vault });
    lastUsed.lastOf.mockResolvedValue(itemRef("apple", "b"));
    const { logins } = await offers.emailSuggestions(TAB, true);
    expect(logins).toMatchObject({ state: "ready", lastUsed: itemRef("apple", "b") });
    expect(logins?.state === "ready" && logins.logins.map((l) => l.username)).toEqual(["bob", "alice"]);
  });

  describe("for the account the page names", () => {
    const names = [
      { id: "a", hostname: "example.com", username: "alice@example.com", password: "pa" },
      { id: "b", hostname: "example.com", username: "bob@example.com", password: "pb" },
      { id: "c", hostname: "example.com", username: "carol@example.com", password: "pc" },
    ];
    const order = async (offers: MenuOffers, ...accounts: string[]) =>
      (await offers.logins(TAB, accounts)).logins.map(({ username }) => username.split("@")[0]);

    it("list its login first, before the one last filled, which stays marked", async () => {
      const { offers, lastUsed } = await offersFor({ vault: names });
      lastUsed.lastOf.mockResolvedValue(itemRef("apple", "c"));
      expect(await order(offers)).toEqual(["carol", "alice", "bob"]);
      expect(await order(offers, "Bob@Example.com")).toEqual(["bob", "carol", "alice"]);
      expect((await offers.logins(TAB, ["bob@example.com"])).lastUsed).toBe(itemRef("apple", "c"));
    });

    it("go by the first name that's saved, and keep their order when none is", async () => {
      const { offers } = await offersFor({ vault: names });
      expect(await order(offers, "help@example.com", "carol@example.com", "bob@example.com")).toEqual([
        "carol",
        "alice",
        "bob",
      ]);
      expect(await order(offers, "", "help@example.com", "bob@other.com")).toEqual(["alice", "bob", "carol"]);
    });

    it("match a name without its domain, unless it could be two accounts", async () => {
      const { offers } = await offersFor({ vault: names });
      expect(await order(offers, "bob")).toEqual(["bob", "alice", "carol"]);
      const twoBobs = [...names, { id: "d", hostname: "example.com", username: "bob@work.com", password: "pd" }];
      const { offers: unsure } = await offersFor({ vault: twoBobs });
      expect(await order(unsure, "bob")).toEqual(["alice", "bob", "carol", "bob"]);
    });

    it("show it in place of the one chosen before, when the page went on with another", async () => {
      const { offers, memory } = await offersFor({ vault: names });
      memory.chosenLogin.mockReturnValue({ username: "bob@example.com", ref: itemRef("apple", "b") });
      expect(await offers.logins(TAB, ["carol@example.com"])).toMatchObject({ chosen: itemRef("apple", "c") });
      expect(await order(offers, "carol@example.com")).toEqual(["carol", "alice", "bob"]);
      expect(await offers.logins(TAB, ["help@example.com"])).toMatchObject({ chosen: itemRef("apple", "b") });
    });

    it("are never more or fewer for it: the menu's height would tell the page it's saved", async () => {
      const { offers } = await offersFor({ vault: names });
      const saved = await offers.logins(TAB, ["bob@example.com"]);
      const unsaved = await offers.logins(TAB, ["nobody@example.com"]);
      expect(saved.logins).toHaveLength(unsaved.logins.length);
      expect(saved).not.toHaveProperty("chosen");
    });
  });

  it("are none on a page that can't be filled", async () => {
    expect(await (await offersFor({ vault, tabUrl: null })).offers.logins(TAB)).toEqual({ logins: [] });
  });
});

describe("minimal mode's field icons", () => {
  it("mark the fields that would get a menu, asking once per kind of field", async () => {
    const { offers, deps } = await offersFor({
      settings: { minimalMode: true, ...{ hideMyEmailHint: false, companionEmailsHint: false } },
    });
    const spy = vi.spyOn(deps.accounts, "connect");
    const fields = [
      { kind: "login", signIn: false },
      { kind: "login", signIn: false },
      { kind: "one-time-code", signIn: false },
      { kind: "email", signIn: false },
    ] as const;
    expect(await offers.icons(TAB, PAGE, [...fields])).toEqual([true, true, false, false]);
    // the two login fields: one question
    expect(spy.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("are none outside minimal mode", async () => {
    const { offers } = await offersFor();
    expect(await offers.icons(TAB, PAGE, [{ kind: "login", signIn: false }])).toEqual([false]);
  });
});

describe("new passwords", () => {
  const context = (rules = {}, username = "", asksForUsername = true) => ({
    rules,
    username,
    asksForUsername,
    visible: true,
  });
  const url = new URL(PAGE);

  it("are a strong one and one without special characters", async () => {
    const { offers } = await offersFor();
    const passwords = await offers.passwords(context(), url);
    expect(passwords).toMatchObject({ strong: { strength: "strong" }, alphanumeric: expect.any(Object) });
  });

  it("are none when the site's rules leave nothing worth suggesting, saying why", async () => {
    const { offers } = await offersFor();
    expect(await offers.passwords(context({ maxLength: 1 }), url)).toEqual({ unavailable: expect.any(String) });
  });

  it("follow the site's limits, weaker if they must be, and need special characters if it does", async () => {
    const { offers } = await offersFor();
    const short = await offers.passwords(context({ maxLength: 8 }), url);
    expect("strong" in short && short.strong.password).toHaveLength(8);
    expect("strong" in short && short.strong.strength).not.toBe("strong");
    const special = await offers.passwords(
      context({ passwordRules: "required: lower; required: upper; required: digit; required: [!#]; minlength: 24" }),
      url,
    );
    expect(special).not.toHaveProperty("alphanumeric");
    // digits only (a PIN): one suggestion, as an alternative couldn't differ
    const pin = await offers.passwords(context({ passwordRules: "allowed: digit; minlength: 12; maxlength: 12" }), url);
    expect(pin).toMatchObject({ strong: { password: expect.stringMatching(/^\d{12}$/) } });
    expect(pin).not.toHaveProperty("alphanumeric");
    expect("strong" in special && special.strong.password).toMatch(/[!#]/);
  });

  it("say whose they are only on a form that asks for no username (a reset)", async () => {
    const { offers, memory } = await offersFor();
    memory.accountFor.mockResolvedValue("bob");
    expect(await offers.passwords(context({}, "", false), url)).toMatchObject({ account: "bob" });
    // a sign-up's empty email field is the user's to fill
    expect(await offers.passwords(context({}, "", true), url)).not.toHaveProperty("account");
    expect(await offers.passwords(context({}, "alice", false), url)).not.toHaveProperty("account");
  });
});
