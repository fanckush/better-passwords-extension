import { describe, expect, it } from "vitest";
import type { MenuResult } from "../../../../apps/extension/src/report/types.ts";
import { issueBody } from "../../../../apps/site/reports.js";
import {
  aboutDetection,
  describe as describeReport,
  idsOf,
  type PageReport,
  parseReport,
  printable,
  quoted,
  type Read,
  sortChanges,
  triage,
} from "../../../reports/report.ts";
import { wrongReadings } from "../../../reports/workshop.ts";

const report = (more: Partial<PageReport> = {}): PageReport => ({
  format: 1,
  problem: "wrong-suggestions",
  url: "https://example.com/login",
  version: "2.10.0",
  suggestions: "on",
  unlocked: true,
  frames: [
    {
      url: "https://example.com/login",
      top: true,
      width: 8,
      height: 6,
      html: "<form>",
      fields: [{ n: 1, kind: "email" }],
    },
  ],
  ...more,
});
const reads =
  (kind?: "email" | "login"): Read =>
  () =>
    new Map([[1, kind ? { kind } : {}]]);

describe("a report read back from its issue", () => {
  it("is what was sent, whatever is in it", () => {
    const sent = report();
    if (sent.frames[0]) sent.frames[0].html = "```\n\u0060x\u0060 </form>\u202e\r\n";
    expect(parseReport(issueBody(sent))).toEqual(sent);
  });

  it("is never one the reporter's note was made to look like", () => {
    const forged = `\`\`\`json\n${JSON.stringify(report({ problem: "covered" }))}\n\`\`\``;
    const sent = report({ note: forged });
    expect(parseReport(issueBody(sent))).toEqual(sent);
  });

  it("is nothing for other text", () => {
    for (const text of ["", "hello", "```json\n{nope\n```", '```json\n{"format":2}\n```']) {
      expect(parseReport(text)).toBeUndefined();
    }
  });
});

describe("what's done about a site", () => {
  const verdict = (reports: PageReport[], read = reads("email")) =>
    triage(reports, (version) => version === "2.10.0", read);

  it("goes to Claude while detection still reads the form the same, each form once", () => {
    const other = report({ frames: [{ ...(report().frames[0] as PageReport["frames"][0]), html: "<form id=b>" }] });
    expect(verdict([report(), report({ version: "2.11.0" }), other])).toEqual({
      verdict: "try",
      reports: [other, report({ version: "2.11.0" })],
    });
  });

  it("is over once detection has changed and reads it differently", () => {
    expect(verdict([report()], reads("login")).verdict).toBe("close");
    // with detection as it was, a different reading says nothing was fixed
    expect(verdict([report({ version: "2.11.0" })], reads("login")).verdict).toBe("try");
    expect(verdict([report(), report({ version: "2.11.0" })], reads("login")).verdict).toBe("try");
  });

  it.each([
    ["nothing in it", [], "close"],
    ["suggestions turned off", [report({ problem: "no-suggestions", suggestions: "off" })], "close"],
    ["no fields", [report({ frames: [] })], "needs you"],
    ["the page kept out by its user", [report({ frames: [], withoutPage: true })], "needs you"],
    ["the browser's list in the way", [report({ problem: "covered" })], "needs you"],
    ["no offer to save", [report({ problem: "not-saved" })], "needs you"],
    ["a suggestion that fills nothing", [report({ problem: "no-fill" })], "needs you"],
    ["something else, in the user's words", [report({ problem: "other", note: "x" })], "needs you"],
    [
      "having to unlock too often",
      [report({ problem: "unlock", url: "", frames: [], withoutPage: true })],
      "needs you",
    ],
    ["suggestions off, but another problem", [report({ suggestions: "off" })], "try"],
  ])("with %s: %j", (_, reports, expected) => {
    expect(verdict(reports as PageReport[]).verdict).toBe(expected);
  });
});

describe("no suggestions in a field", () => {
  const none = (result: MenuResult, more: Partial<PageReport> = {}) =>
    report({
      problem: "no-suggestions",
      frames: [
        { ...(report().frames[0] as PageReport["frames"][0]), fields: [{ n: 1, kind: "email", focused: true }] },
      ],
      events: [{ ago: 5, what: "menu", kind: "email", result }],
      ...more,
    });
  const verdict = (...reports: PageReport[]) => triage(reports, () => false, reads("email"));

  it("we knew for what it is needs a person, who's told what became of its menu", () => {
    expect(verdict(none("never-drew"))).toEqual({
      verdict: "needs you",
      why: "the field was read as it should be; email menu: never-drew",
    });
    // it isn't what a change to detection fixes
    expect(aboutDetection([none("never-drew")])).toEqual([]);
  });

  it("whose setting is off is answered with that", () => {
    const answer = { end: "not-ours", cause: "setting" };
    expect(verdict(none("setting-off"))).toMatchObject({ verdict: "close", answer });
    expect(verdict(none("opened", { suggestions: "off" }))).toMatchObject({ verdict: "close", answer });
    // another reporter's isn't
    expect(verdict(none("setting-off"), none("empty")).verdict).toBe("needs you");
  });

  it("goes to Claude when the menu says nothing about that field", () => {
    expect(verdict(none("moved-on")).verdict).toBe("try");
    const other = none("opened", { events: [{ ago: 5, what: "menu", kind: "card", result: "opened" }] });
    expect(verdict(other).verdict).toBe("try");
    expect(verdict(report({ problem: "no-suggestions" })).verdict).toBe("try");
  });
});

describe("what a fix may change", () => {
  it("is detection, filling and their tests", () => {
    const paths = [
      "apps/extension/src/autofill/fields.ts",
      "apps/extension/src/autofill/lexicon/de.ts",
      "apps/extension/src/fill.ts",
      "apps/extension/test/unit/fields.test.ts",
    ];
    expect(sortChanges(paths)).toEqual({ source: paths.slice(0, 3), tests: paths.slice(3), refused: [] });
  });

  it.each([
    "package.json",
    "scripts/reports/workshop.ts",
    "scripts/reports/read.ts",
    "apps/extension/src/config.ts",
    "apps/extension/src/autofill/menu-host.ts",
    "apps/extension/src/report/replay.ts",
    "apps/extension/test/support/i18n.ts",
    "apps/extension/vitest.config.ts",
    "apps/extension/src/autofill/lexicon/../../config.ts",
    ".env",
    "node_modules/vitest/index.js",
    ".claude/settings.json",
  ])("is never %s", (path) => {
    expect(sortChanges([path]).refused).toEqual([path]);
  });
});

describe("a fix checked on the report's own copy", () => {
  const frame = report().frames[0] as PageReport["frames"][0];
  const two = [
    report({
      frames: [
        {
          ...frame,
          fields: [
            { n: 1, kind: "email" },
            { n: 2, kind: "login" },
          ],
        },
      ],
    }),
  ];
  const read = (first?: "email" | "login", second?: "email" | "login") => [
    new Map([
      [1, first ? { kind: first } : {}],
      [2, second ? { kind: second } : {}],
    ]),
  ];
  const expected = [{ report: 0, frame: 0, n: 1, kind: "login" as const }];

  it("passes when the corrected field is read rightly, and the others as before", () => {
    expect(wrongReadings(two, expected, read("login", "login"))).toEqual([]);
  });

  it("fails when it isn't, when another field changed too, or when nothing did", () => {
    expect(wrongReadings(two, expected, read("email", "login"))).toHaveLength(1);
    expect(wrongReadings(two, expected, read("login", "email"))).toHaveLength(1);
    const nothing = [{ report: 0, frame: 0, n: 1, kind: "email" as const }];
    expect(wrongReadings(two, nothing, read("email", "login"))).toHaveLength(1);
    expect(wrongReadings(two, [...expected, { report: 0, frame: 0, n: 9 }], read("login", "login"))).toHaveLength(1);
  });
});

describe("a fix to whether an email field may sign in", () => {
  it("counts, though the field is an email either way", () => {
    const reports = [report()];
    const expected = [{ report: 0, frame: 0, n: 1, kind: "email" as const, signIn: true as const }];
    const read = (signIn?: true) => [new Map([[1, { kind: "email" as const, ...(signIn ? { signIn } : {}) }]])];
    expect(wrongReadings(reports, expected, read(true))).toEqual([]);
    expect(wrongReadings(reports, expected, read())).toHaveLength(1);
  });
});

describe("a report for a person", () => {
  it("shows the last fill and the user's note, set apart, without what a terminal would act on", () => {
    const text = describeReport(
      report({
        lastFill: { what: "login", from: "menu", result: "menu-hidden", ago: 4 },
        note: "clicking my login\ndoes nothing \u001b[31m",
      }),
      reads("email"),
    );
    expect(text).toContain("last fill: login from the menu, menu-hidden, 4 s before");
    expect(text).toContain("their note:\n  │ clicking my login\n  │ does nothing [31m");
  });
});

describe("what the extension did, for a person", () => {
  it("is shown with when, and why", () => {
    const text = describeReport(
      report({
        lastFill: { what: "login", from: "menu", result: "menu-hidden", why: "covered", ago: 4 },
        events: [{ ago: 9, what: "menu", kind: "login", result: "opened", offered: "logins" }],
        sessions: [{ provider: "apple", why: "helper-quit", lasted: "hours", ago: 3 }],
        again: true,
      }),
      reads("email"),
    );
    expect(text).toContain("menu-hidden, covered, 4 s before");
    expect(text).toContain("login menu: opened (logins), 9 s before");
    expect(text).toContain("apple: helper-quit, unlocked for hours, 3 h before");
    expect(text).toContain("(again)");
  });
});

describe("who hears that a site is fixed", () => {
  const id = "0123456789abcdef";

  it("is whoever's report has an id the site's Worker gave", () => {
    expect(idsOf([report({ id }), report(), report({ id: "../../x" })])).toEqual([id]);
  });

  it("after a change to detection, only those whose report shows a form read wrong", () => {
    const wrong = report({ id });
    const others = [report({ problem: "not-saved" }), report({ problem: "wrong-fill", frames: [], withoutPage: true })];
    expect(aboutDetection([wrong, ...others])).toEqual([wrong]);
  });
});

describe("a report's text in the terminal", () => {
  it("can't move the cursor, change colours or turn text around", () => {
    expect(printable("a\u001b[31mb\u0007\u009b2J\u202ec\r\nd\te")).toBe("a[31mb2Jc\nd\te");
  });
});

describe("a suggested commit message", () => {
  it("is one word to the shell, whatever is in it", () => {
    expect(quoted("fix: it's $(touch x) `y`")).toBe("'fix: it'\\''s $(touch x) `y`'");
  });
});
