// "Report this page" in the popup, against a fake background (see support/page.ts).

import { afterEach, describe, expect, it } from "vitest";
import type { SiteAnswer } from "../../src/report/sent.ts";
import type { ReportedFrame } from "../../src/report/types.ts";
import { words } from "../support/messages.ts";
import { type Answer, appleBackground, button, closePage, field, openPage, settle, text } from "../support/page.ts";

afterEach(closePage);

const COPY: ReportedFrame[] = [
  {
    url: "https://shop.example.com/login",
    top: true,
    width: 800,
    height: 600,
    html:
      '<form><label for="a">Your email</label><input id="a" data-field="1"><input data-field="2" placeholder="Secret word">' +
      '<input data-field="3" type="password"><button>Let me in</button></form>',
    fields: [{ n: 1, kind: "email" }, { n: 2 }, { n: 3, kind: "login" }],
  },
];

async function open(more?: Answer, tabUrl = "https://shop.example.com/login") {
  const { answer } = appleBackground({
    state: "unlocked",
    more: (request) => {
      const own = more?.(request);
      if (own !== undefined) return own;
      if (request.type === "report-preview") return COPY;
      if (request.type === "report-page") return { followed: true };
      return undefined;
    },
  });
  return openPage("popup", answer, { tabUrl });
}

async function press(name: string) {
  button(name).click();
  await settle();
}

async function pick(choice: string) {
  field(choice).click();
  await settle();
}

const card = (value: "page" | "note") => document.querySelector<HTMLInputElement>(`input[name=send][value=${value}]`);
const sentBy = (page: Awaited<ReturnType<typeof open>>) => page.requests.filter((r) => r.type === "report-page");

function type(into: HTMLInputElement, value: string) {
  into.value = value;
  into.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("reporting a page", () => {
  it("asks what's wrong, shows what would go, sends that, and says what happens next", async () => {
    const page = await open();
    await press(words("report_page"));
    expect(text()).toContain(words("report_page_title", { site: "shop.example.com" }));
    await pick(words("report_wrong_suggestions"));
    await press(words("continue"));
    // the fields we recognize, by plain names, and that no value goes
    const drawing = document.querySelector(".sent-form")?.textContent;
    for (const part of [words("bw_email"), words("save_password"), words("report_value_left_out")]) {
      expect(drawing).toContain(part);
    }
    // nothing for a field we don't know, nor the page's own words
    expect(document.querySelectorAll(".sent-field")).toHaveLength(2);
    expect(drawing).not.toContain("Secret word");
    expect(text()).toContain(words("report_never_sent"));
    // nothing leaves before Send
    expect(sentBy(page)).toEqual([]);
    await press(words("send"));
    expect(sentBy(page)).toEqual([
      { type: "report-page", tabId: 1, problem: "wrong-suggestions", details: { version: "1.0.0" }, frames: COPY },
    ]);
    expect(text()).toContain(words("report_thanks", { site: "shop.example.com" }));
    expect(text()).toContain(words("report_will_tell"));
    button(words("done")).click();
    expect(page.closed()).toBe(true);
  });

  it("leaves the page out if the user wants, and sends their note", async () => {
    const page = await open();
    await press(words("report_page"));
    await pick(words("report_no_fill"));
    type(field(words("report_note_optional")), "Clicking my login does nothing.");
    await press(words("continue"));
    expect(document.querySelector(".sent-note")?.textContent).toBe("Clicking my login does nothing.");
    expect(card("page")?.checked).toBe(true);
    card("note")?.click();
    await press(words("send"));
    expect(sentBy(page)).toEqual([
      {
        type: "report-page",
        tabId: 1,
        problem: "no-fill",
        note: "Clicking my login does nothing.",
        details: { version: "1.0.0" },
      },
    ]);
  });

  it("promises no news of a report that can't be followed", async () => {
    await open((request) => (request.type === "report-page" ? { followed: false } : undefined));
    await press(words("report_page"));
    await pick(words("report_wrong_fill"));
    await press(words("continue"));
    await press(words("send"));
    expect(text()).toContain(words("report_thanks_title"));
    expect(text()).not.toContain(words("report_will_tell"));
  });

  it("sends how sessions ended instead of the page when it's about unlocking", async () => {
    const page = await open();
    await press(words("report_page"));
    await pick(words("report_unlock"));
    type(field(words("report_note_optional")), "Every hour.");
    await press(words("continue"));
    expect(text()).toContain(words("report_unlock_sends"));
    expect(card("page")).toBeNull();
    await press(words("back"));
    expect(field(words("report_unlock"))).toHaveProperty("checked", true);
    await press(words("continue"));
    await press(words("send"));
    expect(sentBy(page)).toEqual([
      { type: "report-page", tabId: 1, problem: "unlock", note: "Every hour.", details: { version: "1.0.0" } },
    ]);
    // it isn't the site that gets fixed
    expect(text()).toContain(words("report_thanks_title"));
    expect(text()).not.toContain(words("report_thanks", { site: "shop.example.com" }));
  });

  it.each([
    [words("report_wrong_fill"), words("report_may_ask")],
    [words("report_unlock"), words("report_may_ask_unlock")],
  ])("says before sending that we may ask about it in public: %s", async (choice, says) => {
    await open();
    await press(words("report_page"));
    await pick(choice);
    await press(words("continue"));
    expect(text()).toContain(says);
  });

  it("needs to know what's wrong, and a note for something else", async () => {
    await open();
    await press(words("report_page"));
    const next = button(words("continue"));
    expect(next).toHaveProperty("disabled", true);
    await pick(words("report_another_problem"));
    const note = field(words("report_note_required"));
    expect(next).toHaveProperty("disabled", true);
    type(note, "   ");
    expect(next).toHaveProperty("disabled", true);
    type(note, "The save card shows twice.");
    expect(next).toHaveProperty("disabled", false);
    // another choice doesn't need it
    type(note, "");
    await pick(words("report_wrong_fill"));
    expect(next).toHaveProperty("disabled", false);
    expect(field(words("report_note_optional"))).toBe(note);
  });

  it("keeps the choice and the note when going back a step", async () => {
    await open();
    await press(words("report_page"));
    await pick(words("report_covered"));
    type(field(words("report_note_optional")), "On the second step.");
    await press(words("continue"));
    await press(words("back"));
    expect(field(words("report_covered"))).toHaveProperty("checked", true);
    expect(field(words("report_note_optional"))).toHaveProperty("value", "On the second step.");
  });

  it("can be sent from a page with no form, or that can't be read", async () => {
    const page = await open((request) => {
      if (request.type === "report-preview") throw new Error("Cannot access contents of the page");
      return undefined;
    });
    await press(words("report_page"));
    await pick(words("report_no_suggestions"));
    await press(words("continue"));
    expect(text()).toContain(words("report_no_form"));
    await press(words("send"));
    expect(sentBy(page)).toMatchObject([{ problem: "no-suggestions", frames: [] }]);
  });

  it("says when it couldn't be sent, and tries again with the same choices", async () => {
    let offline = true;
    const page = await open((request) => {
      if (request.type === "report-page" && offline) throw new Error("Failed to fetch");
      return undefined;
    });
    await press(words("report_page"));
    await pick(words("report_wrong_fill"));
    await press(words("continue"));
    await press(words("send"));
    expect(document.querySelector<HTMLElement>("[role=alert]")?.hidden).toBe(false);
    offline = false;
    await press(words("try_again"));
    const [first, second] = sentBy(page);
    expect(second).toEqual(first);
    expect(text()).toContain(words("report_thanks_title"));
  });

  it("goes back to the logins without sending anything", async () => {
    const page = await open();
    await press(words("report_page"));
    await press(words("back"));
    expect(button(words("report_page"))).toBeDefined();
    expect(sentBy(page)).toEqual([]);
  });

  it("is offered only on websites; elsewhere problems go to GitHub or by email", async () => {
    await open(undefined, "chrome://extensions");
    expect(() => button(words("report_page"))).toThrow();
    document.querySelector<HTMLElement>('[data-opens="settings"]')?.click();
    await settle();
    expect(button(words("report_github")).getAttribute("href")).toMatch(/^https:\/\/github\.com\//);
  });
});

describe("where the popup speaks of reports by itself", () => {
  const news = (more: object) => (request: { type: string }) =>
    request.type === "report-news" ? { fixed: [], failedFill: false, ...more } : undefined;

  it("offers it first right after a fill that did nothing, with that chosen", async () => {
    await open(news({ failedFill: true }));
    expect(text()).toContain(words("report_fill_failed"));
    expect(document.querySelectorAll(".report-offer")).toHaveLength(1);
    await press(words("report_page"));
    expect(field(words("report_no_fill"))).toHaveProperty("checked", true);
    expect(button(words("continue"))).toHaveProperty("disabled", false);
  });

  it("opens to the report when the menu or a field's context menu asked for it", async () => {
    await open((request) =>
      request.type === "popup-intent"
        ? { hideMyEmailConsent: false, report: { tabId: 1, problem: "no-fill" } }
        : undefined,
    );
    expect(text()).toContain(words("report_page_title", { site: "shop.example.com" }));
    expect(field(words("report_no_fill"))).toHaveProperty("checked", true);
  });

  it("says how a report ended when the browser's prompt closed the popup under it", async () => {
    const ended = (report: object) => (request: { type: string }) =>
      request.type === "popup-intent" ? { hideMyEmailConsent: false, report: { tabId: 1, ...report } } : undefined;
    await open(ended({ outcome: "sent", followed: true }));
    expect(text()).toContain(words("report_thanks_title"));
    await closePage();
    await open(ended({ outcome: "failed" }));
    expect(text()).toContain(words("report_failed"));
    expect(button(words("continue"))).toBeDefined();
  });

  it("says when the page was reported already", async () => {
    await open(news({ waiting: new Date(2026, 11, 21, 12).getTime() }));
    expect(text()).toContain(words("report_waiting", { date: "December 21" }));
    expect(button(words("report_page"))).toBeDefined();
  });

  const SHOP = "shop.example.com";
  const answers = (...list: SiteAnswer[]) => news({ answers: list });
  const link = () => document.querySelector<HTMLAnchorElement>(".report-outcome a");

  it("says we couldn't reproduce it, and takes another report", async () => {
    await open(answers({ site: SHOP, answer: { end: "unclear" } }));
    expect(text()).toContain(words("report_answer_unclear"));
    expect(link()).toBeNull();
    await press(words("report_again"));
    expect(text()).toContain(words("report_page_title", { site: SHOP }));
  });

  it("links to the public issue about it, for what we need to know", async () => {
    const texts = {
      unclear: words("report_answer_asked"),
      question: words("report_answer_question"),
      help: words("report_answer_help"),
    };
    for (const why of ["unclear", "question", "help"] as const) {
      await open(answers({ site: SHOP, answer: { end: "asked", issue: 120, why } }));
      expect(text()).toContain(texts[why]);
      expect(link()?.href).toMatch(/^https:\/\/github\.com\/.+\/issues\/120$/);
      await closePage();
    }
  });

  it("says why it can't be changed, until that's put away", async () => {
    const page = await open(answers({ site: SHOP, answer: { end: "not-ours", cause: "apple" } }));
    expect(text()).toContain(words("report_answer_apple"));
    document.querySelector<HTMLElement>(".report-dismiss")?.click();
    await settle();
    expect(text()).not.toContain(words("report_answer_apple"));
    expect(page.requests).toContainEqual({ type: "dismiss-report-answer", site: SHOP });
  });

  it("answers a report about unlocking on any site, and takes another about that", async () => {
    await open(answers({ site: "", answer: { end: "unclear" } }));
    expect(text()).toContain(words("report_about_unlocking"));
    await press(words("report_again"));
    expect(field(words("report_unlock"))).toHaveProperty("checked", true);
  });

  it("says a reported page is fixed, until that's put away", async () => {
    const page = await open(news({ fixed: [{ site: "bank.example.com", at: 1 }] }));
    expect(text()).toContain(words("report_fixed_title", { site: "bank.example.com" }));
    document.querySelector<HTMLElement>(".report-dismiss")?.click();
    await settle();
    expect(text()).not.toContain(words("report_fixed"));
    expect(page.requests).toContainEqual({ type: "dismiss-fixed-report", site: "bank.example.com" });
  });
});
