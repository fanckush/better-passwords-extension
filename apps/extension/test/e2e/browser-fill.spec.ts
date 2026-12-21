import type { BrowserContext, Page } from "@playwright/test";
import { words } from "../support/messages.ts";
import { expect, menuFrame, saveSettings, test } from "./fixtures.ts";

// The browser's own password manager fills a saved login as the page loads, under our menu (issue
// #93). The menu then ends with a line that turns it off, through the setup page's step; that, or
// the ✕, ends the line for good. The browser's fill is the real one: Chromium marks its fields
// :autofill, which a script can't fake.

/** Saves a login in Chromium's own password manager, as its settings page does. */
async function saveInBrowser(context: BrowserContext, url: string) {
  const manager = await context.newPage();
  await manager.goto("chrome://password-manager/passwords");
  await manager.evaluate(async (url) => {
    const { chrome } = globalThis as unknown as {
      chrome: { passwordsPrivate: { addPassword(login: object): Promise<void> } };
    };
    await chrome.passwordsPrivate.addPassword({
      url,
      username: "browser-user",
      password: "browser-pass",
      note: "",
      useAccountStore: false,
    });
  }, url);
  await manager.close();
}

/** Opens the login page once the browser has filled it, and our menu on its username field. */
async function openFilled(context: BrowserContext, siteUrl: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await expect.poll(() => page.locator("#pass").evaluate((el) => el.matches(":autofill"))).toBe(true);
  await page.locator("#user").click();
  return page;
}

/** Whether Chromium offers to save passwords, from its own settings page. */
async function browserSavesPasswords(context: BrowserContext): Promise<boolean> {
  const manager = await context.newPage();
  await manager.goto("chrome://password-manager/settings");
  const on = await manager.evaluate(async () => {
    type Prefs = { settingsPrivate: { getPref(name: string): Promise<{ value: boolean }> } };
    const { chrome } = globalThis as unknown as { chrome: Prefs };
    return (await chrome.settingsPrivate.getPref("credentials_enable_service")).value;
  });
  await manager.close();
  return on;
}

test.describe("with the browser's permission", () => {
  test.use({ privacyAllowed: true });

  test("the menu's line leads to turning the browser's password manager off, and the popup back on", async ({
    context,
    siteUrl,
    popupUrl,
  }) => {
    await saveInBrowser(context, `${siteUrl}/login.html`);
    let page = await openFilled(context, siteUrl);
    const opened = context.waitForEvent("page");
    await (await menuFrame(page)).getByRole("button", { name: words("bp_turn_off_manager") }).click();
    const setup = await opened;
    expect(await browserSavesPasswords(context)).toBe(true);
    await setup.getByRole("button", { name: words("bp_turn_off") }).click();
    await expect(setup.getByRole("heading", { name: words("bp_off") })).toBeVisible();
    expect(await browserSavesPasswords(context)).toBe(false);
    const closed = setup.waitForEvent("close");
    await setup.getByRole("button", { name: words("done") }).click();
    await closed;

    // offered once: not again, here or on another visit
    await page.close();
    page = await openFilled(context, siteUrl);
    const menu = await menuFrame(page);
    await expect(menu.getByText(words("menu_unlock_passwords"))).toBeVisible();
    await expect(menu.getByText(words("bp_turn_off_manager"))).toHaveCount(0);
    // the browser would still list the login it has: a click keeps that closed
    expect(await readOnlyWhileClicked(page, "#user")).toBe(true);
    // or typed into, which loses no character of it
    await page.locator("#user").fill("");
    await page.keyboard.type("typed-as-fast-as-it-goes@example.com");
    await expect(page.locator("#user")).toHaveValue("typed-as-fast-as-it-goes@example.com");
    // our menu covers the password field until it's closed
    await page.keyboard.press("Escape");
    expect(await readOnlyWhileClicked(page, "#pass")).toBe(true);

    const popup = await context.newPage();
    await popup.goto(popupUrl);
    await popup.getByRole("button", { name: words("popup_settings") }).click();
    await popup.getByRole("button", { name: words("popup_browser_suggestions") }).click();
    const toggle = popup.getByRole("checkbox", { name: words("bp_turn_off_manager") });
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect.poll(() => browserSavesPasswords(context)).toBe(true);
    // the page still open follows
    await page.bringToFront();
    await expect.poll(() => readOnlyWhileClicked(page, "#user")).toBe(false);
  });
});

test("the ✕ ends it for good too, and a form the browser didn't fill never shows it", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await page.locator("#user").click();
  await expect((await menuFrame(page)).getByText(words("menu_unlock_passwords"))).toBeVisible();
  await expect((await menuFrame(page)).getByText(words("bp_turn_off_manager"))).toHaveCount(0);
  await page.close();

  await saveInBrowser(context, `${siteUrl}/login.html`);
  const filled = await openFilled(context, siteUrl);
  const menu = await menuFrame(filled);
  await menu.getByRole("button", { name: words("bp_dont_offer") }).click();
  await expect(menu.getByText(words("bp_turn_off_manager"))).toHaveCount(0);
  await filled.reload();
  await expect.poll(() => filled.locator("#pass").evaluate((el) => el.matches(":autofill"))).toBe(true);
  await filled.locator("#user").click();
  await expect((await menuFrame(filled)).getByText(words("menu_unlock_passwords"))).toBeVisible();
  await expect((await menuFrame(filled)).getByText(words("bp_turn_off_manager"))).toHaveCount(0);
});

// The browser's own list of saved passwords opens over our menu, right on the line. Playwright can't
// see that list, so these check what keeps it closed: the field is read-only while it's clicked
// (checked by hand in Edge, Brave and Firefox).
async function readOnlyWhileClicked(page: Page, selector: string): Promise<boolean> {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`no ${selector}`);
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.down();
  const readOnly = await page.locator(selector).evaluate((el) => (el as HTMLInputElement).readOnly);
  await page.mouse.up();
  await expect.poll(() => page.locator(selector).evaluate((el) => (el as HTMLInputElement).readOnly)).toBe(false);
  return readOnly;
}

test("keeps the browser's list off the line, until the line is dismissed", async ({ context, siteUrl }) => {
  await saveInBrowser(context, `${siteUrl}/login.html`);
  const page = await openFilled(context, siteUrl);
  const menu = await menuFrame(page);
  expect(await readOnlyWhileClicked(page, "#user")).toBe(true);
  expect(await readOnlyWhileClicked(page, "#newsletter-email")).toBe(false);
  expect(await readOnlyWhileClicked(page, "#pass")).toBe(true);
  await page.keyboard.type("x");
  await expect(page.locator("#pass")).not.toHaveValue("browser-pass");
  expect(menu.isDetached()).toBe(true);

  await page.reload();
  await expect.poll(() => page.locator("#pass").evaluate((el) => el.matches(":autofill"))).toBe(true);
  await page.locator("#user").click();
  const again = await menuFrame(page);
  await again.getByRole("button", { name: words("bp_dont_offer") }).click();
  await expect.poll(() => readOnlyWhileClicked(page, "#user")).toBe(false);
});

test("in minimal mode a click in the field stays the browser's", async ({ context, siteUrl }) => {
  await saveSettings(context, { minimalMode: true });
  await saveInBrowser(context, `${siteUrl}/login.html`);
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await expect.poll(() => page.locator("#pass").evaluate((el) => el.matches(":autofill"))).toBe(true);
  expect(await readOnlyWhileClicked(page, "#user")).toBe(false);
});
