// Adding a site's verification code (docs/adding-codes.md): what's offered for every mix of
// accounts, states, logins and codes, and what each choice does, through the real background code.

import { totp } from "@app/otp";
import { describe, expect, it } from "vitest";
import { Accounts } from "../../src/accounts/registry.ts";
import type { AccountState, CodeAdding } from "../../src/accounts/types.ts";
import { CodeSetups, type CodeSetupsState, KEEP_SETUP_MS } from "../../src/background/code-setups.ts";
import { isAdded, setupRows } from "../../src/codes/rows.ts";
import type { CodeSetupView, CodeTarget } from "../../src/messages.ts";
import { MemoryAccount, type MemoryCode, type MemoryLogin } from "../support/memory-account.ts";

const TAB = 1;
const PAGE = new URL("https://www.example.com/settings/2fa");
const KEY = "JBSWY3DPEHPK3PXP";
const OTHER_KEY = "GEZDGNBVGY3TQOJQ";
const uriOf = (key = KEY, username = "ann") => `otpauth://totp/Acme:${username}?secret=${key}&issuer=Acme`;
const NOW = 1_800_000_000_000;

/** Like Bitwarden, like Apple Passwords, like Strongbox. */
const HOWS = ["direct", "in-app", undefined] as const;
const STATES: AccountState[] = ["unlocked", "locked", "needs-setup", "unavailable"];
/** Which logins it has for the site, each with the code it has: this setup's, another, or none. */
const VAULTS = {
  empty: [],
  "one without": [["ann", undefined]],
  "one with another": [["ann", OTHER_KEY]],
  "one with this": [["ann", KEY]],
  "two without": [
    ["bob", undefined],
    ["ann", undefined],
  ],
  "two, one with another": [
    ["bob", undefined],
    ["ann", OTHER_KEY],
  ],
  "another person's": [["bob", undefined]],
} satisfies Record<string, [string, string | undefined][]>;

interface Case {
  how: CodeAdding["kind"] | undefined;
  state: AccountState;
  vault: keyof typeof VAULTS;
}
const CASES: Case[] = HOWS.flatMap((how) =>
  STATES.flatMap((state) => (Object.keys(VAULTS) as Case["vault"][]).map((vault) => ({ how, state, vault }))),
);

async function accountFor({ how, state, vault }: Case, id: string) {
  const logins: MemoryLogin[] = VAULTS[vault].map(([username]) => ({
    id: username,
    hostname: "www.example.com",
    username,
    password: "pw",
  }));
  const codes: MemoryCode[] = VAULTS[vault].flatMap(([username, key]) =>
    key ? [{ id: `c-${username}`, hostname: "www.example.com", username, digits: "", uri: uriOf(key, username) }] : [],
  );
  const account = new MemoryAccount(id, `Vault ${id}`, logins).keepCodes(codes, how);
  if (state === "unlocked") await account.unlock.unlock("secret");
  else account.setState(state);
  return { account, codes };
}

async function setUp(...cases: Case[]) {
  const made = await Promise.all(cases.map((one, i) => accountFor(one, `a${i}`)));
  const accounts = new Accounts(
    made.map(({ account }) => ({
      account,
      defaults: async () => ({ lockOnScreenLock: false, touchId: false, lockAfterMinutes: 0, passkeys: true }),
    })),
    { load: async () => undefined, save: async () => {} },
  );
  await accounts.ready;
  const clock = { now: NOW };
  const store: { state: CodeSetupsState | undefined } = { state: undefined };
  const make = () =>
    new CodeSetups({
      accounts,
      load: async () => structuredClone(store.state),
      save: async (state) => {
        store.state = structuredClone(state);
      },
      now: () => clock.now,
    });
  return { setups: make(), make, accounts, made, clock, store };
}

const found = (...uris: string[]) => [{ uris }];

async function only(setups: CodeSetups, url = PAGE): Promise<CodeSetupView> {
  const views = await setups.views(TAB, url);
  expect(views).toHaveLength(1);
  return views[0] as CodeSetupView;
}

/** The spec's table, for one account. */
function expected({ how, state, vault }: Case): [kind: CodeTarget["kind"], username?: string][] {
  if (state === "needs-setup" || state === "unavailable") return [];
  if (how === undefined) return [["copy"]];
  if (state === "locked") return [[how === "direct" ? "unlock" : "hand-over"]];
  const logins: [string, string | undefined][] = VAULTS[vault];
  if (logins.length === 0) return [[how === "direct" ? "new" : "hand-over"]];
  // the one the setup names first
  const ordered = [...logins].sort(([a], [b]) => Number(b === "ann") - Number(a === "ann"));
  return ordered.map(([username, key]) => {
    if (!key) return ["add", username];
    if (how === "in-app") return ["has-code", username];
    return [key === KEY ? "added" : "replace", username];
  });
}
const kinds = (targets: CodeTarget[]) =>
  targets.map((target) => ("username" in target ? [target.kind, target.username] : [target.kind]));

describe("what's offered for a setup", () => {
  it.each(CASES)("$how, $state, $vault", async (one) => {
    const { setups } = await setUp(one);
    await setups.found(TAB, PAGE, found(uriOf()));
    const views = await setups.views(TAB, PAGE);
    expect(kinds(views.flatMap(({ targets }) => targets))).toEqual(expected(one));
    // nothing to do: not shown at all
    if (expected(one).length === 0) expect(views).toEqual([]);
    // the key never leaves the background
    expect(JSON.stringify(views)).not.toContain(KEY);
  });

  it("is, with two accounts, what each offers, copying offered once", async () => {
    const some = CASES.filter(({ vault }) => ["empty", "two, one with another"].includes(vault));
    for (const a of some) {
      for (const b of some) {
        const { setups } = await setUp(a, b);
        await setups.found(TAB, PAGE, found(uriOf()));
        const targets = (await setups.views(TAB, PAGE)).flatMap((view) => view.targets);
        const all = [...expected(a), ...expected(b)];
        const copies = all.filter(([kind]) => kind === "copy").length;
        const want =
          copies === 2 ? all.filter(([kind], i) => kind !== "copy" || i === all.findIndex(([k]) => k === "copy")) : all;
        expect(kinds(targets), JSON.stringify([a, b])).toEqual(want);
      }
    }
  });

  it("has a row for everything that can be done", async () => {
    for (const one of CASES) {
      const { setups, accounts } = await setUp(one);
      await setups.found(TAB, PAGE, found(uriOf()));
      const views = await accounts.views();
      for (const setup of await setups.views(TAB, PAGE)) {
        const rows = setupRows(setup, views);
        expect(rows.length, JSON.stringify(one)).toBe(setup.targets.filter(({ kind }) => kind !== "added").length);
        expect(rows.every(({ title }) => title !== "")).toBe(true);
        expect(isAdded(setup)).toBe(one.vault === "one with this" && one.how === "direct" && one.state === "unlocked");
      }
    }
  });

  it("lists a login of the domain's other site last, saying which", async () => {
    const { setups, made } = await setUp({ how: "direct", state: "unlocked", vault: "another person's" });
    made[0]?.account.vault.unshift({
      id: "x",
      hostname: "shop.example.com",
      username: "zed",
      password: "",
      alsoOfferedOn: ["www.example.com"],
    });
    await setups.found(TAB, PAGE, found(uriOf()));
    expect((await only(setups)).targets).toMatchObject([
      { username: "bob" },
      { username: "zed", site: "shop.example.com" },
    ]);
  });

  it("still offers the other accounts when one can't be read", async () => {
    const { setups, made } = await setUp(
      { how: "direct", state: "unlocked", vault: "one without" },
      { how: "in-app", state: "locked", vault: "empty" },
    );
    const adding = made[0]?.account.oneTimeCodes?.adding;
    if (adding?.kind === "direct") adding.logins = async () => Promise.reject(new Error("offline"));
    await setups.found(TAB, PAGE, found(uriOf()));
    expect(kinds((await only(setups)).targets)).toEqual([["hand-over"]]);
  });
});

describe("adding one", () => {
  const annsCode = (codes: MemoryCode[]) => codes.find((code) => code.username === "ann")?.uri;

  it("saves it in the login, then gives the digits; the setup is forgotten once filled", async () => {
    const { setups, made, store } = await setUp({ how: "direct", state: "unlocked", vault: "one without" });
    await setups.found(TAB, PAGE, found(uriOf()));
    const { id, targets } = await only(setups);
    const [target] = targets as [CodeTarget & { ref: string }];
    const digits = await setups.add(TAB, PAGE, { setup: id, account: "a0", ref: target.ref });
    expect(digits).toBe(await totp(KEY, NOW));
    expect(annsCode(made[0]?.codes ?? [])).toBe(uriOf());
    expect(kinds((await only(setups)).targets)).toEqual([["added", "ann"]]);
    await setups.filled(TAB, id);
    expect(await setups.views(TAB, PAGE)).toEqual([]);
    expect(JSON.stringify(store.state)).not.toContain(KEY);
  });

  it("keeps another code unless told to replace it", async () => {
    const { setups, made } = await setUp({ how: "direct", state: "unlocked", vault: "one with another" });
    await setups.found(TAB, PAGE, found(uriOf()));
    const { id, targets } = await only(setups);
    const { ref } = targets[0] as CodeTarget & { ref: string };
    await expect(setups.add(TAB, PAGE, { setup: id, account: "a0", ref })).rejects.toThrow();
    expect(annsCode(made[0]?.codes ?? [])).toBe(uriOf(OTHER_KEY));
    await setups.add(TAB, PAGE, { setup: id, account: "a0", ref, replace: true });
    expect(annsCode(made[0]?.codes ?? [])).toBe(uriOf());
  });

  it("makes a new login with the setup's username when the site has none", async () => {
    const { setups, made } = await setUp({ how: "direct", state: "unlocked", vault: "empty" });
    await setups.found(TAB, PAGE, found(uriOf()));
    await setups.add(TAB, PAGE, { setup: (await only(setups)).id, account: "a0" });
    expect(made[0]?.account.vault).toMatchObject([{ username: "ann", hostname: "www.example.com" }]);
  });

  it("gives no digits when it couldn't be saved, or for another account's login", async () => {
    const { setups } = await setUp(
      { how: "direct", state: "unlocked", vault: "one without" },
      { how: "direct", state: "unlocked", vault: "one without" },
    );
    await setups.found(TAB, PAGE, found(uriOf()));
    const { id, targets } = await only(setups);
    const { ref } = targets[0] as CodeTarget & { ref: string };
    await expect(setups.add(TAB, PAGE, { setup: id, account: "a1", ref })).rejects.toThrow();
    await expect(setups.add(TAB, PAGE, { setup: "gone", account: "a0", ref })).rejects.toThrow();
  });
});

describe("adding one in an app that can't say whether it was added", () => {
  it("names the login's site to the app, then asks, and keeps asking after a fill", async () => {
    const { setups, made } = await setUp({ how: "in-app", state: "unlocked", vault: "two without" });
    await setups.found(TAB, PAGE, found(uriOf()));
    const { id, targets } = await only(setups);
    const { ref } = targets[0] as CodeTarget & { ref: string };
    await setups.handOver(TAB, PAGE, { setup: id, account: "a0", ref });
    const [sent] = made[0]?.account.openedWith ?? [];
    expect(new URL(sent?.uri ?? "").searchParams.get("issuer")).toBe("www.example.com");
    expect(kinds((await only(setups)).targets)).toEqual([["handed-over"]]);
    expect(await setups.confirmed(TAB, PAGE, id)).toBe(await totp(KEY, NOW));
    // the site may turn the digits down: they're offered again, as the account can't list them yet
    await setups.filled(TAB, id);
    expect(kinds((await only(setups)).targets)).toEqual([["handed-over"]]);
  });

  it("names the page's domain while locked, when the login isn't known", async () => {
    const { setups, made } = await setUp({ how: "in-app", state: "locked", vault: "one without" });
    await setups.found(TAB, PAGE, found(uriOf()));
    await setups.handOver(TAB, PAGE, { setup: (await only(setups)).id, account: "a0" });
    expect(new URL(made[0]?.account.openedWith[0]?.uri ?? "").searchParams.get("issuer")).toBe("example.com");
  });

  it("says on that site to unlock again for the code, until then or until it's listed", async () => {
    const { setups, made, accounts } = await setUp({
      how: "in-app",
      state: "unlocked",
      vault: "two, one with another",
    });
    const listed = () => accounts.oneTimeCodes(PAGE);
    await setups.found(TAB, PAGE, found(uriOf(KEY, "bob")));
    const { id } = await only(setups);
    await setups.handOver(TAB, PAGE, { setup: id, account: "a0" });
    // the user may still have cancelled in the app: nothing is claimed
    expect(await setups.unlistedAccount(PAGE, await listed())).toBeUndefined();
    await setups.confirmed(TAB, PAGE, id);
    expect(await setups.unlistedAccount(new URL("https://example.com/login"), await listed())).toBe("a0");
    expect(await setups.unlistedAccount(new URL("https://other.org/"), [])).toBeUndefined();
    // a new login's code is listed at once: nothing to unlock for
    made[0]?.codes.push({ id: "n", hostname: "www.example.com", username: "bob", digits: "" });
    expect(await setups.unlistedAccount(PAGE, await listed())).toBeUndefined();
    made[0]?.codes.pop();
    await setups.locked("a0");
    expect(await setups.unlistedAccount(PAGE, await listed())).toBeUndefined();
  });

  it("gives the key to copy where only pasting works, then asks the same", async () => {
    const { setups } = await setUp({ how: undefined, state: "locked", vault: "empty" });
    await setups.found(TAB, PAGE, found(uriOf()));
    const { id } = await only(setups);
    expect(await setups.copyable(TAB, PAGE, { setup: id, account: "a0" })).toBe(KEY);
    expect(kinds((await only(setups)).targets)).toEqual([["handed-over"]]);
    await setups.confirmed(TAB, PAGE, id);
    expect(await setups.unlistedAccount(PAGE, [])).toBeUndefined();
  });
});

describe("a setup is kept", () => {
  const one: Case = { how: "direct", state: "unlocked", vault: "one without" };
  const keys = async (setups: CodeSetups, url = PAGE, tab = TAB) => (await setups.views(tab, url)).map(({ id }) => id);

  it("for its tab and site, across the site's pages and a restarted background", async () => {
    const { setups, make } = await setUp(one);
    await setups.found(TAB, PAGE, found(uriOf()));
    const [id] = await keys(setups);
    await setups.found(TAB, new URL("https://accounts.example.com/confirm"), []);
    await setups.tabMoved(TAB, "https://accounts.example.com/confirm");
    expect(await keys(setups, new URL("https://accounts.example.com/confirm"))).toEqual([id]);
    expect(await keys(make())).toEqual([id]);
    expect(await keys(setups, PAGE, 2)).toEqual([]);
    expect(await keys(setups, new URL("https://evil.example/"))).toEqual([]);
  });

  it("until the tab leaves the site or closes, an account locks, or ten minutes pass", async () => {
    for (const end of [
      (setups: CodeSetups) => setups.tabMoved(TAB, "https://other.org/"),
      (setups: CodeSetups) => setups.tabMoved(TAB),
      (setups: CodeSetups) => setups.locked("a0"),
    ]) {
      const { setups, store } = await setUp(one);
      await setups.found(TAB, PAGE, found(uriOf()));
      await end(setups);
      expect(await keys(setups)).toEqual([]);
      expect(JSON.stringify(store.state)).not.toContain(KEY);
    }
    const { setups, clock, store } = await setUp(one);
    await setups.found(TAB, PAGE, found(uriOf()));
    clock.now += KEEP_SETUP_MS;
    expect(await keys(setups)).toEqual([]);
    await setups.found(2, PAGE, found(uriOf(OTHER_KEY)));
    expect(JSON.stringify(store.state)).not.toContain(KEY);
  });

  it("as the page shows it: another QR code starts over, the same one carries on", async () => {
    const { setups } = await setUp({ ...one, how: "in-app" });
    await setups.found(TAB, PAGE, found(uriOf()));
    const first = await only(setups);
    await setups.handOver(TAB, PAGE, { setup: first.id, account: "a0" });
    // the same key, as a link this time
    await setups.found(TAB, PAGE, found(`otpauth://totp/x?secret=${KEY.toLowerCase()}`, uriOf()));
    expect(await only(setups)).toMatchObject({ id: first.id, targets: [{ kind: "handed-over" }] });
    await setups.found(TAB, PAGE, found(uriOf(OTHER_KEY)));
    expect(kinds((await only(setups)).targets)).toEqual([["add", "ann"]]);
  });

  it("each by itself when a page shows two", async () => {
    const { setups } = await setUp(one);
    await setups.found(TAB, PAGE, found(uriOf(KEY, "ann"), uriOf(OTHER_KEY, "bob")));
    expect((await setups.views(TAB, PAGE)).map(({ username }) => username)).toEqual(["ann", "bob"]);
  });

  it("when the user pastes one, and only if it's one", async () => {
    const { setups } = await setUp(one);
    expect(await setups.given(TAB, PAGE, "hello")).toBe(false);
    expect(await setups.views(TAB, PAGE)).toEqual([]);
    expect(await setups.given(TAB, PAGE, "jbsw y3dp ehpk 3pxp")).toBe(true);
    expect(kinds((await only(setups)).targets)).toEqual([["add", "ann"]]);
  });
});
