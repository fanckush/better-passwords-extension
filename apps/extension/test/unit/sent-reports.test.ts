import { describe, expect, it } from "vitest";
import answersHere from "../../src/report/answers.json";
import fixedIds from "../../src/report/fixed.json";
import {
  type Answer,
  type Answers,
  ASKED_WHY,
  NOT_OURS_CAUSES,
  type SentReport,
  SentReports,
} from "../../src/report/sent.ts";

const [A, B, C] = ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb", "cccccccccccccccc"] as const;
const DAY = 24 * 60 * 60_000;

/** This browser's list, which outlives the extension's version; `version` opens it in one that fixes or answers some. */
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
    version: (ids: string[] = [], answers: Answers = {}) => new SentReports(store, ids, () => clock.now, answers),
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

describe("reports that ended without a fix", () => {
  const SHOP = "shop.example.com";
  const unclear: Answer = { end: "unclear" };
  const asked: Answer = { end: "asked", issue: 120, why: "help" };

  it("say so on their site until it's put away, and no longer wait", async () => {
    const { version } = browserList();
    await version().add(A, SHOP);
    const after = version([], { [A]: unclear });
    expect(await after.answered(SHOP)).toEqual({ site: SHOP, answer: unclear });
    expect(await after.answered("other.example.com")).toBeUndefined();
    expect(await after.waiting(SHOP)).toBeUndefined();
    // nothing to point the toolbar icon at
    expect([await after.news(), await after.fixed()]).toEqual([false, []]);
    await after.dismissAnswer(SHOP);
    expect(await after.answered(SHOP)).toBeUndefined();
    // another answer is news again, and so is a fix
    expect(await version([], { [A]: asked }).answered(SHOP)).toEqual({ site: SHOP, answer: asked });
    const fixed = version([A], { [A]: asked });
    expect(await fixed.answered(SHOP)).toBeUndefined();
    expect(await fixed.fixed()).toHaveLength(1);
  });

  it("give the most useful answer of a site's", async () => {
    const { version } = browserList();
    for (const id of [A, B, C]) await version().add(id, SHOP);
    const answers: Answers = { [A]: unclear, [B]: asked, [C]: { end: "not-ours", cause: "apple" } };
    expect(await version([], answers).answered(SHOP)).toEqual({ site: SHOP, answer: asked });
  });

  it("make way for a new report of the site, which knows there was one", async () => {
    const { version, clock } = browserList();
    await version().add(A, SHOP);
    expect(await version().hasEnded(SHOP)).toBe(false);
    const after = version([], { [A]: unclear });
    expect(await after.hasEnded(SHOP)).toBe(true);
    clock.now += DAY;
    await after.add(B, SHOP);
    expect(await after.answered(SHOP)).toBeUndefined();
    expect(await after.waiting(SHOP)).toBe(clock.now);
  });

  it("about unlocking belong to no site", async () => {
    const { version } = browserList();
    await version().add(A, "");
    const after = version([], { [A]: asked });
    expect(await after.answered("")).toEqual({ site: "", answer: asked });
    expect(await after.answered(SHOP)).toBeUndefined();
  });
});

it("the answers this version has are for ids the site's Worker gave, and ones the popup can say", () => {
  for (const [id, answer] of Object.entries(answersHere as Answers)) {
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    if (answer.end === "asked") {
      expect(answer.issue).toBeGreaterThan(0);
      expect(ASKED_WHY).toContain(answer.why);
    } else if (answer.end === "not-ours") expect(NOT_OURS_CAUSES).toContain(answer.cause);
    else expect(answer).toEqual({ end: "unclear" });
  }
});

it("the ones this version fixes are ids the site's Worker gave", () => {
  for (const id of fixedIds as string[]) expect(id).toMatch(/^[0-9a-f]{16}$/);
  expect(new Set(fixedIds).size).toBe(fixedIds.length);
});
