import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkedReport, codeBlock, issueBody, receiveReport } from "../../../../apps/site/reports.js";

const report = (more: object = {}) => ({
  format: 1,
  problem: "wrong-suggestions",
  url: "https://example.com/login",
  version: "2.11.0",
  browser: "Google Chrome 158.0.8127.36",
  os: "macOS 27.2.1",
  suggestions: "on",
  unlocked: true,
  frames: [
    {
      url: "https://example.com/login",
      top: true,
      width: 800,
      height: 600,
      html: `<form><input data-field="1"></form>`,
      fields: [{ n: 1, kind: "new-password", focused: true }],
    },
  ],
  ...more,
});

interface FakeIssue {
  number: number;
  label: string;
  state?: "open" | "closed";
  /** How it ended. */
  ended?: string;
  body?: string;
}

/** A GitHub with the issues the test gives it, the newest first, and what it's asked. */
function fakeGitHub(issues: FakeIssue[] = [], status = 200) {
  const asked: { method: string; path: string; body?: Record<string, unknown>; token: string | null }[] = [];
  vi.stubGlobal("fetch", async (address: string, init: RequestInit) => {
    const url = new URL(address);
    expect(url.origin).toBe("https://api.github.com");
    const method = init.method ?? "GET";
    asked.push({
      method,
      path: url.pathname,
      ...(init.body ? { body: JSON.parse(String(init.body)) } : {}),
      token: new Headers(init.headers).get("Authorization"),
    });
    if (method === "GET") {
      const state = url.searchParams.get("state");
      const found = issues
        .map(({ number, label, state = "open", ended, body = "" }) => ({
          number,
          state,
          body,
          labels: [label, ...(ended ? [ended] : [])].map((name) => ({ name })),
        }))
        .filter((issue) => state === "all" || issue.state === state)
        .filter((issue) => issue.labels.some(({ name }) => name === url.searchParams.get("labels")));
      return Response.json(found);
    }
    if (url.pathname.endsWith("/labels")) return Response.json({}, { status: 422 });
    return Response.json({}, { status });
  });
  return asked;
}

const allow = { limit: async () => ({ success: true }) };
const env = (more: object = {}) => ({
  REPORTS_TOKEN: "t0ken",
  REPORTS_REPO: "someone/reports",
  REPORTS_PER_SENDER: allow,
  REPORTS_IN_ALL: allow,
  ...more,
});

function post(body: string, { origin = "chrome-extension://abc", length = body.length } = {}) {
  return new Request("https://betterpasswords.app/report", {
    method: "POST",
    body,
    headers: { Origin: origin, "Content-Length": String(length), "CF-Connecting-IP": "203.0.113.9" },
  });
}

beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a report sent to the site", () => {
  it("becomes an issue named for its site", async () => {
    const asked = fakeGitHub();
    const response = await receiveReport(post(JSON.stringify(report())), env());
    expect(response.status).toBe(201);
    const issue = asked.at(-1);
    expect(issue).toMatchObject({
      method: "POST",
      path: "/repos/someone/reports/issues",
      body: { title: "example.com", labels: ["site:example.com"] },
      token: "Bearer t0ken",
    });
    // the reporter's browser gets the issue's random id, to look for among the fixed ones later
    const { id } = (await response.json()) as { id: string };
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    expect(String(issue?.body?.body)).toContain(`"id":"${id}"`);
    // nobody's address goes along
    expect(JSON.stringify(asked)).not.toContain("203.0.113.9");
  });

  it("joins its site's open issue", async () => {
    const asked = fakeGitHub([{ number: 7, label: "site:example.com" }]);
    expect((await receiveReport(post(JSON.stringify(report())), env())).status).toBe(201);
    expect(asked.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /repos/someone/reports/issues",
      "POST /repos/someone/reports/issues/7/comments",
    ]);
  });

  describe("after its site's issue was closed", () => {
    const label = "site:example.com";
    const sent = async (issues: FakeIssue[]) => {
      const asked = fakeGitHub(issues);
      expect((await receiveReport(post(JSON.stringify(report())), env())).status).toBe(201);
      return asked.slice(1).map(({ method, path }) => `${method} ${path.replace("/repos/someone/reports", "")}`);
    };
    const NEW = ["POST /labels", "POST /issues"];

    it("opens it again if we couldn't reproduce it, or asked about it", async () => {
      for (const ended of ["asked", "can't reproduce"]) {
        const issue: FakeIssue = { number: 7, label, state: "closed", ended };
        expect(await sent([issue])).toEqual(["PATCH /issues/7", "POST /issues/7/comments"]);
      }
      const asked = fakeGitHub([{ number: 7, label, state: "closed", ended: "asked" }]);
      await receiveReport(post(JSON.stringify(report())), env());
      expect(asked[1]?.body).toEqual({ state: "open", labels: [label] });
    });

    it("is noted there if only someone else can fix that problem; another one is new", async () => {
      const issue: FakeIssue = { number: 7, label, state: "closed", ended: "not ours" };
      expect(await sent([{ ...issue, body: "**wrong-suggestions** · x" }])).toEqual(["POST /issues/7/comments"]);
      expect(await sent([{ ...issue, body: "**covered** · x" }])).toEqual(NEW);
    });

    it("starts anew if it was fixed, or joins a newer one that's open", async () => {
      const fixed: FakeIssue = { number: 7, label, state: "closed" };
      expect(await sent([fixed])).toEqual(NEW);
      expect(await sent([fixed, { number: 3, label, state: "closed", ended: "asked" }])).toEqual(NEW);
      const old: FakeIssue = { number: 7, label, state: "closed", ended: "asked" };
      expect(await sent([{ number: 9, label }, old])).toEqual(["POST /issues/9/comments"]);
    });
  });

  it("about unlocking joins the others about that, without a site", async () => {
    const asked = fakeGitHub();
    const unlock = report({
      problem: "unlock",
      sessions: [{ provider: "apple", why: "helper-quit", lasted: "hours" }],
    });
    await receiveReport(post(JSON.stringify(unlock)), env());
    expect(asked.at(-1)?.body).toMatchObject({ title: "Unlocking too often", labels: ["app:unlock"] });
    expect(JSON.stringify(asked)).not.toContain("example.com");
    const later = fakeGitHub([{ number: 5, label: "app:unlock" }]);
    await receiveReport(post(JSON.stringify(unlock)), env());
    expect(later.at(-1)?.path).toBe("/repos/someone/reports/issues/5/comments");
  });

  it("from a private address gets an issue of its own, every time", async () => {
    const asked = fakeGitHub([{ number: 7, label: "site:" }]);
    await receiveReport(post(JSON.stringify(report({ url: "" }))), env());
    expect(asked.map(({ method, path }) => `${method} ${path}`)).toEqual(["POST /repos/someone/reports/issues"]);
  });

  it("isn't said to have arrived when GitHub didn't take it", async () => {
    fakeGitHub([], 500);
    expect((await receiveReport(post(JSON.stringify(report())), env())).status).toBe(502);
  });
});

describe("what isn't taken", () => {
  const taken = async (request: Request, more: object = {}) => {
    const asked = fakeGitHub();
    const { status } = await receiveReport(request, env(more));
    expect(asked).toEqual([]);
    return status;
  };
  const good = () => JSON.stringify(report());

  it.each([
    ["a web page's", () => post(good(), { origin: "https://evil.example" }), 403],
    ["one from nowhere", () => new Request("https://betterpasswords.app/report", { method: "POST", body: "{}" }), 403],
    ["one that isn't JSON", () => post("hello"), 400],
    ["one that isn't a report", () => post(`{"format":2}`), 400],
    ["one with a problem we don't have", () => post(JSON.stringify(report({ problem: "@everyone" }))), 400],
    ["one that says it's too long", () => post(good(), { length: 10_000_000 }), 413],
    ["one longer than it says", () => post(JSON.stringify(report({ pad: "x".repeat(70_000) })), { length: 10 }), 413],
  ])("%s", async (_, request, status) => {
    expect(await taken(request())).toBe(status);
  });

  it("too many, from one sender or in all", async () => {
    const no = { limit: async () => ({ success: false }) };
    expect(await taken(post(good()), { REPORTS_PER_SENDER: no })).toBe(429);
    expect(await taken(post(good()), { REPORTS_IN_ALL: no })).toBe(429);
  });

  it("any, before the token is there", async () => {
    expect(await taken(post(good()), { REPORTS_TOKEN: undefined })).toBe(503);
  });
});

describe("what a stranger can put in an issue", () => {
  it("is only what a report has", () => {
    const checked = checkedReport(
      JSON.stringify(
        report({
          extra: "x",
          url: "https://user:pw@example.com/login?email=jane#x",
          browser: "Chrome](https://evil.example) @fanckush",
          frames: [{ url: "javascript:alert(1)", html: 5, fields: [{ n: 1, kind: "evil", note: "x" }, "x"], more: 1 }],
        }),
      ),
    );
    expect(checked).toEqual({
      ...report(),
      browser: undefined,
      frames: [{ url: "", html: "", fields: [{ n: 1 }] }],
    });
  });

  it("is a note of words and lines only, not too long", () => {
    const sent = (note: unknown) => checkedReport(JSON.stringify(report({ note })))?.note;
    // control characters, a right-to-left override and Windows line ends
    expect(sent("  one\u0007 two\u202e\r\nthree\t4  ")).toBe("one two\nthree\t4");
    expect(sent("x".repeat(2_000))).toHaveLength(1_000);
    expect(sent("  \n ")).toBeUndefined();
    expect(sent(42)).toBeUndefined();
  });

  it("is a last fill the extension could have sent, or none", () => {
    const fill = { what: "login", from: "menu", result: "menu-hidden", ago: 12 };
    const sent = (lastFill: unknown) => checkedReport(JSON.stringify(report({ lastFill })))?.lastFill;
    expect(sent(fill)).toEqual(fill);
    expect(sent({ ...fill, result: "pwned" })).toBeUndefined();
    expect(sent({ ...fill, ago: -1 })).toBeUndefined();
    expect(sent({ ...fill, extra: "x" })).toEqual(fill);
    expect(sent("login")).toBeUndefined();
  });

  it("is only things the extension does, in its words", () => {
    const menu = { ago: 9, what: "menu", kind: "login", result: "never-drew", offered: "logins" };
    const passkey = { ago: 2, what: "passkey", result: "none" };
    const end = { provider: "apple", why: "helper-quit", lasted: "hours", ago: 5 };
    const sent = (more: object) => checkedReport(JSON.stringify(report(more)));
    expect(sent({ events: [menu, passkey], sessions: [end], again: true, askable: true })).toEqual(
      report({ events: [menu, passkey], sessions: [end], again: true, askable: true }),
    );
    // a word of a later version costs that event, not the report
    const odd = [{ ...menu, result: "@everyone" }, { ...passkey, ago: -1 }, { what: "x" }, "x", { ...menu, note: "x" }];
    expect(sent({ events: odd, sessions: [{ ...end, provider: "evil" }], again: "yes", askable: 1 })).toEqual(
      report({ events: [menu] }),
    );
    expect(sent({ events: Array(90).fill(passkey) })?.events).toHaveLength(12);
    const body = issueBody(sent({ events: [menu, passkey], sessions: [end], again: true }));
    expect(body).toContain("Before: login menu never-drew (logins), 9 s; passkey none, 2 s");
    expect(body).toContain("Sessions: apple helper-quit after hours, 5 h ago");
    expect(body).toContain("Reported again.");
  });

  it("is a reason only for the fill it's about", () => {
    const fill = { what: "login", from: "menu", ago: 3 };
    const sent = (lastFill: object) => checkedReport(JSON.stringify(report({ lastFill })));
    const hidden = { ...fill, result: "menu-hidden", why: "covered" };
    const filled = { ...fill, result: "filled", after: "cleared" };
    expect(sent({ ...hidden, after: "kept" })?.lastFill).toEqual(hidden);
    expect(sent({ ...filled, why: "covered" })?.lastFill).toEqual(filled);
    expect(sent({ ...hidden, why: "pwned" })?.lastFill).toEqual({ ...fill, result: "menu-hidden" });
    expect(issueBody(sent(hidden))).toContain("menu-hidden covered, 3 s before");
  });

  it("can't take its note out of a code block, so nobody is mentioned or linked", () => {
    const note = "````\n@fanckush see https://evil.example\n```\nclick **here**";
    const body = issueBody(checkedReport(JSON.stringify(report({ note }))));
    const block = codeBlock(note, "text");
    expect(block.startsWith("`````text\n")).toBe(true);
    expect(body).toContain(`Their note:\n\n${block}`);
    // outside the blocks, nothing of the note
    const outside = body.replace(block, "").replace(/```json\n.*\n```/s, "");
    expect(outside).not.toContain("@fanckush");
    expect(outside).not.toContain("evil.example");
  });

  it("says how the last fill ended, in words of ours", () => {
    const lastFill = { what: "login", from: "menu", result: "menu-hidden", ago: 3 };
    const body = issueBody(checkedReport(JSON.stringify(report({ lastFill }))));
    expect(body).toContain("Last fill: login from the menu, menu-hidden, 3 s before");
  });

  it("can't leave its code block", () => {
    const html = "```\n@fanckush see https://evil.example\n```";
    const body = issueBody(checkedReport(JSON.stringify(report({ frames: [{ html, fields: [] }] }))));
    expect(body.match(/```/g)).toHaveLength(2);
    const json = /```json\n(.*)\n```/.exec(body)?.[1] ?? "";
    expect(JSON.parse(json).frames[0].html).toBe(html);
  });
});

describe("a report without the page", () => {
  it("keeps the page out, whatever came with it, and says so", () => {
    const { suggestions: _, unlocked: __, ...bare } = report({ withoutPage: true, note: "It never opens." });
    const checked = checkedReport(JSON.stringify(bare));
    expect(checked).toMatchObject({ withoutPage: true, frames: [], note: "It never opens." });
    // what it didn't say isn't made up
    expect(checked).not.toHaveProperty("suggestions");
    expect(checked).not.toHaveProperty("unlocked");
    expect(issueBody(checked)).toContain("Sent without the page.");
  });

  it("can't choose its own id", async () => {
    const asked = fakeGitHub();
    const response = await receiveReport(post(JSON.stringify(report({ id: "0123456789abcdef" }))), env());
    expect(await response.text()).not.toContain("0123456789abcdef");
    expect(JSON.stringify(asked)).not.toContain("0123456789abcdef");
  });
});
