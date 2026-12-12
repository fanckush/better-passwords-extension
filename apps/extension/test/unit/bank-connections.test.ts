import { describe, expect, it, vi } from "vitest";
import type { FoundLogin } from "../../src/accounts/registry.ts";
import { BankConnections, type BankConnectionsDeps, bankReport } from "../../src/background/bank-connections.ts";

const PLAID = "https://cdn.plaid.com";
const PAGE = "https://app.useorigin.com";
const TAB = 7;

const login = (ref: string, username: string, site: string): FoundLogin => ({
  ref,
  account: "apple",
  username,
  site,
  thisSite: false,
});
const PAYPAL = login("apple:1", "me@example.com", "paypal.com");

/** A tab on app.useorigin.com with Plaid's frame as frame 3, showing PayPal's sign-in. */
function setup(overrides: Partial<BankConnectionsDeps> = {}) {
  const filled: { frameId: number; origin: string; username: string; password: string | null }[] = [];
  const deps: BankConnectionsDeps = {
    frames: async () => [
      { frameId: 0, origin: PAGE },
      { frameId: 3, origin: PLAID },
    ],
    ask: async (_tab, frameId) => (frameId === 3 ? { name: "PayPal", website: "www.paypal.com" } : undefined),
    pageHostname: async () => "app.useorigin.com",
    logins: async (site) => (site === "paypal.com" ? [PAYPAL] : []),
    credential: vi.fn(async () => ({ username: "me@example.com", password: "hunter2" })),
    fill: async (_tab, { frameId, origin }, _service, username, password) => {
      filled.push({ frameId, origin, username, password });
      return password === null ? "needs-password" : "filled";
    },
    ...overrides,
  };
  return { banks: new BankConnections(deps), deps, filled };
}

describe("BankConnections.views", () => {
  it("offers the logins of the bank a service's frame shows", async () => {
    const { banks } = setup();
    expect(await banks.views(TAB)).toEqual([
      { service: "Plaid", bank: "PayPal", website: "www.paypal.com", frameId: 3, logins: [PAYPAL] },
    ]);
  });

  it("asks only frames on a service's exact origin", async () => {
    const ask = vi.fn(async () => ({ name: "PayPal" }));
    const { banks } = setup({
      frames: async () => [
        { frameId: 0, origin: PAGE },
        // lookalikes, and the page drawing its own
        { frameId: 1, origin: "https://cdn-plaid.com" },
        { frameId: 2, origin: "https://cdn.plaid.com.evil.io" },
        { frameId: 4, origin: "http://cdn.plaid.com" },
      ],
      ask,
    });
    expect(await banks.views(TAB)).toEqual([]);
    expect(ask).not.toHaveBeenCalled();
  });

  it("offers nothing while the frame shows no sign-in", async () => {
    const { banks } = setup({ ask: async () => null });
    expect(await banks.views(TAB)).toEqual([]);
  });

  it("says the bank even with no login saved for it", async () => {
    const { banks } = setup({ logins: async () => [] });
    expect(await banks.views(TAB)).toEqual([
      { service: "Plaid", bank: "PayPal", website: "www.paypal.com", frameId: 3, logins: [] },
    ]);
  });

  it("lists a login saved for several of the bank's sites once", async () => {
    const { banks } = setup({ logins: async () => [PAYPAL] });
    expect((await banks.views(TAB))[0]?.logins).toEqual([PAYPAL]);
  });

  it("offers nothing when the tab's frames can't be read (a browser page)", async () => {
    const { banks } = setup({ frames: () => Promise.reject(new Error("Cannot access a chrome:// URL")) });
    expect(await banks.views(TAB)).toEqual([]);
  });
});

describe("BankConnections.fill", () => {
  it("fills the username, then the password, into the service's frame only", async () => {
    const { banks, filled, deps } = setup();
    expect(await banks.fill(TAB, 3, PAYPAL.ref)).toBe("filled");
    expect(filled).toEqual([
      { frameId: 3, origin: PLAID, username: "me@example.com", password: null },
      { frameId: 3, origin: PLAID, username: "me@example.com", password: "hunter2" },
    ]);
    expect(deps.credential).toHaveBeenCalledWith(PAYPAL.ref, TAB);
  });

  it("reads no password for a step that asks only for the username", async () => {
    const { banks, deps } = setup({ fill: async () => "filled" });
    expect(await banks.fill(TAB, 3, PAYPAL.ref)).toBe("filled");
    expect(deps.credential).not.toHaveBeenCalled();
  });

  it("refuses a frame that isn't a service's", async () => {
    const { banks, filled } = setup();
    expect(await banks.fill(TAB, 0, PAYPAL.ref)).toBe("origin-mismatch");
    expect(filled).toEqual([]);
  });

  it("refuses once the frame shows no sign-in any more", async () => {
    let shows = true;
    const { banks, filled } = setup({
      ask: async () => (shows ? { name: "PayPal", website: "www.paypal.com" } : null),
    });
    await banks.views(TAB);
    shows = false;
    expect(await banks.fill(TAB, 3, PAYPAL.ref)).toBe("origin-mismatch");
    expect(filled).toEqual([]);
  });

  it("refuses a login that isn't the bank's", async () => {
    const { banks, filled, deps } = setup();
    expect(await banks.fill(TAB, 3, "apple:other")).toBe("origin-mismatch");
    expect(filled).toEqual([]);
    expect(deps.credential).not.toHaveBeenCalled();
  });

  it("refuses when the frame now shows another bank", async () => {
    let bank = "PayPal";
    const { banks, filled } = setup({
      ask: async () => ({ name: bank, ...(bank === "PayPal" ? { website: "www.paypal.com" } : {}) }),
    });
    await banks.views(TAB);
    bank = "Chase";
    expect(await banks.fill(TAB, 3, PAYPAL.ref)).toBe("origin-mismatch");
    expect(filled).toEqual([]);
  });

  it("passes on what the frame says when it has no fields", async () => {
    const { banks, deps } = setup({ fill: async () => "no-fields" });
    expect(await banks.fill(TAB, 3, PAYPAL.ref)).toBe("no-fields");
    expect(deps.credential).not.toHaveBeenCalled();
  });
});

describe("bankReport", () => {
  it.each([
    [
      { name: "PayPal", website: "www.paypal.com" },
      { name: "PayPal", website: "www.paypal.com" },
    ],
    [{ name: " Chase " }, { name: "Chase" }],
    [
      { name: "ING (DE)", website: "WWW.ING.COM" },
      { name: "ING (DE)", website: "www.ing.com" },
    ],
  ])("takes %o", (answer, report) => {
    expect(bankReport(answer)).toEqual(report);
  });

  it.each([
    null,
    undefined,
    "PayPal",
    {},
    { name: "" },
    { name: "  " },
    { name: 3 },
    { name: "x".repeat(201) },
    { name: "PayPal", website: "https://www.paypal.com/" },
    { name: "PayPal", website: "paypal" },
    { name: "PayPal", website: 1 },
  ])("refuses %o", (answer) => {
    expect(bankReport(answer)).toBeUndefined();
  });
});
