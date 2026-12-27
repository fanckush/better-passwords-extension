// "Report this page", from a real page to what leaves the browser: every frame's fields, read in the
// page as it is and shown to the user, and nothing typed into them. Only the site's Worker is fake (docs/reports.md).
import type { BrowserContext, Page } from "@playwright/test";
import { words } from "../support/messages.ts";
import { choose, expect, menuFrame, PAIRING_CODE, test } from "./fixtures.ts";

const PAGE = "https://shop.example.com/login?session=s3cr3t";
const FRAME = "https://widget.example.net/card";

const page = `<!doctype html><title>Sign in</title>
  <p>Signed in before as Jane Doe</p>
  <form action="/session"><label>Email <input id="user" type="email" name="email" autocomplete="username webauthn"></label>
  <x-password></x-password><button>Sign in</button></form>
  <iframe title="Card" src="${FRAME}"></iframe>
  <script>
    customElements.define("x-password", class extends HTMLElement {
      constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = '<input id="pass" type="password">'; }
    });
  </script>`;
const frame = `<!doctype html><title>Card</title><form><input id="card" name="cardnumber"><input name="cvc"></form>`;

type Report = {
  url: string;
  problem: string;
  note?: string;
  lastFill?: object;
  events?: object[];
  sessions?: object[];
  withoutPage?: true;
  frames: { url: string; inactive?: true; html: string; fields: { kind?: string; focused?: true; copy?: object }[] }[];
};
type Chrome = {
  tabs: { query(q: unknown): Promise<{ id: number; url?: string }[]> };
  action: { openPopup(): Promise<void>; getBadgeText(of: object): Promise<string> };
  contextMenus: {
    onClicked: { dispatch(info: object, tab: object): void };
    update(id: string, to: object): Promise<void>;
  };
  runtime: { sendMessage(message: object): Promise<unknown> };
  storage: Record<"local" | "session", { get(key: string): Promise<Record<string, unknown>> }>;
};

const ID = "0123456789abcdef";

/** The site's Worker, taking reports: what it was sent. */
async function worker(context: BrowserContext) {
  const sent: string[] = [];
  await context.route("https://betterpasswords.app/report", (route) => {
    sent.push(route.request().postData() ?? "");
    return route.fulfill({ status: 201, contentType: "text/plain", body: JSON.stringify({ id: ID }) });
  });
  return sent;
}

/** The popup, over the tab at `url`: in a tab of its own here, so it's told which one is in front. */
async function popupOver(context: BrowserContext, popupUrl: string, url: string): Promise<Page> {
  const popup = await context.newPage();
  await popup.addInitScript((url) => {
    const { chrome } = globalThis as unknown as { chrome?: Chrome };
    if (!chrome?.tabs) return;
    const query = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = async () => (await query({})).filter((tab) => tab.url === url);
  }, url);
  await popup.goto(popupUrl);
  return popup;
}

async function shop(context: BrowserContext): Promise<Page> {
  await context.route("https://shop.example.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: page }),
  );
  await context.route(FRAME, (route) => route.fulfill({ contentType: "text/html", body: frame }));
  const site = await context.newPage();
  await site.goto(PAGE);
  await site.frameLocator("iframe").locator("#card").fill("4111111111111111");
  await site.locator("#pass").fill("hunter2-typed");
  await site.locator("#user").fill("jane.doe@example.org");
  return site;
}

test("shows a page's form, and sends it without what was typed into it", async ({ context, popupUrl }) => {
  const sent = await worker(context);
  await shop(context);
  const popup = await popupOver(context, popupUrl, PAGE);
  await popup.getByRole("button", { name: words("report_page") }).click();
  await popup.getByLabel(words("report_wrong_fill")).check();
  await popup.getByRole("button", { name: words("continue") }).click();
  // the drawing shows what we recognize, and nothing typed
  const drawing = popup.locator(".sent-form");
  await expect(drawing).toContainText(words("report_username"));
  await expect(drawing).toContainText(words("save_password"));
  await expect(popup.locator("body")).not.toContainText(/jane|hunter2|4111/);
  expect(sent).toHaveLength(0);
  await popup.getByRole("button", { name: words("send") }).click();
  await expect(popup.getByRole("heading", { name: words("report_thanks_title") })).toBeVisible();
  await expect(popup.getByText(words("report_will_tell"))).toBeVisible();

  expect(sent).toHaveLength(1);
  const [body = ""] = sent;
  expect(body).not.toMatch(/jane|doe|hunter2|4111|s3cr3t/i);
  const report = JSON.parse(body) as Report;
  expect(report.url).toBe("https://shop.example.com/login");
  const [top, card] = report.frames;
  expect(top?.fields).toEqual([
    { n: 1, kind: "login", focused: true },
    { n: 2, kind: "login" },
  ]);
  // the page's own, not our "off" (see browser-lists.ts)
  expect(top?.html).toContain("username webauthn");
  expect(card).toMatchObject({ url: FRAME, inactive: true });
  expect(card?.fields.map((field) => field.kind)).toEqual(["card", "card"]);

  // the popup says so from now on
  const later = await popupOver(context, popupUrl, PAGE);
  await expect(later.locator(".report-offer-lead")).toContainText(words("report_waiting", { date: "" }).slice(-20));
});

test("leaves the page out when the user sends just a note", async ({ context, popupUrl }) => {
  const sent = await worker(context);
  await shop(context);
  const popup = await popupOver(context, popupUrl, PAGE);
  await popup.getByRole("button", { name: words("report_page") }).click();
  await popup.getByText(words("report_another_problem"), { exact: true }).click();
  await popup.getByRole("textbox", { name: words("report_note_required") }).fill("The menu covers the field.");
  await popup.getByRole("button", { name: words("continue") }).click();
  await popup.getByText(words("report_without_page"), { exact: true }).click();
  await popup.getByRole("button", { name: words("send") }).click();
  await expect(popup.getByRole("heading", { name: words("report_thanks_title") })).toBeVisible();
  const report = JSON.parse(sent[0] ?? "{}") as Report;
  expect(report).toMatchObject({ problem: "other", withoutPage: true, frames: [], note: "The menu covers the field." });
  expect(sent[0]).not.toContain("<form");
});

test("says so when the report didn't arrive", async ({ context, siteUrl, popupUrl }) => {
  await context.route("https://betterpasswords.app/report", (route) => route.fulfill({ status: 502, body: "No." }));
  const site = await context.newPage();
  await site.goto(`${siteUrl}/login.html`);
  const popup = await popupOver(context, popupUrl, `${siteUrl}/login.html`);
  await popup.getByRole("button", { name: words("report_page") }).click();
  await popup.getByLabel(words("report_covered")).check();
  await popup.getByRole("button", { name: words("continue") }).click();
  await popup.getByRole("button", { name: words("send") }).click();
  await expect(popup.getByText(words("report_failed"))).toBeVisible();
  await expect(popup.getByRole("button", { name: words("try_again") })).toBeEnabled();
});

test("offers a report where a fill did nothing: in the menu, and first in the popup", async ({
  context,
  siteUrl,
  popupUrl,
}) => {
  const sent = await worker(context);
  // no toolbar popup in these tests: a small window instead, as where the browser can't open it
  const [background] = context.serviceWorkers();
  await background?.evaluate(() => {
    const { chrome } = globalThis as unknown as { chrome: Chrome };
    chrome.action.openPopup = () => Promise.reject(new Error("not here"));
  });
  const site = await context.newPage();
  await site.goto(`${siteUrl}/login.html`);
  await site.locator("#pass").click();
  const menu = await menuFrame(site);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await site.waitForTimeout(600);
  // a page that stops taking what's filled
  await site.evaluate(() => {
    for (const input of document.querySelectorAll("input")) input.readOnly = true;
  });
  await choose(menu, "e2e-user");
  await expect(menu.getByText(words("menu_couldnt_fill"))).toBeVisible();

  const popup = await popupOver(context, popupUrl, `${siteUrl}/login.html`);
  await expect(popup.getByText(words("report_fill_failed"))).toBeVisible();
  await popup.close();

  const opened = context.waitForEvent("page");
  await choose(menu, words("report_page"));
  const window = await opened;
  await expect(window.getByLabel(words("report_no_fill"))).toBeChecked();
  await window.getByRole("textbox").fill("I'm jane.doe@example.org and it does nothing.");
  await window.getByRole("button", { name: words("continue") }).click();
  await window.getByRole("button", { name: words("send") }).click();
  await expect(window.getByRole("heading", { name: words("report_thanks_title") })).toBeVisible();
  const report = JSON.parse(sent[0] ?? "{}") as Report;
  expect(report.note).toBe("I'm name@example.com and it does nothing.");
  expect(report).toMatchObject({ problem: "no-fill", lastFill: { what: "login", from: "menu", result: "no-fields" } });
  // the menu it was in, from when it asked to unlock
  expect(report.events).toContainEqual(
    expect.objectContaining({ what: "menu", kind: "login", result: "opened", offered: "locked" }),
  );
});

test("says what the page did to what was filled, and how sessions ended when it's about that", async ({
  context,
  siteUrl,
  popupUrl,
}) => {
  const sent = await worker(context);
  const url = `${siteUrl}/login.html`;
  const site = await context.newPage();
  await site.goto(url);
  // a page that empties its fields again
  await site.evaluate(() => {
    for (const input of document.querySelectorAll("input")) {
      input.addEventListener("change", () => setTimeout(() => (input.value = ""), 100));
    }
  });
  await site.locator("#pass").click();
  const menu = await menuFrame(site);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await choose(menu, "e2e-user");
  const [background] = context.serviceWorkers();
  await expect
    .poll(() =>
      background?.evaluate(async () => {
        const { chrome } = globalThis as unknown as { chrome: Chrome };
        return JSON.stringify(await chrome.storage.session.get("lastFills"));
      }),
    )
    .toContain('"after":"cleared"');

  const report = async (choice: string, more: () => Promise<void> = async () => {}) => {
    const popup = await popupOver(context, popupUrl, url);
    await popup.getByRole("button", { name: words("report_page") }).click();
    await popup.getByLabel(choice).check();
    await popup.getByRole("button", { name: words("continue") }).click();
    await more();
    await popup.getByRole("button", { name: words("send") }).click();
    await expect(popup.getByRole("heading", { name: words("report_thanks_title") })).toBeVisible();
    await popup.close();
    return JSON.parse(sent.at(-1) ?? "{}") as Report;
  };
  expect((await report(words("report_no_fill"))).lastFill).toMatchObject({ result: "filled", after: "cleared" });

  const popup = await popupOver(context, popupUrl, url);
  await popup.evaluate(() => {
    const { chrome } = globalThis as unknown as { chrome: Chrome };
    return chrome.runtime.sendMessage({ type: "lock" });
  });
  await popup.close();
  const unlock = await report(words("report_unlock"));
  expect(unlock).toMatchObject({ problem: "unlock", url: "", withoutPage: true, frames: [] });
  expect(unlock.sessions).toEqual([{ provider: "apple", why: "user", lasted: "minutes", ago: 0 }]);
  expect(sent.at(-1)).not.toContain("login.html");
});

test("opens to the report from a field's context menu", async ({ context, siteUrl, popupUrl }) => {
  const site = await context.newPage();
  await site.goto(`${siteUrl}/login.html`);
  const setup = await context.newPage();
  await setup.goto(popupUrl);
  const opened = context.waitForEvent("page");
  const [background] = context.serviceWorkers();
  // (the browser's own menu is out of a test's reach: this is its click)
  await background?.evaluate(async () => {
    const { chrome } = globalThis as unknown as { chrome: Chrome };
    chrome.action.openPopup = () => Promise.reject(new Error("not here"));
    // there, or this fails
    await chrome.contextMenus.update("report-field", {});
    const tab = (await chrome.tabs.query({})).find((of) => of.url?.endsWith("/login.html"));
    chrome.contextMenus.onClicked.dispatch({ menuItemId: "report-field" }, tab as object);
  });
  const window = await opened;
  await expect(window.getByRole("heading", { name: words("report_page_title", { site: "localhost" }) })).toBeVisible();
});
