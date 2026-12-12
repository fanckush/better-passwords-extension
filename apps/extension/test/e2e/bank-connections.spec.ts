// A bank's sign-in in a service's frame on another site's page (docs/bank-connections.md): Plaid's
// window, served from its recorded frames at its real origin, asking for a PayPal login on a site
// that connects bank accounts. Issue #65.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { BrowserContext, Page } from "@playwright/test";
import { words } from "../support/messages.ts";
import { choose, expect, extensionPage, menuFrame, PAIRING_CODE, test } from "./fixtures.ts";

test.use({
  vaultEntries: [
    [
      { hostname: "app.useorigin.com", username: "origin-user", password: "origin-pw" },
      { hostname: "paypal.com", username: "me@paypal.test", password: "paypal-pw" },
    ],
    { scope: "test" },
  ],
});

const PAGE = "https://app.useorigin.com/";
const PLAID = "https://cdn.plaid.com/link/v2/stable/link.html";
const fixture = (name: string) =>
  readFileSync(resolve(import.meta.dirname, "../fixtures/plaid", `${name}.html`), "utf8");

/**
 * Serves the site, with its own sign-in and a frame from `frameUrl` acting as Plaid's: its search
 * results for PayPal, and PayPal's sign-in once the result is clicked.
 */
async function serve(context: BrowserContext, frameUrl = PLAID) {
  const signIn = fixture("en-sign-in").replaceAll("First Platypus Bank", "PayPal");
  // recordings carry no styles: an empty field is 1 by 1 under its label in Plaid's US design
  const styles = "<style>form input { width: 1px; height: 1px; padding: 0; border: 0; }</style>";
  const frame = `<!doctype html>${styles}<body>${fixture("en-search-paypal")}<script>
    document.addEventListener("click", (event) => {
      if (event.target.closest('[role="option"]')) document.body.innerHTML = ${JSON.stringify(signIn)};
    });
  </script></body>`;
  await context.route(frameUrl, (route) => route.fulfill({ contentType: "text/html", body: frame }));
  const page = `<!doctype html><input id="page-user" autocomplete="username"><input id="page-pass" type="password" autocomplete="current-password"><iframe id="link" src="${frameUrl}" style="width:100%;height:700px"></iframe>`;
  await context.route(PAGE, (route) => route.fulfill({ contentType: "text/html", body: page }));
}

/** Opens the site, unlocks from its own sign-in's menu, and picks PayPal in the frame. */
async function openAndPickPayPal(context: BrowserContext): Promise<Page> {
  const site = await context.newPage();
  await site.goto(PAGE);
  await site.locator("#page-user").click();
  const menu = await menuFrame(site);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(menu.getByText("origin-user")).toBeVisible();
  await site.locator("#page-user").press("Escape");
  await site.frameLocator("#link").getByText("PayPal", { exact: true }).click();
  await expect(site.frameLocator("#link").getByRole("heading", { name: "Log in to PayPal" })).toBeVisible();
  return site;
}

async function tabIdOf(context: BrowserContext, site: Page) {
  const { page, ask } = await extensionPage(context);
  const tabId = await page.evaluate(async (url) => {
    const { chrome } = globalThis as unknown as {
      chrome: { tabs: { query(q: unknown): Promise<{ id: number; url: string }[]> } };
    };
    return (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id;
  }, site.url());
  return { ask, tabId };
}

type View = { service: string; bank: string; website?: string; frameId: number; logins: { ref: string }[] };

test("offers the bank's login for Plaid's window, and fills it there", async ({ context, passwordReads }) => {
  await serve(context);
  const site = await openAndPickPayPal(context);
  const { ask, tabId } = await tabIdOf(context, site);

  const reply = await ask({ type: "bank-connections", tabId });
  expect(reply.ok).toBe(true);
  const views = reply.value as View[];
  expect(views).toEqual([
    {
      service: "Plaid",
      bank: "PayPal",
      website: "www.paypal.com",
      frameId: expect.any(Number),
      logins: [expect.objectContaining({ username: "me@paypal.test", site: "paypal.com" })],
    },
  ]);
  const [view] = views as [View];
  const [login] = view.logins as [{ ref: string }];

  expect(await ask({ type: "fill-bank-connection", tabId, frameId: view.frameId, ref: login.ref })).toEqual({
    ok: true,
    value: { result: "filled" },
  });
  const frame = site.frameLocator("#link");
  await expect(frame.locator("[data-testid=input-username]")).toHaveValue("me@paypal.test");
  await expect(frame.locator("[data-testid=input-password]")).toHaveValue("paypal-pw");
  expect(passwordReads()).toBe(1);
  // the page's own sign-in is left alone
  await expect(site.locator("#page-user")).toHaveValue("");
  await expect(site.locator("#page-pass")).toHaveValue("");
});

test("offers nothing in a lookalike frame from another origin", async ({ context }) => {
  await serve(context, "https://cdn-plaid.com/link/v2/stable/link.html");
  const site = await openAndPickPayPal(context);
  const { ask, tabId } = await tabIdOf(context, site);
  expect(await ask({ type: "bank-connections", tabId })).toEqual({ ok: true, value: [] });
});

test("fills nothing into the page's own frame, or once the frame is back on the list", async ({ context }) => {
  await serve(context);
  const site = await openAndPickPayPal(context);
  const { ask, tabId } = await tabIdOf(context, site);
  const [view] = (await ask({ type: "bank-connections", tabId })).value as [View];
  const [login] = view.logins as [{ ref: string }];

  // the page itself (frame 0) isn't a service's frame
  expect(await ask({ type: "fill-bank-connection", tabId, frameId: 0, ref: login.ref })).toEqual({
    ok: true,
    value: { result: "origin-mismatch" },
  });
  await expect(site.locator("#page-user")).toHaveValue("");

  // back to the bank list: no sign-in showing, nothing filled
  await site
    .frameLocator("#link")
    .locator("body")
    .evaluate((body, html) => {
      body.innerHTML = html;
    }, fixture("en-search-paypal"));
  expect(await ask({ type: "fill-bank-connection", tabId, frameId: view.frameId, ref: login.ref })).toEqual({
    ok: true,
    value: { result: "origin-mismatch" },
  });
});

test("the inline menu can't ask for a bank's logins", async ({ context }) => {
  await serve(context);
  const site = await openAndPickPayPal(context);
  const { tabId } = await tabIdOf(context, site);
  await site.locator("#page-user").click();
  const menu = await menuFrame(site);
  const reply = await menu.evaluate(async (tab) => {
    const { chrome } = globalThis as unknown as {
      chrome: { runtime: { sendMessage(m: unknown): Promise<{ ok: boolean; error?: string }> } };
    };
    return chrome.runtime.sendMessage({ type: "bank-connections", tabId: tab });
  }, tabId);
  expect(reply.ok).toBe(false);
});
