import { describe, expect, it } from "vitest";
import { brief, refusal, siteToName, withFooter, wrongWith } from "../../../reports/public.ts";
import type { PageReport } from "../../../reports/report.ts";

const NOTE = "I can't get into my account since my wife changed the password";
const report = (more: Partial<PageReport> = {}): PageReport => ({
  format: 1,
  problem: "no-fill",
  url: "https://shop.example.com/account/jane-doe",
  version: "2.16.0",
  browser: "Google Chrome 158.0.8127.36",
  os: "macOS 27.2.1",
  note: NOTE,
  lastFill: { what: "login", from: "menu", result: "filled", after: "cleared", ago: 4 },
  frames: [
    {
      url: "https://shop.example.com/account/jane-doe",
      width: 8,
      height: 6,
      html: "<form>Welcome Jane</form>",
      fields: [{ n: 1, kind: "login" }],
    },
  ],
  askable: true,
  ...more,
});

describe("what the writer of a public issue is told", () => {
  it("is the site, and words of ours for what went wrong", () => {
    const told = brief([report()], "unclear", "");
    expect(told).toContain("Site: shop.example.com");
    expect(told).toContain("choosing a suggestion fills nothing");
    expect(told).toContain("the page emptied the fields after we filled them");
    expect(told).toContain("Browsers: Google Chrome\nSystems: macOS\n");
  });

  it("is nothing of the note, the page, its path or exact versions", () => {
    const told = brief([report()], "help", "Does it happen with other accounts?");
    for (const part of ["wife", "Jane", "jane", "<form>", "/account", "158", "27.2"]) expect(told).not.toContain(part);
    expect(told).toContain("Does it happen with other accounts?");
  });

  it("is only of reports whose senders were told", () => {
    const { askable: _, ...untold } = report({ problem: "covered" });
    expect(brief([untold, report()], "unclear", "")).not.toContain("in the way");
  });

  it("has no site when it's about unlocking", () => {
    const unlock = report({
      problem: "unlock",
      url: "",
      frames: [],
      sessions: [{ provider: "apple", why: "helper-quit", lasted: "hours", ago: 3 }],
    });
    expect(siteToName([unlock])).toBe("");
    const told = brief([unlock], "help", "Which macOS?");
    expect(told).not.toContain("Site:");
    expect(told).toContain("the connection to Apple's password helper closed");
  });
});

describe("what can't be asked in public", () => {
  it.each([
    ["a report sent before its sender was told", { askable: undefined }, "unclear", "", /weren't told/],
    ["one from a private address", { url: "" }, "unclear", "", /private address/],
    ["a question without the question", {}, "question", "", /own words/],
    ["something only the note says", { problem: "other" }, "unclear", "", /own words/],
  ] as const)("%s", (_, more, why, words, says) => {
    expect(refusal([report(more as Partial<PageReport>)], why, words)).toMatch(says);
  });

  it("leaves the rest", () => {
    expect(refusal([report()], "unclear", "")).toBeUndefined();
    expect(refusal([report({ problem: "other" })], "help", "The menu flickers.")).toBeUndefined();
  });
});

describe("a draft", () => {
  const SITE = "shop.example.com";
  const good = {
    title: `${SITE}: choosing a login fills nothing`,
    body: `On ${SITE} nothing is filled.\n\n- Which browser?`,
  };

  it("is fit to publish when it names only the site", () => {
    expect(wrongWith(good, SITE, [NOTE])).toBeUndefined();
    expect(wrongWith(withFooter(good), SITE, [NOTE])).toBeUndefined();
  });

  it.each([
    ["a link", { body: "See https://evil.example" }],
    ["a link in Markdown", { body: "[here](x)" }],
    ["HTML", { body: "<img src=x>" }],
    ["a mention", { body: "@fanckush knows" }],
    ["another site", { body: "Also on bank.example.org" }],
    ["the reporter's words", { body: "Someone can't log in since my wife changed the password." }],
    ["text that hides", { body: "one\u202etwo" }],
    ["no title", { title: " " }],
    ["a title of two lines", { title: "a\nb" }],
    ["too much", { body: "x".repeat(3_000) }],
  ])("isn't with %s", (_, more) => {
    expect(wrongWith({ ...good, ...more }, SITE, [NOTE])).toBeDefined();
  });
});
