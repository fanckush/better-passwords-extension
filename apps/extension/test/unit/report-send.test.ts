import { describe, expect, it } from "vitest";
// @ts-expect-error plain JavaScript: the site has no build step, nor types
import { checkedReport } from "../../../site/reports.js";
import {
  cleanNote,
  fittingFrames,
  previewFrames,
  REPORT_URL,
  type ReportDeps,
  sendReport,
} from "../../src/report/send.ts";
import type { PageReport, ReportedFrame, SessionEnd, TabEvent } from "../../src/report/types.ts";

const frame = (more: Partial<ReportedFrame> = {}): ReportedFrame => ({
  url: "https://example.com/login",
  width: 800,
  height: 600,
  html: "<form></form>",
  fields: [{ n: 1, kind: "login" }],
  ...more,
});

const ID = "0123456789abcdef";

function world(more: Partial<ReportDeps> = {}) {
  const sent: { url: string; report: PageReport }[] = [];
  const deps: ReportDeps = {
    address: async () => "https://example.com/login?next=/me",
    frames: async () => [frame({ top: true })],
    state: async () => ({ suggestions: "on", unlocked: true }),
    lastFill: async () => undefined,
    events: async () => [],
    sessions: async () => [],
    post: async (url, body) => {
      sent.push({ url, report: JSON.parse(body) });
      return { ok: true, status: 201, answer: `{"id":"${ID}"}` };
    },
    ...more,
  };
  return { deps, sent };
}
const ask = {
  tabId: 1,
  problem: "wrong-fill" as const,
  details: { version: "2.11.0" },
  frames: [frame({ top: true })],
};

describe("sending a report", () => {
  it("sends the page's frames, where they are and what's wrong, as the site takes it", async () => {
    const { deps, sent } = world();
    await sendReport(deps, ask);
    const [{ url, report } = { url: "", report: undefined }] = sent;
    expect(url).toBe(REPORT_URL);
    expect(report).toEqual({
      format: 1,
      problem: "wrong-fill",
      url: "https://example.com/login",
      version: "2.11.0",
      suggestions: "on",
      unlocked: true,
      frames: [frame({ top: true })],
      askable: true,
    });
    // the Worker keeps all of it: nothing is added on one side only
    expect(checkedReport(JSON.stringify(report))).toEqual(report);
  });

  it("sends only the address and versions of a page it can't read", async () => {
    const { deps, sent } = world({ frames: () => Promise.reject(new Error("Cannot access contents of the page")) });
    await sendReport(deps, { ...ask, frames: await previewFrames(deps, 1) });
    expect(sent[0]?.report).toMatchObject({ url: "https://example.com/login", version: "2.11.0", frames: [] });
    expect(sent[0]?.report).not.toHaveProperty("withoutPage");
  });

  it("sends the copy the user was shown, not the page as it is by then", async () => {
    const { deps, sent } = world({ frames: () => Promise.reject(new Error("read again")) });
    await sendReport(deps, ask);
    expect(sent[0]?.report.frames).toEqual(ask.frames);
  });

  it("gives the id it was filed under, if there is one", async () => {
    expect(await sendReport(world().deps, ask)).toBe(ID);
    for (const answer of ["Thank you.", "{}", '{"id":"<b>"}', "null"]) {
      const { deps } = world({ post: async () => ({ ok: true, status: 201, answer }) });
      expect(await sendReport(deps, ask)).toBeUndefined();
    }
  });

  it("never says where a private page is", async () => {
    const { deps, sent } = world({ address: async () => "https://nas.local/login", frames: async () => [] });
    await sendReport(deps, ask);
    expect(JSON.stringify(sent)).not.toContain("nas");
  });

  it("fails when it isn't taken, or doesn't get there", async () => {
    const refused = world({ post: async () => ({ ok: false, status: 429, answer: "" }) });
    await expect(sendReport(refused.deps, ask)).rejects.toThrow("429");
    const offline = world({ post: () => Promise.reject(new TypeError("Failed to fetch")) });
    await expect(sendReport(offline.deps, ask)).rejects.toThrow("Failed to fetch");
  });
});

describe("a report without the page", () => {
  const { frames: _, ...withoutPage } = ask;

  it("says the user kept the page out", async () => {
    const { deps, sent } = world({ frames: () => Promise.reject(new Error("read all the same")) });
    await sendReport(deps, { ...withoutPage, note: "It never opens." });
    const report = sent[0]?.report;
    expect(report).toMatchObject({ withoutPage: true, frames: [], note: "It never opens.", version: "2.11.0" });
    expect(checkedReport(JSON.stringify(report))).toEqual(report);
  });

  it("where the browser would ask for more, holds only what the user chose and wrote, and where", async () => {
    const lastFill = { what: "login" as const, from: "menu" as const, result: "no-fields" as const, ago: 9 };
    const { deps, sent } = world({ lastFill: async () => lastFill });
    await sendReport(deps, { ...withoutPage, note: "It never opens.", bare: true });
    expect(sent[0]?.report).toEqual({
      format: 1,
      problem: "wrong-fill",
      url: "https://example.com/login",
      frames: [],
      withoutPage: true,
      note: "It never opens.",
      askable: true,
    });
  });
});

describe("what the user adds", () => {
  it("sends their note and how the last fill ended, as the site takes them", async () => {
    const lastFill = { what: "login" as const, from: "menu" as const, result: "menu-hidden" as const, ago: 9 };
    const { deps, sent } = world({ lastFill: async () => lastFill });
    await sendReport(deps, { ...ask, problem: "no-fill", note: "  Clicking my login does nothing.  " });
    const report = sent[0]?.report;
    expect(report).toMatchObject({ problem: "no-fill", note: "Clicking my login does nothing.", lastFill });
    expect(checkedReport(JSON.stringify(report))).toEqual(report);
  });

  it("asks for the last fill on the page the tab is on", async () => {
    const asked: [number, string | undefined][] = [];
    const { deps } = world({
      lastFill: async (tabId, address) => {
        asked.push([tabId, address]);
        return undefined;
      },
    });
    await sendReport(deps, ask);
    expect(asked).toEqual([[1, "https://example.com/login?next=/me"]]);
  });

  it("sends no note or last fill where there's none", async () => {
    const { deps, sent } = world({ lastFill: () => Promise.reject(new Error("storage")) });
    await sendReport(deps, { ...ask, note: " \n " });
    expect(sent[0]?.report).not.toHaveProperty("note");
    expect(sent[0]?.report).not.toHaveProperty("lastFill");
  });

  it("keeps email addresses, ids and numbers out of the note, and cuts it short", () => {
    const note = cleanNote("I'm jane.doe@gmail.com, card 4242 4242 4242 4242, code 123456, since 2024") ?? "";
    for (const personal of ["jane", "4242", "123456"]) expect(note).not.toContain(personal);
    expect(note).toContain("name@example.com");
    expect(note).toContain("since 2024");
    expect(cleanNote("x".repeat(1_500))).toHaveLength(1_000);
    expect(cleanNote(undefined)).toBeUndefined();
  });
});

describe("what we did before", () => {
  const events: TabEvent[] = [
    { ago: 30, what: "menu", kind: "login", result: "never-drew", offered: "logins" },
    { ago: 4, what: "passkey", result: "none" },
  ];
  const session: SessionEnd = { provider: "apple", why: "helper-quit", lasted: "hours" };
  const history = (asked: { times: boolean }[] = []): Partial<ReportDeps> => ({
    events: async () => events,
    sessions: async (of) => {
      asked.push(of);
      return [{ ...session, ...(of.times ? { ago: 5 } : {}) }];
    },
  });

  it("goes with a report of the page, as the site takes it", async () => {
    const { deps, sent } = world(history());
    await sendReport(deps, { ...ask, again: true });
    const report = sent[0]?.report;
    expect(report).toMatchObject({ events, again: true });
    expect(report).not.toHaveProperty("sessions");
    expect(checkedReport(JSON.stringify(report))).toEqual(report);
  });

  it("is how the last sessions ended, and nothing of the page, when it's about unlocking", async () => {
    const { deps, sent } = world(history());
    await sendReport(deps, { ...ask, problem: "unlock" });
    const report = sent[0]?.report;
    expect(report).toEqual({
      format: 1,
      problem: "unlock",
      url: "",
      version: "2.11.0",
      suggestions: "on",
      unlocked: true,
      frames: [],
      withoutPage: true,
      sessions: [{ ...session, ago: 5 }],
      askable: true,
    });
    expect(checkedReport(JSON.stringify(report))).toEqual(report);
  });

  it("says when sessions ended only where that's the point", async () => {
    const asked: { times: boolean }[] = [];
    const { deps, sent } = world(history(asked));
    await sendReport(deps, { ...ask, problem: "other", note: "Odd." });
    expect(asked).toEqual([{ times: false }]);
    expect(sent[0]?.report.sessions).toEqual([session]);
  });

  it("stays here where the browser would ask for it", async () => {
    for (const problem of ["unlock", "other"] as const) {
      const { deps, sent } = world(history());
      await sendReport(deps, { ...ask, problem, frames: undefined, bare: true, again: true });
      expect(sent[0]?.report).not.toHaveProperty("again");
      expect(sent[0]?.report).not.toHaveProperty("events");
      expect(sent[0]?.report).not.toHaveProperty("sessions");
    }
  });
});

describe("the frames that are sent", () => {
  it("are the page and those with fields, the page first", () => {
    const ad = frame({ url: "https://ads.example/", fields: [] });
    const login = frame({ url: "https://login.example.com/" });
    const page = frame({ top: true, fields: [] });
    expect(fittingFrames([ad, login, page], 10_000)).toEqual([page, login]);
  });

  it("fit in the room there is, the one the user was in first", () => {
    const big = (more: Partial<ReportedFrame>) => frame({ html: "x".repeat(5_000), ...more });
    const page = big({ top: true });
    const mine = big({ url: "https://login.example.com/", fields: [{ n: 1, focused: true }] });
    const sent = fittingFrames([page, big({ url: "https://other.example/" }), mine], 6_000);
    expect(JSON.stringify(sent).length).toBeLessThan(6_500);
    const html = Object.fromEntries(sent.map((f) => [f.url, f.html.length]));
    expect(html).toEqual({ [page.url]: 0, [mine.url]: 5_000, "https://other.example/": 0 });
    expect(sent.filter((f) => f.cut).map((f) => f.url)).not.toContain(mine.url);
    // what we took their fields for still says something
    expect(sent.every((f) => f.fields.length > 0)).toBe(true);
  });
});
