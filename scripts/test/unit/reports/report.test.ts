import { describe, expect, it } from "vitest";
import { issueBody } from "../../../../apps/site/reports.js";
import {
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
    ["the browser's list in the way", [report({ problem: "covered" })], "needs you"],
    ["no offer to save", [report({ problem: "not-saved" })], "needs you"],
    ["suggestions off, but another problem", [report({ suggestions: "off" })], "try"],
  ])("with %s: %j", (_, reports, expected) => {
    expect(verdict(reports as PageReport[]).verdict).toBe(expected);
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
