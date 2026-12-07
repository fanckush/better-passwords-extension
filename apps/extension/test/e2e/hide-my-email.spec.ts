import type { BrowserContext, Frame } from "@playwright/test";
import { EXTENSION_ID } from "../../src/config.ts";
import { words } from "../support/messages.ts";
import { choose, expect, menuFrame, PAIRING_CODE, test } from "./fixtures.ts";

/** A fake icloud.com for the extension's background, recording what it was asked. */
async function fakeICloud(
  context: BrowserContext,
  {
    signedIn = true,
    existing,
    delayMs = 0,
    icloudPlus = true,
  }: { signedIn?: boolean; existing?: string; delayMs?: number; icloudPlus?: boolean } = {},
) {
  const seen: { path: string; origin: string | undefined; body?: unknown }[] = [];
  let generated = 0;
  await context.route(/https:\/\/[^/]*icloud\.com\//, async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    seen.push({ path: pathname, origin: request.headers().origin, body: request.postDataJSON?.() ?? undefined });
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (pathname === "/setup/ws/1/validate") {
      if (!signedIn) return json({ success: false }, 421);
      // without iCloud+, the account has no Hide My Email service
      return icloudPlus
        ? json({
            webservices: { premiummailsettings: { url: "https://p1-maildomainws.icloud.com", status: "active" } },
          })
        : json({ webservices: { contacts: { url: "https://p1-contactsws.icloud.com", status: "active" } } });
    }
    if (pathname === "/v2/hme/list") {
      const hmeEmails = existing ? [{ hme: existing, label: "localhost", isActive: true }] : [];
      return json({ success: true, result: { hmeEmails } });
    }
    if (pathname === "/v1/hme/generate")
      return json({ success: true, result: { hme: `fresh${++generated}@icloud.com` } });
    if (pathname === "/v1/hme/reserve") {
      const { hme } = request.postDataJSON() as { hme: string };
      return json({ success: true, result: { hme: { hme } } });
    }
    return route.fulfill({ status: 404 });
  });
  return seen;
}

async function emailMenu(page: import("@playwright/test").Page): Promise<Frame> {
  await page.locator("#email").click();
  return menuFrame(page);
}

test("turned on from the hint, creates an address for the site and fills it in", async ({ context, siteUrl }) => {
  const seen = await fakeICloud(context);
  const page = await context.newPage();
  await page.goto(`${siteUrl}/signup.html`);
  const menu = await emailMenu(page);
  await choose(menu, words("menu_use_hme"));
  await choose(menu, words("menu_hme_create"));
  await expect(menu.getByText("fresh1@icloud.com")).toBeVisible();
  await choose(menu, words("menu_try_another"));
  await choose(menu, "fresh2@icloud.com");
  await expect(page.locator("#email")).toHaveValue("fresh2@icloud.com");

  const reserve = seen.find((call) => call.path === "/v1/hme/reserve");
  expect(reserve?.body).toEqual({
    hme: "fresh2@icloud.com",
    label: "localhost",
    note: words("hme_note"),
  });
});

test("offers the address made for this site before", async ({ context, siteUrl }) => {
  const seen = await fakeICloud(context, { existing: "kept@icloud.com" });
  const page = await context.newPage();
  await page.goto(`${siteUrl}/signup.html`);
  let menu = await emailMenu(page);
  await choose(menu, words("menu_use_hme"));
  await expect(menu.getByText("kept@icloud.com")).toBeVisible();
  await choose(menu, "kept@icloud.com");
  await expect(page.locator("#email")).toHaveValue("kept@icloud.com");
  expect(seen.some((call) => call.path === "/v1/hme/reserve")).toBe(false);

  // on from now on: no hint, straight to the address
  await page.locator("#new").click();
  menu = await emailMenu(page);
  await expect(menu.getByText("kept@icloud.com")).toBeVisible();
});

test("the iCloud header rule exists only while Hide My Email is on", async ({ context, siteUrl, popupUrl }) => {
  await fakeICloud(context);
  const [worker] = context.serviceWorkers();
  const rules = () =>
    (worker ?? context.serviceWorkers()[0])?.evaluate(async () => {
      type DNR = { declarativeNetRequest: { getSessionRules(): Promise<{ condition: unknown }[]> } };
      return (globalThis as unknown as { chrome: DNR }).chrome.declarativeNetRequest.getSessionRules();
    });
  expect(await rules()).toEqual([]);

  const page = await context.newPage();
  await page.goto(`${siteUrl}/signup.html`);
  await choose(await emailMenu(page), words("menu_use_hme"));
  await expect.poll(rules).toEqual([
    expect.objectContaining({
      condition: {
        requestDomains: ["icloud.com"],
        initiatorDomains: [EXTENSION_ID],
        tabIds: [-1],
        resourceTypes: ["xmlhttprequest"],
      },
    }),
  ]);

  // turned off (as the popup's toggle does): the rule goes
  const popup = await context.newPage();
  await popup.goto(popupUrl);
  await popup.evaluate(() => {
    type Runtime = { runtime: { sendMessage(message: unknown): Promise<unknown> } };
    const { chrome } = globalThis as unknown as { chrome: Runtime };
    return chrome.runtime.sendMessage({ type: "set-settings", settings: { hideMyEmail: false } });
  });
  await expect.poll(rules).toEqual([]);
});

test.describe("with the companion app", { tag: "@mac" }, () => {
  test.use({ companion: "ok" });

  test("suggests the emails on the contact card, below Hide My Email", async ({ context, siteUrl }) => {
    const page = await context.newPage();
    await page.goto(`${siteUrl}/signup.html`);
    const menu = await emailMenu(page);
    await expect(menu.getByText(words("menu_use_hme"))).toBeVisible();
    await expect(menu.getByText("jane.work@example.com")).toBeVisible();
    await expect(menu.getByText(words("menu_suggest_emails"))).toHaveCount(0);
    await choose(menu, "jane@example.com");
    await expect(page.locator("#email")).toHaveValue("jane@example.com");
  });

  test("fills one into a newsletter's email field", async ({ context, siteUrl }) => {
    const page = await context.newPage();
    await page.goto(`${siteUrl}/login.html`);
    await page.locator("#newsletter-email").click();
    const menu = await menuFrame(page);
    await choose(menu, "jane@example.com");
    await expect(page.locator("#newsletter-email")).toHaveValue("jane@example.com");
    await expect(page.locator("#user")).toHaveValue("");
  });
});

test("without iCloud+, says so once and stops offering Hide My Email", { tag: "@mac" }, async ({
  context,
  siteUrl,
}) => {
  await fakeICloud(context, { icloudPlus: false });
  const page = await context.newPage();
  await page.goto(`${siteUrl}/signup.html`);
  const menu = await emailMenu(page);
  await choose(menu, words("menu_use_hme"));
  await expect(menu.getByText(words("menu_hme_needs_plus"))).toBeVisible();

  // turned off: the email field only offers the companion app now (click away to close the menu)
  await page.mouse.click(5, 5);
  const again = await emailMenu(page);
  await expect(again.getByText(words("menu_suggest_emails"))).toBeVisible();
  await expect(again.getByText(/Hide My Email/)).toHaveCount(0);
});

test.describe("on a page that signs in or up by email", () => {
  test.use({
    companion: "ok",
    // Playwright reads a bare array here as [value, options], so the list goes in a pair of its own
    vaultEntries: [[{ hostname: "localhost", username: "jane@example.com", password: "none" }], { scope: "test" }],
  });

  test("lists the site's saved login first, then the suggestions", { tag: "@mac" }, async ({ context, siteUrl }) => {
    const page = await context.newPage();
    await page.goto(`${siteUrl}/continue.html`);
    const menu = await emailMenu(page);
    // locked: unlocking comes first, the suggestions that don't need it below
    await expect(menu.locator(".row").first()).toContainText(words("menu_unlock_passwords"));
    await expect(menu.getByText(words("menu_use_hme"))).toBeVisible();
    // with the app, Touch ID types the code
    await choose(menu, words("menu_unlock_passwords"));
    await expect(menu.locator(".row").first()).toContainText("jane@example.com");
    await expect(menu.locator(".row").first()).toContainText("localhost");
    // the contact card's other address is still offered; the saved one isn't listed twice
    await expect(menu.getByText("jane@example.com")).toHaveCount(1);
    await expect(menu.getByText("jane.work@example.com")).toBeVisible();
    await expect(menu.getByText(words("menu_use_hme"))).toBeVisible();

    await choose(menu, "jane@example.com");
    await expect(page.locator("#email")).toHaveValue("jane@example.com");
  });
});

test("a sign-in email field with nothing saved says so on a click, as a login field does", async ({
  context,
  siteUrl,
  popupUrl,
}) => {
  // Hide My Email off and its hints dismissed: the menu has nothing else to offer here
  const popup = await context.newPage();
  await popup.goto(popupUrl);
  await popup.evaluate(() => {
    type Runtime = { runtime: { sendMessage(message: unknown): Promise<unknown> } };
    const { chrome } = globalThis as unknown as { chrome: Runtime };
    return chrome.runtime.sendMessage({
      type: "set-settings",
      settings: { hideMyEmailHint: false, companionEmailsHint: false },
    });
  });
  await popup.close();

  // the vault has logins for localhost only; 127.0.0.1 is the same page with none
  const page = await context.newPage();
  await page.goto(`${siteUrl.replace("localhost", "127.0.0.1")}/continue.html`);
  let menu = await emailMenu(page);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(menu.getByText(words("no_saved_passwords", { site: "127.0.0.1" }))).toBeVisible();

  // focus alone (autofocus, Tab): nothing on screen
  await page.reload();
  await page.locator("#email").focus();
  await expect.poll(() => page.frames().some((f) => f.url().includes("/menu.html#") && !f.isDetached())).toBe(true);
  await page.waitForTimeout(500);
  const visibility = () =>
    page.locator("app-autofill-menu").evaluate((el) => getComputedStyle(el).visibility, undefined, { timeout: 1_000 });
  expect(await visibility()).toBe("hidden");

  // a click asks for it
  menu = await emailMenu(page);
  await expect(menu.getByText(words("no_saved_passwords", { site: "127.0.0.1" }))).toBeVisible();
  expect(await visibility()).toBe("visible");
});
