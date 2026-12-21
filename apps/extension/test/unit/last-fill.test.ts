import { describe, expect, it } from "vitest";
import { didNothing, fillOf, LAST_FILL_MS, LastFills, resultOf, type StoredFills } from "../../src/report/last-fill.ts";

/** Last fills kept in a plain object, with a clock the test moves. */
function fills() {
  let stored: StoredFills | undefined;
  const clock = { now: 1_000_000 };
  const last = new LastFills(
    {
      load: async () => stored,
      save: async (next) => {
        stored = structuredClone(next);
      },
    },
    () => clock.now,
  );
  return { last, clock, stored: () => stored };
}

describe("which requests fill something", () => {
  it("names what they fill, and from where", () => {
    expect(fillOf({ type: "fill-from-menu", nonce: "n" })).toEqual({ what: "login", from: "menu" });
    expect(fillOf({ type: "fill" })).toEqual({ what: "login", from: "popup" });
    expect(fillOf({ type: "fill-card-from-menu" })).toEqual({ what: "card", from: "menu" });
    // a code added from the menu has its nonce; from the popup, a tab
    expect(fillOf({ type: "fill-added-code", nonce: "n" })).toEqual({ what: "code", from: "menu" });
    expect(fillOf({ type: "fill-added-code" })).toEqual({ what: "code", from: "popup" });
    expect(fillOf({ type: "list-logins" })).toBeUndefined();
  });

  it("says how they ended in a word a report takes", () => {
    expect(resultOf({ value: { result: "menu-hidden" } })).toBe("menu-hidden");
    expect(resultOf({ value: { result: "something new" } })).toBe("other");
    expect(resultOf({ value: null })).toBe("other");
    expect(resultOf({ error: new Error("Touch ID was cancelled") })).toBe("error");
  });
});

describe("the last fill of a tab", () => {
  it("is the latest, for a report of the same site soon after", async () => {
    const { last, clock } = fills();
    await last.record(1, "https://example.com", { what: "login", from: "menu", result: "filled" });
    clock.now += 5_000;
    await last.record(1, "https://example.com", { what: "login", from: "menu", result: "menu-hidden" });
    clock.now += 12_400;
    expect(await last.forReport(1, "https://example.com/login?x=1")).toEqual({
      what: "login",
      from: "menu",
      result: "menu-hidden",
      ago: 12,
    });
  });

  it("is nothing for another site, another tab, or long after", async () => {
    const { last, clock } = fills();
    await last.record(1, "https://example.com", { what: "card", from: "menu", result: "filled" });
    expect(await last.forReport(1, "https://other.example/")).toBeUndefined();
    expect(await last.forReport(2, "https://example.com/")).toBeUndefined();
    expect(await last.forReport(1, undefined)).toBeUndefined();
    clock.now += LAST_FILL_MS + 1;
    expect(await last.forReport(1, "https://example.com/")).toBeUndefined();
  });

  it("goes with its tab", async () => {
    const { last, stored } = fills();
    await last.record(1, "https://example.com", { what: "code", from: "popup", result: "filled" });
    await last.record(2, "https://example.com", { what: "code", from: "popup", result: "filled" });
    await last.tabClosed(1);
    expect(Object.keys(stored() ?? {})).toEqual(["2"]);
  });

  it("keeps every tab's, when fills end at the same moment", async () => {
    const { last, stored } = fills();
    await Promise.all(
      [1, 2, 3].map((tabId) =>
        last.record(tabId, "https://example.com", { what: "login", from: "menu", result: "filled" }),
      ),
    );
    expect(Object.keys(stored() ?? {})).toEqual(["1", "2", "3"]);
  });
});

describe("a fill that did nothing", () => {
  const fill = (result: "filled" | "menu-hidden" | "no-fields" | "error", ago = 10) =>
    didNothing({ what: "login", from: "menu", result, ago });

  it("is one the page got nothing from, just now", () => {
    expect([fill("menu-hidden"), fill("no-fields")]).toEqual([true, true]);
    expect([fill("filled"), fill("no-fields", 6 * 60), didNothing(undefined)]).toEqual([false, false, false]);
  });

  it("isn't one that may have been cancelled", () => {
    expect(fill("error")).toBe(false);
  });
});
