import { describe, expect, it, vi } from "vitest";
import type { LoginToSave, SaveOutcome } from "../src/accounts/types.ts";
import { offerSave, type SaveAsk, settled } from "../src/saving/offer-save.ts";
import { MemoryAccount } from "./support/memory-account.ts";

const TAB = { tabId: 1 };

async function account(asksBeforeSaving = false) {
  const memory = new MemoryAccount("memory", "Memory", [
    { id: "a", hostname: "example.com", username: "alice", password: "pw-alice" },
  ]);
  Object.assign(memory.capabilities, { asksBeforeSaving });
  await memory.unlock.unlock("secret");
  return memory;
}

/** A prompt that answers `yes`, and records what it was asked. */
function prompt(yes: boolean) {
  const asked: Omit<SaveAsk, "account" | "save">[] = [];
  const fn = vi.fn(async ({ account: _, save, ...ask }: SaveAsk): Promise<SaveOutcome> => {
    asked.push(ask);
    return yes ? save() : { status: "not-saved" };
  });
  return Object.assign(fn, { asked });
}

const login = (username: string, password: string): LoginToSave => ({ hostname: "example.com", username, password });

describe("offerSave", () => {
  it("asks nothing about a login the account has as is", async () => {
    const memory = await account();
    const ask = prompt(true);
    expect(await offerSave(memory, login("alice", "pw-alice"), { tab: TAB, prompt: ask })).toEqual({
      status: "saved",
      username: "alice",
      confirmed: true,
    });
    expect(ask).not.toHaveBeenCalled();
    expect(memory.saved).toHaveLength(0);
  });

  it("asks before a new login, and saves only on yes", async () => {
    const memory = await account();
    const no = prompt(false);
    expect(await offerSave(memory, login("bob", "pw"), { tab: TAB, prompt: no })).toEqual({ status: "not-saved" });
    expect(no.asked).toEqual([{ hostname: "example.com", username: "bob", change: "new" }]);
    expect(memory.saved).toHaveLength(0);

    const yes = prompt(true);
    expect(await offerSave(memory, login("bob", "pw"), { tab: TAB, prompt: yes })).toMatchObject({ status: "saved" });
    expect(memory.saved).toHaveLength(1);
  });

  it("asks before changing a saved login's password", async () => {
    const memory = await account();
    const yes = prompt(true);
    await offerSave(memory, login("alice", "pw-new"), { tab: TAB, prompt: yes });
    expect(yes.asked).toEqual([{ hostname: "example.com", username: "alice", change: "update" }]);
    expect(memory.vault[0]?.password).toBe("pw-new");
  });

  it("saves without asking when the user chose to already (no prompt)", async () => {
    const memory = await account();
    expect(await offerSave(memory, login("bob", "pw"), { tab: TAB })).toMatchObject({ status: "saved" });
    expect(memory.saved).toHaveLength(1);
  });

  it("leaves the asking to a provider that asks itself", async () => {
    const memory = await account(true);
    const ask = prompt(true);
    await offerSave(memory, login("bob", "pw"), { tab: TAB, prompt: ask });
    expect(ask).not.toHaveBeenCalled();
    expect(memory.saved).toHaveLength(1);
  });

  it("waits for a provider's own answer once asked to settle", async () => {
    const settle = async () => ({ status: "saved", username: "bob", confirmed: true }) as const;
    expect(await settled({ status: "asking", settle })).toEqual(await settle());
    expect(await settled({ status: "not-saved" })).toEqual({ status: "not-saved" });
  });
});
