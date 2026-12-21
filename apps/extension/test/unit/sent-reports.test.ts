import { describe, expect, it } from "vitest";
import fixedIds from "../../src/report/fixed.json";
import { type SentReport, SentReports } from "../../src/report/sent.ts";

const [A, B, C] = ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb", "cccccccccccccccc"] as const;
const DAY = 24 * 60 * 60_000;

/** This browser's list, which outlives the version of the extension; `version` opens it in one that fixes `ids`. */
function browserList() {
  let stored: SentReport[] | undefined;
  const clock = { now: 1_000 * DAY };
  const store = {
    load: async () => structuredClone(stored),
    save: async (next: SentReport[]) => {
      stored = structuredClone(next);
    },
  };
  return {
    clock,
    stored: () => stored ?? [],
    version: (ids: string[] = []) => new SentReports(store, ids, () => clock.now),
  };
}

describe("the reports sent from this browser", () => {
  it("wait until a version fixes them, and are news until the popup shows them", async () => {
    const { version, clock } = browserList();
    const before = version();
    await before.add(A, "shop.example.com");
    expect(await before.waiting("shop.example.com")).toBe(clock.now);
    expect(await before.waiting("other.example.com")).toBeUndefined();
    expect([await before.fixed(), await before.news()]).toEqual([[], false]);

    const after = version([A]);
    expect(await after.news()).toBe(true);
    expect(await after.fixed()).toEqual([{ site: "shop.example.com", at: clock.now }]);
    expect(await after.waiting("shop.example.com")).toBeUndefined();
    // shown: no longer pointed at, but there until it's put away
    await after.seen();
    expect(await after.news()).toBe(false);
    expect(await after.fixed()).toHaveLength(1);
    await after.dismiss("shop.example.com");
    expect(await after.fixed()).toEqual([]);
  });

  it("are told once a site, and one that isn't fixed goes on waiting", async () => {
    const { version, clock } = browserList();
    await version().add(A, "shop.example.com");
    await version().add(B, "shop.example.com");
    clock.now += DAY;
    await version().add(C, "shop.example.com");
    const after = version([A, B]);
    expect(await after.fixed()).toEqual([{ site: "shop.example.com", at: clock.now - DAY }]);
    await after.dismiss("shop.example.com");
    expect(await after.waiting("shop.example.com")).toBe(clock.now);
  });

  it("aren't lost when two are sent at once, nor kept forever", async () => {
    const { version, clock, stored } = browserList();
    const list = version();
    await Promise.all([list.add(A, "a.example"), list.add(B, "b.example")]);
    expect(stored().map(({ id }) => id)).toEqual([A, B]);
    clock.now += 200 * DAY;
    expect(await list.waiting("a.example")).toBeUndefined();
    // forgotten at the next start, with no other report needed for it
    expect(await version([A]).news()).toBe(false);
    expect(stored()).toEqual([]);
    await list.add(C, "c.example");
    expect(stored().map(({ id }) => id)).toEqual([C]);
    for (let i = 0; i < 40; i++) await list.add(i.toString(16).padStart(16, "0"), "many.example");
    expect(stored()).toHaveLength(30);
  });
});

it("the ones this version fixes are ids the site's Worker gave", () => {
  for (const id of fixedIds as string[]) expect(id).toMatch(/^[0-9a-f]{16}$/);
  expect(new Set(fixedIds).size).toBe(fixedIds.length);
});
