import { describe, expect, it, vi } from "vitest";
import { type AskPlan, offerSave, type SaveFlow, settled } from "../../src/saving/offer-save.ts";
import { type AllPlan, type SaveItem, Saving } from "../../src/saving/plan.ts";
import { MemoryAccount } from "../support/memory-account.ts";

const TAB = { tabId: 1 };
const hostname = "example.com";

async function account(asksFirst = false, unlocked = true) {
  const memory = new MemoryAccount("memory", "Memory", [
    { id: "a", hostname: "example.com", username: "alice", password: "pw-alice" },
  ]);
  Object.assign(memory.logins.saving, { asksFirst });
  if (unlocked) await memory.unlock.unlock("secret");
  return { memory, saving: new Saving({ all: [memory], ready: Promise.resolve() }, async () => undefined) };
}

/** A prompt that answers with `answer` (saving to the plan's account on yes), recording what it was asked. */
function prompt(yes: boolean) {
  const asked: { plan: AskPlan; subject: ReturnType<SaveFlow["subject"]> }[] = [];
  const fn = vi.fn(async (flow: SaveFlow, plan: AskPlan | AllPlan) => {
    if (plan.step === "all") throw new Error("one account was picked");
    asked.push({ plan, subject: flow.subject(plan) });
    if (!yes) return { status: "not-saved" } as const;
    const result = await flow.write(plan.to.account, plan.step);
    return result.status === "written" ? result.outcome : ({ status: "not-saved" } as const);
  });
  return Object.assign(fn, { asked });
}

const login = (username: string, password: string): SaveItem => ({
  kind: "login",
  login: { hostname, username, password },
});

describe("offerSave", () => {
  it("asks nothing about a login the account has as is", async () => {
    const { memory, saving } = await account();
    const ask = prompt(true);
    expect(await offerSave(saving, login("alice", "pw-alice"), { hostname, tab: TAB, prompt: ask })).toEqual({
      status: "saved",
      username: "alice",
      confirmed: true,
    });
    expect(ask).not.toHaveBeenCalled();
    expect(memory.saved).toHaveLength(0);
  });

  it("asks before a new login, and saves only on yes", async () => {
    const { memory, saving } = await account();
    const no = prompt(false);
    expect(await offerSave(saving, login("bob", "pw"), { hostname, tab: TAB, prompt: no })).toEqual({
      status: "not-saved",
    });
    expect(no.asked[0]).toMatchObject({ plan: { step: "new" }, subject: { kind: "login", username: "bob" } });
    expect(memory.saved).toHaveLength(0);

    const yes = prompt(true);
    expect(await offerSave(saving, login("bob", "pw"), { hostname, tab: TAB, prompt: yes })).toMatchObject({
      status: "saved",
    });
    expect(memory.saved).toHaveLength(1);
  });

  it("asks before changing a saved login's password, named as saved", async () => {
    const { memory, saving } = await account();
    const yes = prompt(true);
    await offerSave(saving, login("alice", "pw-new"), { hostname, tab: TAB, prompt: yes });
    expect(yes.asked[0]).toMatchObject({ plan: { step: "update" }, subject: { username: "alice" } });
    expect(memory.vault[0]?.password).toBe("pw-new");
  });

  it("saves without asking when the user chose to already (the popup's Save)", async () => {
    const { memory, saving } = await account();
    expect(await offerSave(saving, login("bob", "pw"), { hostname, tab: TAB })).toMatchObject({ status: "saved" });
    expect(memory.saved).toHaveLength(1);
  });

  it("says to unlock, from the popup, rather than saving anywhere else", async () => {
    const { saving } = await account(false, false);
    await expect(offerSave(saving, login("bob", "pw"), { hostname, tab: TAB })).rejects.toThrow(
      "Unlock Memory to save.",
    );
  });

  it("leaves the asking to an unlocked provider that asks itself", async () => {
    const { memory, saving } = await account(true);
    const ask = prompt(true);
    await offerSave(saving, login("bob", "pw"), { hostname, tab: TAB, prompt: ask });
    expect(ask).not.toHaveBeenCalled();
    expect(memory.saved).toHaveLength(1);
  });

  it("asks on the page for a locked provider that asks itself: it can't ask until unlocked", async () => {
    const { saving } = await account(true, false);
    const ask = prompt(false);
    await offerSave(saving, login("bob", "pw"), { hostname, tab: TAB, prompt: ask });
    expect(ask.asked[0]).toMatchObject({ plan: { to: { state: "locked", asksFirst: true } } });
  });

  it("offers nothing with no account that saves", async () => {
    const saving = new Saving({ all: [], ready: Promise.resolve() }, async () => undefined);
    const ask = prompt(true);
    expect(await offerSave(saving, login("bob", "pw"), { hostname, tab: TAB, prompt: ask })).toEqual({
      status: "not-saved",
    });
    expect(ask).not.toHaveBeenCalled();
  });

  it("names a new card by its network, and a saved one by its name", async () => {
    const memory = new MemoryAccount("memory", "Memory", [], "secret", [
      { id: "c1", name: "Travel", holder: "Ada", number: "4111111111111111", code: "123" },
    ]);
    await memory.unlock.unlock("secret");
    const saving = new Saving({ all: [memory], ready: Promise.resolve() }, async () => undefined);
    const ask = prompt(false);
    const card = (number: string, code: string): SaveItem => ({ kind: "card", card: { holder: "Ada", number, code } });
    await offerSave(saving, card("5555555555554444", "321"), { hostname, tab: TAB, prompt: ask });
    await offerSave(saving, card("4111111111111111", "999"), { hostname, tab: TAB, prompt: ask });
    expect(ask.asked.map((a) => a.subject)).toEqual([
      { kind: "card", title: "Mastercard", last4: "4444" },
      { kind: "card", title: "Travel", last4: "1111" },
    ]);
  });

  it("waits for a provider's own answer once asked to settle", async () => {
    const settle = async () => ({ status: "saved", username: "bob", confirmed: true }) as const;
    expect(await settled({ status: "asking", settle })).toEqual(await settle());
    expect(await settled({ status: "not-saved" })).toEqual({ status: "not-saved" });
  });
});
