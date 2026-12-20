// "Report this page" in the popup, against a fake background (see support/page.ts).

import { afterEach, describe, expect, it } from "vitest";
import { words } from "../support/messages.ts";
import { type Answer, appleBackground, button, closePage, field, openPage, settle, text } from "../support/page.ts";

afterEach(closePage);

async function open(more?: Answer, tabUrl = "https://shop.example.com/login") {
  const { answer } = appleBackground({ state: "unlocked", ...(more ? { more } : {}) });
  return openPage("popup", answer, { tabUrl });
}

async function pick(choice: string) {
  field(choice).click();
  await settle();
}

describe("reporting a page", () => {
  it("sends what's wrong with the page the popup is on, then says thanks", async () => {
    const page = await open((request) => (request.type === "report-page" ? null : undefined));
    button(words("report_page")).click();
    await settle();
    expect(text()).toContain(words("report_page_title", { site: "shop.example.com" }));
    expect(text()).toContain(words("report_page_note"));
    await pick(words("report_wrong_suggestions"));
    // nothing leaves before Send
    expect(page.requests.map((r) => r.type)).not.toContain("report-page");
    button(words("send")).click();
    await settle();
    expect(page.requests.filter((r) => r.type === "report-page")).toEqual([
      { type: "report-page", tabId: 1, problem: "wrong-suggestions", details: { version: "1.0.0" } },
    ]);
    expect(text()).toContain(words("report_sent"));
    button(words("done")).click();
    expect(page.closed()).toBe(true);
  });

  it("asks what's wrong before it can be sent", async () => {
    const page = await open();
    button(words("report_page")).click();
    await settle();
    expect(button(words("send"))).toHaveProperty("disabled", true);
    button(words("send")).click();
    await settle();
    expect(page.requests.map((r) => r.type)).not.toContain("report-page");
  });

  it("says when it couldn't be sent, and tries again with the same choice", async () => {
    let offline = true;
    const page = await open((request) => {
      if (request.type !== "report-page") return undefined;
      if (offline) throw new Error("Failed to fetch");
      return null;
    });
    button(words("report_page")).click();
    await settle();
    await pick(words("report_wrong_fill"));
    button(words("send")).click();
    await settle();
    expect(document.querySelector<HTMLElement>("[role=alert]")?.hidden).toBe(false);
    offline = false;
    button(words("try_again")).click();
    await settle();
    expect(page.requests.filter((r) => r.type === "report-page")).toHaveLength(2);
    expect(text()).toContain(words("report_sent"));
  });

  it("goes back to the logins without sending anything", async () => {
    const page = await open();
    button(words("report_page")).click();
    await settle();
    button(words("back")).click();
    await settle();
    expect(button(words("report_page"))).toBeDefined();
    expect(page.requests.map((r) => r.type)).not.toContain("report-page");
  });

  it("is offered only on websites; elsewhere problems go to GitHub or by email", async () => {
    await open(undefined, "chrome://extensions");
    expect(() => button(words("report_page"))).toThrow();
    expect(button(words("report_github")).getAttribute("href")).toMatch(/^https:\/\/github\.com\//);
  });
});
