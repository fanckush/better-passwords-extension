import type { BrowserContext, Page } from "@playwright/test";
import { choose, expect, menuFrame, test } from "./fixtures.ts";

// Chromium's address list (saved addresses' emails, Brave's "New Email Alias") covers our menu on
// email fields (issue #36). Playwright can't see the browser's own list, so these check what it
// reads: autocomplete="off" from the start of the page hides it, the page's value shows it (both
// checked by hand in Chrome for Testing and Brave, see browser-lists.ts).

// the companion suggests the contact card's emails, so the menu has something to fill
test.use({ companion: "ok" });

const FIELD = "#newsletter-email";

const autocomplete = (page: Page, selector = FIELD) =>
  page.locator(selector).evaluate((el) => el.getAttribute("autocomplete"));

/** Whether a Better Passwords menu is open on the page. */
const menuOpen = (page: Page) => page.frames().some((f) => f.url().includes("/menu.html#") && !f.isDetached());

async function saveSettings(context: BrowserContext, settings: Record<string, boolean>) {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  type Storage = { storage: { local: { set(items: object): Promise<void> } } };
  await worker.evaluate(async (settings) => {
    const { chrome } = globalThis as unknown as { chrome: Storage };
    await chrome.storage.local.set({ settings });
  }, settings);
}

test("hides the browser's address list on email fields, and our menu still fills them", async ({
  context,
  siteUrl,
}) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  // the newsletter field: type="email", no autocomplete of its own
  expect(await autocomplete(page)).toBe("off");
  // the login's email field too (the browser lists addresses there as well), but not its password
  expect(await autocomplete(page, "#user")).toBe("off");
  expect(await autocomplete(page, "#pass")).toBe("current-password");

  await page.locator(FIELD).click({ position: { x: 20, y: 10 } });
  await choose(await menuFrame(page), "jane@example.com");
  await expect(page.locator(FIELD)).toHaveValue("jane@example.com");
});

test("the address icon in the field opens the browser's list with the same click", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  const icon = page.locator("app-address-icon");
  // only on fields whose list we hide, under the mouse or focused
  await page.locator("#pass").hover();
  await expect(icon).toHaveCount(0);
  await page.locator(FIELD).hover();
  await expect(icon).toBeVisible();
  await expect(page.locator("app-passkey-icon")).toHaveCount(0);

  // a click on the field's text opens our menu
  await page.locator(FIELD).click({ position: { x: 20, y: 10 } });
  await menuFrame(page);
  // a click on the icon (which lets clicks through to the field) closes it and gives the browser the page's value
  const box = await icon.boundingBox();
  if (!box) throw new Error("no address icon");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect.poll(() => menuOpen(page)).toBe(false);
  expect(await autocomplete(page)).toBeNull();

  // the next click on the field's text is ours again, still in the field
  await page.waitForTimeout(300);
  await page.locator(FIELD).click({ position: { x: 20, y: 10 } });
  await menuFrame(page);
  expect(await autocomplete(page)).toBe("off");

  // leaving the field hides it again
  await page.locator("#pass").click();
  expect(await autocomplete(page)).toBe("off");

  // the browser has now seen the field as an email field, so "off" alone no longer keeps its list
  // away: our clicks there make the field read-only while they last, and our menu opens as usual
  await page.locator(FIELD).evaluate((el) => {
    const w = window as unknown as { readOnlyOnClick?: boolean };
    el.addEventListener("click", () => (w.readOnlyOnClick = (el as HTMLInputElement).readOnly), { once: true });
  });
  await page.locator(FIELD).click({ position: { x: 20, y: 10 } });
  await menuFrame(page);
  expect(await page.evaluate(() => (window as unknown as { readOnlyOnClick?: boolean }).readOnlyOnClick)).toBe(true);
  await expect.poll(() => page.locator(FIELD).evaluate((el) => (el as HTMLInputElement).readOnly)).toBe(false);
  await page.locator(FIELD).pressSequentially("a");
  await expect(page.locator(FIELD)).toHaveValue("a");
});

test("with the setting off, the page keeps its value", async ({ context, siteUrl }) => {
  await saveSettings(context, { hideAddressList: false });
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await page.waitForTimeout(500);
  expect(await autocomplete(page)).toBeNull();
  expect(await autocomplete(page, "#user")).toBe("username");
  await page.locator(FIELD).hover();
  await expect(page.locator("app-address-icon")).toHaveCount(0);
});
