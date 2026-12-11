import { describe, expect, it } from "vitest";
import type { SaveKind } from "../../src/accounts/save-to.ts";
import type { Card } from "../../src/accounts/types.ts";
import { type SaveItem, Saving } from "../../src/saving/plan.ts";
import { MemoryAccount, type MemoryCard } from "../support/memory-account.ts";

const TAB = { tabId: 1 };
const VISA: MemoryCard = { id: "c1", name: "Travel", holder: "Ada", number: "4111111111111111", code: "123" };
const NEW_CARD: Card = { holder: "Ada", number: "5555555555554444", code: "321" };

function login(username: string, password: string): SaveItem {
  return { kind: "login", login: { hostname: "example.com", username, password } };
}
const card = (c: Card): SaveItem => ({ kind: "card", card: c });

/** Accounts in the user's order, with `picked` the default per kind. */
function setUp(accounts: MemoryAccount[], picked: Partial<Record<SaveKind, string>> = {}) {
  const saving = new Saving({ all: accounts, ready: Promise.resolve() }, async (kind) => picked[kind]);
  return saving;
}

function wallet(id: string, label: string, cards: MemoryCard[] = [], detail?: string) {
  const account = new MemoryAccount(
    id,
    label,
    [],
    "secret",
    cards.map((c) => ({ ...c })),
  );
  if (detail) Object.defineProperty(account, "detail", { value: detail });
  return account;
}

const unlock = (...accounts: MemoryAccount[]) => Promise.all(accounts.map((a) => a.unlock.unlock("secret")));

describe("Saving.plan", () => {
  it("offers nothing when no account keeps that kind of item", async () => {
    const apple = new MemoryAccount("apple", "Apple", []);
    await unlock(apple);
    expect(await setUp([apple]).plan(card(NEW_CARD))).toEqual({ step: "none" });
  });

  it("asks nothing about an item an unlocked account has as is, even if another has it changed", async () => {
    const personal = wallet("personal", "Personal", [VISA]);
    const work = wallet("work", "Work", [{ ...VISA, code: "999" }]);
    await unlock(personal, work);
    const plan = await setUp([work, personal]).plan(card({ holder: "Ada", number: VISA.number, code: "123" }));
    expect(plan).toMatchObject({ step: "saved", in: { account: "personal" }, name: "Travel" });
  });

  it("updates an item where it's saved, saying what changes", async () => {
    const personal = wallet("personal", "Personal", [VISA]);
    const work = wallet("work", "Work");
    await unlock(personal, work);
    const plan = await setUp([work, personal], { card: "work" }).plan(card({ ...VISA, code: "999" }));
    expect(plan).toMatchObject({
      step: "update",
      to: { account: "personal", state: "ready" },
      name: "Travel",
      changes: [{ part: "code" }],
      others: [],
    });
  });

  it("updates, of two accounts that have it, the one it was filled from, offering the other", async () => {
    const personal = wallet("personal", "Personal", [VISA]);
    const work = wallet("work", "Work", [VISA]);
    await unlock(personal, work);
    const saving = setUp([personal, work]);
    const changed = card({ ...VISA, code: "999" });
    expect(await saving.plan(changed)).toMatchObject({ to: { account: "personal" }, others: [{ account: "work" }] });
    expect(await saving.plan(changed, { filledFrom: "work" })).toMatchObject({
      to: { account: "work" },
      others: [{ account: "personal" }],
    });
  });

  it("saves a new item to the kind's default account, offering the others", async () => {
    const personal = wallet("personal", "Personal");
    const work = wallet("work", "Work");
    await unlock(personal, work);
    const plan = await setUp([personal, work], { card: "work", login: "personal" }).plan(card(NEW_CARD));
    expect(plan).toMatchObject({ step: "new", to: { account: "work" }, others: [{ account: "personal" }] });
    const logins = await setUp([personal, work], { card: "work", login: "personal" }).plan(login("bob", "pw"));
    expect(logins).toMatchObject({ step: "new", to: { account: "personal" } });
  });

  it("uses the first account in the user's order when none is picked", async () => {
    const personal = wallet("personal", "Personal");
    const work = wallet("work", "Work");
    await unlock(personal, work);
    expect(await setUp([work, personal]).plan(card(NEW_CARD))).toMatchObject({ to: { account: "work" } });
  });

  it("names a locked default rather than saving elsewhere", async () => {
    const personal = wallet("personal", "Personal");
    const work = wallet("work", "Work");
    await unlock(personal);
    const plan = await setUp([personal, work], { card: "work" }).plan(card(NEW_CARD));
    expect(plan).toMatchObject({
      step: "new",
      to: { account: "work", state: "locked" },
      others: [{ account: "personal", state: "ready" }],
    });
    // and so when none is picked: the first in order, locked or not
    expect(await setUp([work, personal]).plan(card(NEW_CARD))).toMatchObject({ to: { account: "work" } });
  });

  it("names the default with everything locked, offering the other locked ones", async () => {
    const personal = wallet("personal", "Personal");
    const work = wallet("work", "Work");
    const plan = await setUp([personal, work], { login: "work" }).plan(login("bob", "pw"));
    expect(plan).toMatchObject({
      step: "new",
      to: { account: "work", state: "locked" },
      others: [{ account: "personal", state: "locked" }],
    });
  });

  it("takes the account the user picked for this save over the default", async () => {
    const personal = wallet("personal", "Personal");
    const work = wallet("work", "Work");
    const plan = await setUp([personal, work], { card: "work" }).plan(card(NEW_CARD), { prefer: "personal" });
    expect(plan).toMatchObject({ to: { account: "personal" }, others: [{ account: "work" }] });
  });

  it("says a default can't be used here, offering the others; with none, offers nothing", async () => {
    const apple = new MemoryAccount("apple", "Apple", []);
    const bitwarden = wallet("bw", "Bitwarden");
    apple.makeUnavailable();
    await unlock(bitwarden);
    const plan = await setUp([apple, bitwarden], { login: "apple" }).plan(login("bob", "pw"));
    expect(plan).toMatchObject({
      step: "new",
      to: { account: "apple", state: "unavailable" },
      others: [{ account: "bw" }],
    });
    expect(await setUp([apple], { login: "apple" }).plan(login("bob", "pw"))).toEqual({ step: "none" });
  });

  it("says which locked accounts may have a card, as far as they can tell", async () => {
    const personal = wallet("personal", "Personal");
    const work = wallet("work", "Work", [VISA]);
    const empty = wallet("empty", "Empty");
    await unlock(personal);
    const plan = await setUp([personal, work, empty]).plan(card(NEW_CARD));
    expect(plan).toMatchObject({ mayHave: [{ account: "work" }] });
    // a locked account can't tell which sites it has logins for: that's never said
    expect(await setUp([personal, work]).plan(login("bob", "pw"))).toMatchObject({ mayHave: [] });
  });

  it("tells two accounts of the same label apart by their email", async () => {
    const a = wallet("a", "Bitwarden", [], "me@home.example");
    const b = wallet("b", "Bitwarden", [], "me@work.example");
    const plan = await setUp([a, b]).plan(card(NEW_CARD));
    expect(plan).toMatchObject({
      to: { name: "Bitwarden (me@home.example)" },
      others: [{ name: "Bitwarden (me@work.example)" }],
    });
    const single = await setUp([wallet("c", "Bitwarden", [], "me@x.example")]).plan(card(NEW_CARD));
    expect(single).toMatchObject({ to: { name: "Bitwarden" } });
  });
});

describe("Saving.write", () => {
  it("won't write to a locked account", async () => {
    const work = wallet("work", "Work");
    expect(await setUp([work]).write("work", card(NEW_CARD), "new", TAB)).toEqual({ status: "locked" });
  });

  it("checks again first: saved as is by now, or saved with something else", async () => {
    const work = wallet("work", "Work", [VISA]);
    await unlock(work);
    const saving = setUp([work]);
    expect(await saving.write("work", card({ ...VISA }), "new", TAB)).toEqual({ status: "already", name: "Travel" });
    // agreed to a new card, but it's saved with another code: that's an update, not agreed to
    expect(await saving.write("work", card({ ...VISA, code: "999" }), "new", TAB)).toMatchObject({
      status: "changed",
      changes: [{ part: "code" }],
    });
    expect(await saving.write("work", card({ ...VISA, code: "999" }), "update", TAB)).toMatchObject({
      status: "written",
      update: true,
    });
    expect(await saving.write("work", card(NEW_CARD), "new", TAB)).toMatchObject({ status: "written", update: false });
    expect((await work.cards?.list())?.map((c) => c.last4)).toEqual(["1111", "4444"]);
  });

  it("leaves a provider that asks itself to tell new from changed", async () => {
    const apple = new MemoryAccount("apple", "Apple", [
      { id: "a", hostname: "example.com", username: "alice", password: "old" },
    ]);
    Object.assign(apple.logins.saving, { asksFirst: true });
    await unlock(apple);
    const result = await setUp([apple]).write("apple", login("alice", "new"), "new", TAB);
    expect(result).toMatchObject({ status: "written" });
    expect(apple.saved).toHaveLength(1);
  });

  it("saves a changed password under the login's own spelling of its username, as macOS needs to update it", async () => {
    const apple = new MemoryAccount("apple", "Apple", [
      { id: "s", hostname: "example.com", username: "saved@example.com", password: "old" },
    ]);
    // Apple Passwords finds a login whatever the case of its username
    const saving = apple.logins.saving;
    Object.assign(saving, {
      asksFirst: true,
      change: async ({ username }: { username: string }) =>
        username.toLowerCase() === "saved@example.com"
          ? { kind: "update", username: "saved@example.com" }
          : { kind: "new" },
    });
    await unlock(apple);
    await setUp([apple]).write("apple", login("Saved@example.com", "a-new-password"), "update", TAB);
    await setUp([apple]).write("apple", login("Other@example.com", "pw"), "new", TAB);
    expect(apple.saved.map((s) => s.username)).toEqual(["saved@example.com", "Other@example.com"]);
  });

  it("never writes a changed password to an account that can't update one (Strongbox)", async () => {
    const strongbox = new MemoryAccount("strongbox", "Strongbox", [
      { id: "s", hostname: "example.com", username: "alice", password: "old" },
    ]);
    Object.assign(strongbox.logins.saving, { updates: false });
    await unlock(strongbox);
    const saving = setUp([strongbox]);
    expect(await saving.plan(login("alice", "new"))).toMatchObject({
      step: "update",
      to: { account: "strongbox", updates: false },
    });
    await expect(saving.write("strongbox", login("alice", "new"), "update", TAB)).rejects.toThrow();
    expect(strongbox.saved).toEqual([]);
    // a new login still saves there
    expect(await saving.write("strongbox", login("bob", "pw"), "new", TAB)).toMatchObject({ status: "written" });
  });

  it("refuses an account that was removed", async () => {
    await expect(setUp([]).write("gone", card(NEW_CARD), "new", TAB)).rejects.toThrow("removed");
  });
});
