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

  it("asks until the user confirmed once, then not in a later worker either", async () => {
    const store = memory();
    const rules = new QuietConnect(store, can);
    expect(await rules.allowed()).toBe(false);
    await rules.confirmed();
    expect(await rules.allowed()).toBe(true);
    expect(await new QuietConnect(store, can).allowed()).toBe(true);
  });

  it("asks after the user locked, in a later worker too", async () => {
    const store = memory({ confirmed: true });
    await new QuietConnect(store, can).locked(true);
    const later = new QuietConnect(store, can);
    expect(await later.allowed()).toBe(false);
    await later.locked(false);
    expect(await later.allowed()).toBe(true);
  });

  it("asks with an app that can't do it", async () => {
    expect(await new QuietConnect(memory({ confirmed: true }), async () => false).allowed()).toBe(false);
  });
});

describe("AppleAccount, connecting quietly", () => {
  /** What the app reads after asking, instead of the code on screen. */
  let readsAs: string | undefined;
  function setUp(state?: QuietState, { code }: { code?: string } = {}) {
    const helper = new FakeHelper({ vault: [{ hostname: "example.com", username: "alice", password: "pw" }] });
    const did: string[] = [];
    const store = memory(state);
    const make = () =>
      new AppleAccount("apple", {
        openTransport: () => new MemoryTransport(helper),
        readCode: async () => {
          did.push("ask");
          return readsAs ?? helper.currentCode ?? "";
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

  it("asks the first time, then connects by itself", async () => {
    const { did, make } = setUp();
    const first = make();
    await unlock(first);
    expect(did).toEqual(["ask"]);
    // the window closed, say: the session is gone, nobody locked it
    first.lock();
    const next = make();
    expect(await next.unlock.quietly?.()).toBe(true);
    await unlock(next);
    expect(await next.logins.forPage(PAGE)).toHaveLength(1);
    // the app watches before the code is on screen
    expect(did).toEqual(["ask", "watch", "read"]);
  });

  it("goes on asking after a code typed by hand: that isn't macOS checking it's the user", async () => {
    const { helper, did, make } = setUp();
    const account = make();
    await account.unlock.requestCode(true);
    await account.unlock.verifyCode(helper.currentCode ?? "");
    expect(account.isUnlocked).toBe(true);
    account.lock();
    await unlock(account);
    expect(did).toEqual(["ask"]);
  });

  it("goes on asking after a first try that failed", async () => {
    const { store, make } = setUp();
    const account = make();
    readsAs = "000000";
    await expect(unlock(account)).rejects.toThrow();
    readsAs = undefined;
    expect(store.state?.confirmed ?? false).toBe(false);
    expect(await account.unlock.quietly?.()).toBe(false);
  });

  it("asks again after the user locked, once", async () => {
    const { did, make } = setUp({ confirmed: true });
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

  it("shows a code to type when it fails, and doesn't try again by itself", async () => {
    const { helper, did, make } = setUp({ confirmed: true }, { code: "000000" });
    const account = make();
    await expect(unlock(account)).rejects.toThrow();
    expect(account.isUnlocked).toBe(false);
    expect(helper.currentCode).toBeDefined();
    expect(did).toEqual(["watch", "read"]);
  });

  it("comes back after an update without asking, unless the user locked", async () => {
    const { did, make } = setUp({ confirmed: true });
    const account = make();
    await account.unlock.resume?.();
    expect(account.isUnlocked).toBe(true);
    account.stayLocked();
    account.lock();
    await account.unlock.resume?.();
    expect(account.isUnlocked).toBe(false);
    expect(did).toEqual(["watch", "read"]);
  });

  it("leaves no code on screen when coming back fails", async () => {
    const { helper, make } = setUp({ confirmed: true }, { code: "000000" });
    const account = make();
    await expect(account.unlock.resume?.()).rejects.toThrow();
    expect(account.isUnlocked).toBe(false);
    expect(helper.currentCode).toBeUndefined();
  });

  it("pairs once for a popup and a menu asking together", async () => {
    const { did, make } = setUp({ confirmed: true });
    const account = make();
    await Promise.all([unlock(account), unlock(account)]);
    expect(did).toEqual(["watch", "read"]);
  });
});
