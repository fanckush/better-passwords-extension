import { FakeHelper, MemoryTransport } from "@app/fake-helper";
import { describe, expect, it } from "vitest";
import { AppleAccount } from "../../src/accounts/apple/account.ts";
import { QuietConnect, type QuietState } from "../../src/accounts/apple/quiet.ts";

const PAGE = new URL("https://example.com/login");

function memory(state?: QuietState) {
  const store = {
    state,
    load: async () => store.state,
    save: async (next: QuietState) => {
      store.state = next;
    },
  };
  return store;
}

describe("QuietConnect", () => {
  const can = async () => true;

  it("asks until macOS is known to ask at every fill", async () => {
    const rules = new QuietConnect(memory(), can);
    expect(await rules.allowed()).toBe(false);
    await rules.asksAtFill(true);
    expect(await rules.allowed()).toBe(true);
    await rules.asksAtFill(false);
    expect(await rules.allowed()).toBe(false);
  });

  it("asks after the user locked, in a later worker too", async () => {
    const store = memory({ asksAtFill: true });
    await new QuietConnect(store, can).locked(true);
    const later = new QuietConnect(store, can);
    expect(await later.allowed()).toBe(false);
    await later.locked(false);
    expect(await later.allowed()).toBe(true);
  });

  it("asks with an app that can't do it", async () => {
    expect(await new QuietConnect(memory({ asksAtFill: true }), async () => false).allowed()).toBe(false);
  });
});

describe("AppleAccount, connecting quietly", () => {
  function setUp(state: QuietState | undefined, { asks = true, code }: { asks?: boolean; code?: string } = {}) {
    const helper = new FakeHelper({ vault: [{ hostname: "example.com", username: "alice", password: "pw" }] });
    helper.asksBeforeFilling = asks;
    const did: string[] = [];
    const store = memory(state);
    const make = () =>
      new AppleAccount("apple", {
        openTransport: () => new MemoryTransport(helper),
        readCode: async () => {
          did.push("ask");
          return helper.currentCode ?? "";
        },
        touchIdReady: async () => true,
        quiet: {
          rules: new QuietConnect(store, async () => true),
          watch: async () => {
            did.push(helper.currentCode ? "watch, late" : "watch");
          },
          readCode: async () => {
            did.push("read");
            return code ?? helper.currentCode ?? "";
          },
        },
      });
    return { helper, did, store, make };
  }
  const unlock = (account: AppleAccount) => account.unlock.unlockWithTouchId?.();

  it("asks the first time, then connects by itself once macOS said it asks at every fill", async () => {
    const { did, store, make } = setUp(undefined);
    const first = make();
    await unlock(first);
    await first.logins.forPage(PAGE);
    expect(did).toEqual(["ask"]);
    expect(store.state?.asksAtFill).toBe(true);
    // the window closed, say: the session is gone, nobody locked it
    first.lock();
    const next = make();
    expect(await next.unlock.quietly?.()).toBe(true);
    await unlock(next);
    expect(next.isUnlocked).toBe(true);
    // the app watches before the code is on screen
    expect(did).toEqual(["ask", "watch", "read"]);
  });

  it("goes on asking where macOS doesn't", async () => {
    const { did, make } = setUp(undefined, { asks: false });
    const account = make();
    await unlock(account);
    await account.logins.forPage(PAGE);
    account.lock();
    await unlock(account);
    expect(did).toEqual(["ask", "ask"]);
  });

  it("asks again after the user locked, once", async () => {
    const { did, make } = setUp({ asksAtFill: true });
    const account = make();
    await unlock(account);
    account.stayLocked();
    account.lock();
    expect(await account.unlock.quietly?.()).toBe(false);
    await unlock(account);
    account.lock();
    await unlock(account);
    expect(did).toEqual(["watch", "read", "ask", "watch", "read"]);
  });

  it("locks when macOS turns out not to ask any more, before anything can be filled", async () => {
    const { did, make } = setUp({ asksAtFill: true }, { asks: false });
    const account = make();
    await unlock(account);
    await expect(account.logins.forPage(PAGE)).rejects.toThrow();
    expect(account.isUnlocked).toBe(false);
    await unlock(account);
    expect(await account.logins.forPage(PAGE)).toHaveLength(1);
    expect(did).toEqual(["watch", "read", "ask"]);
  });

  it("shows a code to type when it fails, and doesn't try again by itself", async () => {
    const { helper, did, make } = setUp({ asksAtFill: true }, { code: "000000" });
    const account = make();
    await expect(unlock(account)).rejects.toThrow();
    expect(account.isUnlocked).toBe(false);
    expect(helper.currentCode).toBeDefined();
    expect(did).toEqual(["watch", "read"]);
  });

  it("pairs once for a popup and a menu asking together", async () => {
    const { did, make } = setUp({ asksAtFill: true });
    const account = make();
    await Promise.all([unlock(account), unlock(account)]);
    expect(did).toEqual(["watch", "read"]);
  });
});
