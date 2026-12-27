import { describe, expect, it } from "vitest";
import { SessionEnds, type SessionLog, type Start } from "../../src/report/session-ends.ts";
import { MAX_SESSIONS } from "../../src/report/types.ts";

const HOUR = 60 * 60_000;

/** The device's log, which outlives the background; `start` starts one. */
function device() {
  let stored: SessionLog | undefined;
  const clock = { now: 1_000 * HOUR };
  const store = {
    load: async () => structuredClone(stored),
    save: async (next: SessionLog) => {
      stored = structuredClone(next);
    },
  };
  const start = (how: Partial<Start> = {}) =>
    new SessionEnds(store, Promise.resolve({ version: "2.16.0", sameBrowserSession: true, ...how }), () => clock.now);
  return { clock, start };
}
const ends = async (log: SessionEnds) => (await log.forReport({ times: false })).map(({ why }) => why);

describe("how sessions ended, in a report", () => {
  it("is why, how long they lasted, and when, if that's asked for", async () => {
    const { clock, start } = device();
    const log = start({ sameBrowserSession: false });
    await log.unlocked("a", "apple");
    clock.now += 3 * HOUR;
    await log.locked("a", "helper-quit");
    clock.now += 2.5 * HOUR;
    const end = { provider: "apple", why: "helper-quit", lasted: "hours" };
    expect(await log.forReport({ times: true })).toEqual([{ ...end, ago: 2 }]);
    expect(await log.forReport({ times: false })).toEqual([end]);
  });

  it("is our own reason where we locked it", async () => {
    const { start } = device();
    const log = start();
    for (const why of ["user", "screen-lock", "update"] as const) {
      await log.unlocked("b", "bitwarden");
      log.locking("b", why);
      await log.locked("b", "itself");
    }
    // a reason is for the next lock only
    await log.unlocked("b", "bitwarden");
    await log.locked("b", "itself");
    expect(await ends(log)).toEqual(["user", "screen-lock", "update", "itself"]);
  });

  it("isn't noted for one that wasn't unlocked", async () => {
    const { start } = device();
    const log = start();
    await log.locked("a", "helper-locked");
    expect(await ends(log)).toEqual([]);
  });

  it("is only found at the next start when nobody was there to see it", async () => {
    const { start } = device();
    const unlock = async (log: SessionEnds) => {
      await log.unlocked("a", "apple");
      await log.unlocked("b", "bitwarden");
      return log;
    };
    await unlock(start());
    // only Apple's session goes with our background: Bitwarden's is found again
    const second = start();
    expect(await second.forReport({ times: false })).toMatchObject([{ provider: "apple", why: "worker-stopped" }]);
    await unlock(second);
    const third = start({ sameBrowserSession: false });
    expect((await ends(third)).slice(1)).toEqual(["browser-restart", "browser-restart"]);
    await unlock(third);
    expect((await ends(start({ sameBrowserSession: false, version: "2.17.0" }))).slice(3)).toEqual([
      "update",
      "update",
    ]);
  });

  it("is kept for a week, and only the latest", async () => {
    const { clock, start } = device();
    const log = start();
    for (let i = 0; i < 25; i++) {
      await log.unlocked("a", "apple");
      await log.locked("a", "user");
    }
    expect(await ends(log)).toHaveLength(MAX_SESSIONS);
    clock.now += 8 * 24 * HOUR;
    expect(await ends(log)).toEqual([]);
  });
});
