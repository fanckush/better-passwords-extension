import { describe, expect, it } from "vitest";
import { type StoredEvents, TabEvents } from "../../src/report/events.ts";
import { MAX_EVENTS } from "../../src/report/types.ts";

const SITE = "https://example.com";
const PAGE = `${SITE}/login?next=/me`;

/** Events kept in a plain object, with a clock the test moves. */
function events() {
  let stored: StoredEvents | undefined;
  const clock = { now: 1_000_000 };
  const store = {
    load: async () => structuredClone(stored),
    save: async (next: StoredEvents) => {
      stored = structuredClone(next);
    },
  };
  return { log: new TabEvents(store, () => clock.now), clock, stored: () => stored };
}
const menu = (nonce = "n") => ({ nonce, kind: "login", offered: "logins" }) as const;
const results = async (log: TabEvents) => (await log.forReport(1, PAGE)).map(({ result }) => result);

describe("a field's menu, in a report", () => {
  it("never drew until it's heard of, then opened or stayed empty", async () => {
    const { log, clock } = events();
    await log.menuAsked(1, SITE, menu());
    clock.now += 2_000;
    expect(await log.forReport(1, PAGE)).toEqual([
      { what: "menu", kind: "login", result: "never-drew", offered: "logins", ago: 2 },
    ]);
    await log.menuDrew(1, "n", 0);
    expect(await results(log)).toEqual(["empty"]);
    await log.menuDrew(1, "n", 180);
    expect(await results(log)).toEqual(["opened"]);
    // closing it doesn't undo that
    await log.menuDrew(1, "n", 0);
    expect(await results(log)).toEqual(["opened"]);
  });

  it("had nothing saved to show, however high it is, until it has", async () => {
    const { log } = events();
    await log.menuAsked(1, SITE, menu());
    await log.menuListed(1, "n", false);
    await log.menuDrew(1, "n", 60);
    expect(await results(log)).toEqual(["nothing-saved"]);
    await log.menuListed(1, "n", true);
    expect(await results(log)).toEqual(["opened"]);
  });

  it("wasn't opened after all, for the reason the page's script gives", async () => {
    const { log } = events();
    await log.menuAsked(1, SITE, menu());
    await log.menuNotOpened(1, "n", "moved-on");
    expect(await results(log)).toEqual(["moved-on"]);
  });

  it("had a click that did nothing, as another event", async () => {
    const { log } = events();
    await log.clickIgnored(1, SITE, "unknown");
    expect(await results(log)).toEqual([]);
    await log.menuAsked(1, SITE, menu());
    await log.menuDrew(1, "n", 100);
    await log.clickIgnored(1, SITE, "n");
    expect(await results(log)).toEqual(["opened", "click-ignored"]);
  });
});

describe("what happened in a tab", () => {
  it("is told of that site and tab only, and not for long", async () => {
    const { log, clock } = events();
    await log.note(1, SITE, { what: "passkey", result: "none" });
    expect(await log.forReport(1, "https://other.example/")).toEqual([]);
    expect(await log.forReport(2, PAGE)).toEqual([]);
    expect(await log.forReport(1, undefined)).toEqual([]);
    clock.now += 31 * 60_000;
    expect(await log.forReport(1, PAGE)).toEqual([]);
  });

  it("counts the same again once, and keeps the latest", async () => {
    const { log, clock } = events();
    for (let i = 0; i < 3; i++) {
      await log.note(1, SITE, { what: "menu", kind: "login", result: "has-text" });
      clock.now += 1_000;
    }
    expect(await log.forReport(1, PAGE)).toEqual([{ what: "menu", kind: "login", result: "has-text", ago: 1 }]);
    for (let i = 0; i < 20; i++) await log.menuAsked(1, SITE, menu(`n${i}`));
    expect(await log.forReport(1, PAGE)).toHaveLength(MAX_EVENTS);
  });

  it("goes with the tab, and none is lost when several come at once", async () => {
    const { log, stored } = events();
    await Promise.all([1, 2, 3].map((tab) => log.note(tab, SITE, { what: "passkey", result: "asked" })));
    await log.tabClosed(2);
    expect(Object.keys(stored() ?? {})).toEqual(["1", "3"]);
  });
});
