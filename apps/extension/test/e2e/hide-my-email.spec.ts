import type { BrowserContext, Frame } from "@playwright/test";
import { EXTENSION_ID } from "../../src/config.ts";
import { words } from "../support/messages.ts";
import { choose, expect, menuFrame, PAIRING_CODE, setSettings, sheetOf, test } from "./fixtures.ts";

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
  const reserved: { hme: string; label: string; isActive: boolean; createTimestamp: number }[] = [];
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
      return json({ success: true, result: { hmeEmails: [...hmeEmails, ...reserved] } });
    }
    if (pathname === "/v1/hme/generate")
      return json({ success: true, result: { hme: `fresh${++generated}@icloud.com` } });
    if (pathname === "/v1/hme/reserve") {
      const { hme, label } = request.postDataJSON() as { hme: string; label: string };
      reserved.push({ hme, label, isActive: true, createTimestamp: reserved.length + 1 });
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

test("creates another address on a site that has one", async ({ context, siteUrl }) => {
  const seen = await fakeICloud(context, { existing: "kept@icloud.com" });
  await setSettings(context, { hideMyEmail: true });
  const page = await context.newPage();
  await page.goto(`${siteUrl}/signup.html`);
  const menu = await emailMenu(page);
  await expect(menu.locator(".row").first()).toContainText("kept@icloud.com");
  await choose(menu, words("menu_hme_create_another"));
  await choose(menu, "fresh1@icloud.com");
  await expect(page.locator("#email")).toHaveValue("fresh1@icloud.com");
  expect(seen.find((call) => call.path === "/v1/hme/reserve")?.body).toMatchObject({ label: "localhost" });

  // both are offered from now on, the new one first
  await page.reload();
  const again = await emailMenu(page);
  await expect(again.locator(".row").nth(0)).toContainText("fresh1@icloud.com");
  await expect(again.locator(".row").nth(1)).toContainText("kept@icloud.com");
  await expect(again.locator(".row").nth(2)).toContainText(words("menu_hme_create_another"));
});

test("the iCloud header rule exists only while Hide My Email is on", async ({ context, siteUrl }) => {
  await fakeICloud(context);
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const rules = () =>
    worker.evaluate(async () => {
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
  await setSettings(context, { hideMyEmail: false });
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
}) => {
  // Hide My Email off and its hints dismissed: the menu has nothing else to offer here
  await setSettings(context, { hideMyEmailHint: false, companionEmailsHint: false });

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

test.describe("signed out of iCloud, with Apple's own sheet in the companion app", { tag: "@mac" }, () => {
  test.use({ companion: "ok", companionEmails: "", sheet: true });

  async function openSheet(context: BrowserContext, siteUrl: string, hostname = "localhost") {
    const page = await context.newPage();
    await page.goto(`${siteUrl.replace("localhost", hostname)}/signup.html`);
    await choose(await emailMenu(page), words("menu_hme_create"));
    await sheetOf(context).opened(hostname);
    return page;
  }

  test("fills in the address made there, and offers it again on that site only", async ({ context, siteUrl }) => {
    const seen = await fakeICloud(context, { signedIn: false });
    await setSettings(context, { hideMyEmail: true });
    const page = await openSheet(context, siteUrl);
    await expect((await menuFrame(page)).getByText(words("menu_continue_in_window"))).toBeVisible();
    await expect((await menuFrame(page)).getByText(words("menu_hme_sign_in"))).toHaveCount(0);
    await sheetOf(context).answer({ address: "made@icloud.com" });
    await expect(page.locator("#email")).toHaveValue("made@icloud.com");
    expect(seen.some((call) => call.path.startsWith("/v1/hme"))).toBe(false);

    const again = await context.newPage();
    await again.goto(`${siteUrl}/signup.html`);
    await choose(await emailMenu(again), "made@icloud.com");
    await expect(again.locator("#email")).toHaveValue("made@icloud.com");

    const other = await context.newPage();
    await other.goto(`${siteUrl.replace("localhost", "127.0.0.1")}/signup.html`);
    const menu = await emailMenu(other);
    await expect(menu.getByText(words("menu_hme_create"))).toBeVisible();
    await expect(menu.getByText("made@icloud.com")).toHaveCount(0);
  });

  test("dismissed, fills nothing and offers to sign in as well", async ({ context, siteUrl }) => {
    await fakeICloud(context, { signedIn: false });
    await setSettings(context, { hideMyEmail: true });
    const page = await openSheet(context, siteUrl);
    await sheetOf(context).answer({ error: "cancelled" });
    const menu = await menuFrame(page);
    await expect(menu.getByText(words("menu_hme_create"))).toBeVisible();
    await expect(menu.getByText(words("menu_hme_sign_in"))).toBeVisible();
    await expect(page.locator("#email")).toHaveValue("");
  });

  test("open for one page, says so on another", async ({ context, siteUrl }) => {
    await fakeICloud(context, { signedIn: false });
    await setSettings(context, { hideMyEmail: true });
    const page = await openSheet(context, siteUrl);
    const other = await context.newPage();
    await other.goto(`${siteUrl}/signup.html`);
    const menu = await emailMenu(other);
    await choose(menu, words("menu_hme_create"));
    await expect(menu.getByText(words("error_hme_sheet_busy"))).toBeVisible();
    await page.bringToFront();
    await sheetOf(context).answer({ address: "made@icloud.com" });
    await expect(page.locator("#email")).toHaveValue("made@icloud.com");
    await expect(other.locator("#email")).toHaveValue("");
  });

  test("never fills a page the tab moved on to, and keeps the address for its own site", async ({
    context,
    siteUrl,
  }) => {
    await fakeICloud(context, { signedIn: false });
    await setSettings(context, { hideMyEmail: true });
    const page = await openSheet(context, siteUrl);
    await page.goto(`${siteUrl.replace("localhost", "127.0.0.1")}/signup.html`);
    let menu = await emailMenu(page);
    await sheetOf(context).answer({ address: "made@icloud.com" });
    await expect(menu.getByText(words("menu_hme_create"))).toBeVisible();

    await page.goto(`${siteUrl}/signup.html`);
    menu = await emailMenu(page);
    await expect(menu.getByText("made@icloud.com")).toBeVisible();
    await page.goto(`${siteUrl.replace("localhost", "127.0.0.1")}/signup.html`);
    await expect(page.locator("#email")).toHaveValue("");
  });
});
