// The popup's search over every saved login (docs/view-all.md): a bank login filled on another
// site's page after the user said so, and offered there on the sign-in's next steps.
import type { BrowserContext, Page } from "@playwright/test";
import { totp } from "../../../packages/otp/src/totp.ts";
import { words } from "../test/support/messages.ts";
import { choose, expect, menuFrame, PAIRING_CODE, test } from "./fixtures.ts";

const BANK_SECRET = "JBSWY3DPEHPK3PXP";

test.use({
  vaultEntries: [
    [
      { hostname: "localhost", username: "e2e-user", password: "e2e-pass" },
      { hostname: "my-bank.test", username: "12345678", password: "bank-pw", totp: { secret: BANK_SECRET } },
    ],
    { scope: "test" },
  ],
});

type Envelope = { ok: boolean; value?: unknown; error?: string };

/** An extension page in a tab, to send what the popup sends (the popup can't run in a test's tab). */
async function extensionPage(context: BrowserContext, popupUrl: string) {
  const page = await context.newPage();
  await page.goto(popupUrl);
  const ask = (message: Record<string, unknown>) =>
    page.evaluate(async (message) => {
      const { chrome } = globalThis as unknown as {
        chrome: { runtime: { sendMessage(m: unknown): Promise<Envelope> } };
      };
      return chrome.runtime.sendMessage(message);
    }, message);
  const tabOf = (site: Page) =>
    page.evaluate(async (url) => {
      const { chrome } = globalThis as unknown as {
        chrome: { tabs: { query(q: unknown): Promise<{ id: number; url: string }[]> } };
      };
      return (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id;
    }, site.url());
  return { page, ask, tabOf };
}

/** Unlocks from the inline menu of the field `selector`, then closes the menu. */
async function unlock(page: Page, selector: string) {
  await page.locator(selector).click();
  const menu = await menuFrame(page);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(menu.getByText("e2e-user")).toBeVisible();
  await page.locator(selector).press("Escape");
}

type Found = { ref: string; username: string; site?: string; thisSite: boolean };

async function findBank(ask: (m: Record<string, unknown>) => Promise<Envelope>, tabId: number | undefined) {
  const reply = await ask({ type: "search-logins", query: "my-bank.test", tabId });
  expect(reply.ok).toBe(true);
  const { hostname, logins } = reply.value as { hostname?: string; logins: Found[] };
  expect(hostname).toBe("localhost");
  expect(logins).toEqual([expect.objectContaining({ username: "12345678", site: "my-bank.test", thisSite: false })]);
  return logins[0] as Found;
}

test("fills a login of another site once asked, and the sign-in's next step offers it", async ({
  context,
  siteUrl,
  popupUrl,
  passwordReads,
}) => {
  const site = await context.newPage();
  await site.goto(`${siteUrl}/two-step.html`);
  await unlock(site, "#email");
  const { ask, tabOf } = await extensionPage(context, popupUrl);
  const tabId = await tabOf(site);

  // part of a name finds nothing with Apple Passwords: it looks up sites typed in full only
  const partial = await ask({ type: "search-logins", query: "my-bank", tabId });
  expect((partial.value as { logins: Found[] }).logins).toEqual([]);

  const bank = await findBank(ask, tabId);
  // the username step: just the username, no password read yet
  expect(await ask({ type: "fill-found", tabId, hostname: "localhost", login: bank })).toEqual({
    ok: true,
    value: { result: "filled" },
  });
  await expect(site.locator("#email")).toHaveValue("12345678");
  expect(passwordReads()).toBe(0);

  // the password step offers the linked login first, and fills it without asking again
  await site.locator("#next").click();
  await site.locator("#password").click();
  const menu = await menuFrame(site);
  await choose(menu, "12345678");
  await expect(site.locator("#password")).toHaveValue("bank-pw");

  // another tab on the same site isn't linked
  const other = await context.newPage();
  await other.goto(`${siteUrl}/two-step.html`);
  await other.locator("#email").click();
  const otherMenu = await menuFrame(other);
  await expect(otherMenu.getByText("e2e-user")).toBeVisible();
  await expect(otherMenu.getByText("12345678")).toHaveCount(0);
});

test("fills nothing once the page is on another site than the one asked about", async ({
  context,
  siteUrl,
  popupUrl,
}) => {
  const site = await context.newPage();
  await site.goto(`${siteUrl}/login.html`);
  await unlock(site, "#user");
  const { ask, tabOf } = await extensionPage(context, popupUrl);
  const tabId = await tabOf(site);
  const bank = await findBank(ask, tabId);
  expect(await ask({ type: "fill-found", tabId, hostname: "elsewhere.test", login: bank })).toEqual({
    ok: true,
    value: { result: "origin-mismatch" },
  });
  await expect(site.locator("#user")).toHaveValue("");
  await expect(site.locator("#pass")).toHaveValue("");
});

test("offers the linked login's verification codes on the next step", async ({ context, siteUrl, popupUrl }) => {
  const site = await context.newPage();
  await site.goto(`${siteUrl}/two-factor.html`);
  await unlock(site, "#user");
  const { ask, tabOf } = await extensionPage(context, popupUrl);
  const tabId = await tabOf(site);
  const bank = await findBank(ask, tabId);
  expect((await ask({ type: "fill-found", tabId, hostname: "localhost", login: bank })).value).toEqual({
    result: "filled",
  });
  await expect(site.locator("#pass")).toHaveValue("bank-pw");
  await site.locator("#sign-in-button").click();
  await site.locator("#code").click();
  const menu = await menuFrame(site);
  await choose(menu, "12345678 · my-bank.test");
  // the code is filled after the menu closes
  await expect(site.locator("#code")).not.toHaveValue("");
  const now = Date.now();
  expect([await totp(BANK_SECRET, now), await totp(BANK_SECRET, now - 30_000)]).toContain(
    await site.locator("#code").inputValue(),
  );
});

test("doesn't offer to save the linked login for the page's site", async ({
  context,
  siteUrl,
  popupUrl,
  helperSaves,
}) => {
  const site = await context.newPage();
  await site.goto(`${siteUrl}/signin.html`);
  await unlock(site, "#pass");
  const { ask, tabOf } = await extensionPage(context, popupUrl);
  const tabId = await tabOf(site);
  const bank = await findBank(ask, tabId);
  expect((await ask({ type: "fill-found", tabId, hostname: "localhost", login: bank })).value).toEqual({
    result: "filled",
  });
  // a bank's customer number isn't an email: let the test page's email field take it
  await site.locator("#user").evaluate((field: HTMLInputElement) => {
    field.type = "text";
  });
  await site.getByRole("button", { name: "Sign in" }).click();
  await expect(site.getByText("Welcome!")).toBeVisible();
  await site.waitForTimeout(2_000);
  expect(helperSaves()).toEqual([]);
});

test("a page in a tab can't read a found login's password", async ({ context, siteUrl, popupUrl }) => {
  const site = await context.newPage();
  await site.goto(`${siteUrl}/login.html`);
  await unlock(site, "#user");
  const { ask, tabOf } = await extensionPage(context, popupUrl);
  const bank = await findBank(ask, await tabOf(site));
  expect(await ask({ type: "found-password", ref: bank.ref })).toMatchObject({ ok: false, error: "not allowed" });
});

test("the popup searches every login, and offers Apple's own app for part of a name", async ({
  context,
  siteUrl,
  popupUrl,
  passwordsAppLaunches,
}) => {
  const site = await context.newPage();
  await site.goto(`${siteUrl}/login.html`);
  await unlock(site, "#user");
  // in a tab, the popup's own tab is its page: nothing to fill, so results are to copy
  const popup = await context.newPage();
  await popup.goto(popupUrl);
  const search = popup.getByRole("searchbox", { name: words("search_passwords") });
  await expect(search).toBeVisible();

  await search.fill("my-bank.test");
  await expect(popup.getByRole("heading", { name: words("popup_other_sites") })).toBeVisible();
  const row = popup.locator(".found-item", { hasText: "12345678" });
  await expect(row.getByText("my-bank.test")).toBeVisible();
  await expect(row.getByRole("button", { name: words("copy_username") })).toBeVisible();
  await expect(row.getByRole("button", { name: words("copy_password") })).toBeVisible();
  await expect(row.locator("button.login")).toBeDisabled();
  await expect(popup.getByText(words("open_passwords_app"))).toHaveCount(0);

  await search.fill("my-bank");
  await expect(popup.getByText(words("popup_no_matching"))).toBeVisible();
  await popup.getByText(words("open_passwords_app")).click();
  // opened at no site: the user searches in the app
  await expect.poll(passwordsAppLaunches).toEqual([""]);

  // cleared: the page's logins again
  const again = await context.newPage();
  await again.goto(popupUrl);
  await again.getByRole("searchbox", { name: words("search_passwords") }).fill("x");
  await again.getByRole("searchbox", { name: words("search_passwords") }).fill("");
  await expect(again.getByText(words("popup_open_website"))).toBeVisible();
});
