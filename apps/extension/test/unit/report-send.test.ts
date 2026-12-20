import { describe, expect, it } from "vitest";
// @ts-expect-error plain JavaScript: the site has no build step, nor types
import { checkedReport } from "../../../site/reports.js";
import { fittingFrames, REPORT_URL, type ReportDeps, sendReport } from "../../src/report/send.ts";
import type { PageReport, ReportedFrame } from "../../src/report/types.ts";

const frame = (more: Partial<ReportedFrame> = {}): ReportedFrame => ({
  url: "https://example.com/login",
  width: 800,
  height: 600,
  html: "<form></form>",
  fields: [{ n: 1, kind: "login" }],
  ...more,
});

function world(more: Partial<ReportDeps> = {}) {
  const sent: { url: string; report: PageReport }[] = [];
  const deps: ReportDeps = {
    address: async () => "https://example.com/login?next=/me",
    frames: async () => [frame({ top: true })],
    state: async () => ({ suggestions: "on", unlocked: true }),
    post: async (url, body) => {
      sent.push({ url, report: JSON.parse(body) });
      return { ok: true, status: 201 };
    },
    ...more,
  };
  return { deps, sent };
}
const ask = { tabId: 1, problem: "wrong-fill" as const, details: { version: "2.11.0" } };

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
    });
    // the Worker keeps all of it: nothing is added on one side only
    expect(checkedReport(JSON.stringify(report))).toEqual(report);
  });

  it("sends only the address and versions of a page it can't read", async () => {
    const { deps, sent } = world({ frames: () => Promise.reject(new Error("Cannot access contents of the page")) });
    await sendReport(deps, ask);
    expect(sent[0]?.report).toMatchObject({ url: "https://example.com/login", version: "2.11.0", frames: [] });
  });

  it("never says where a private page is", async () => {
    const { deps, sent } = world({ address: async () => "https://nas.local/login", frames: async () => [] });
    await sendReport(deps, ask);
    expect(JSON.stringify(sent)).not.toContain("nas");
  });

  it("fails when it isn't taken, or doesn't get there", async () => {
    const refused = world({ post: async () => ({ ok: false, status: 429 }) });
    await expect(sendReport(refused.deps, ask)).rejects.toThrow("429");
    const offline = world({ post: () => Promise.reject(new TypeError("Failed to fetch")) });
    await expect(sendReport(offline.deps, ask)).rejects.toThrow("Failed to fetch");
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
