import type { Locator, Page } from "@playwright/test";
import { words } from "../test/support/messages.ts";
import { choose, expect, menuFrame, PAIRING_CODE, saveSettings, test } from "./fixtures.ts";

/** Whether a Better Passwords menu is open on the page. */
const menuOpen = (page: Page) => page.frames().some((f) => f.url().includes("/menu.html#") && !f.isDetached());

const autocomplete = (page: Page, selector: string) =>
  page.locator(selector).evaluate((el) => el.getAttribute("autocomplete"));

/** Minimal mode's icon on the field `selector`: the one drawn inside its box (or `within`'s). */
async function iconOn(page: Page, selector: string, within = selector): Promise<Locator> {
  const field = await page.locator(within).boundingBox();
  if (!field) throw new Error(`no field ${selector}`);
  const icons = page.locator("app-autofill-icon");
  await expect(icons.first()).toBeVisible();
  for (const icon of await icons.all()) {
    const box = await icon.boundingBox();
    const inside = box && box.y >= field.y && box.y + box.height <= field.y + field.height + 1;
    if (inside && box.x >= field.x && box.x + box.width <= field.x + field.width + 1) return icon;
  }
  throw new Error(`no icon on ${selector}`);
}

async function clickIcon(page: Page, selector: string, within = selector) {
  const box = await (await iconOn(page, selector, within)).boundingBox();
  if (!box) throw new Error(`no icon on ${selector}`);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

test.beforeEach(async ({ context }) => {
  await saveSettings(context, { minimalMode: true });
});

test("every field that gets a menu shows the icon, and only the icon opens the menu", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  // before anything is clicked: the sign-in's two fields
  await iconOn(page, "#user");
  await iconOn(page, "#pass");

  // a click in the field opens nothing
  await page.locator("#pass").click({ position: { x: 20, y: 10 } });
  await page.waitForTimeout(500);
  expect(menuOpen(page)).toBe(false);

  await clickIcon(page, "#pass");
  const menu = await menuFrame(page);
  await expect(page.locator("#pass")).toBeFocused();
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await choose(menu, "e2e-user");
  await expect(page.locator("#user")).toHaveValue("e2e-user");
  await expect(page.locator("#pass")).toHaveValue("e2e-pass");
  // the icons stay
  await iconOn(page, "#pass");
});

test("the icon opens the menu on a field that isn't focused, closes it, and ↓ opens it too", async ({
  context,
  siteUrl,
}) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);

  await clickIcon(page, "#user");
  await menuFrame(page);
  await expect(page.locator("#user")).toBeFocused();
  await clickIcon(page, "#user");
  await expect.poll(() => menuOpen(page)).toBe(false);
  await expect(page.locator("#user")).toBeFocused();

  await page.keyboard.press("ArrowDown");
  await menuFrame(page);
  await page.keyboard.press("Escape");
  await expect.poll(() => menuOpen(page)).toBe(false);
});

test("a passkey field keeps the browser's list, with our icon and no passkey icon", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/passkey-login.html`);
  await iconOn(page, "#user");
  await page.waitForTimeout(500);
  expect(await autocomplete(page, "#user")).toBe("username webauthn");
  await page.locator("#user").hover();
  await expect(page.locator("app-passkey-icon")).toHaveCount(0);

  // our icon's click never reaches the field: the token stays, and the menu doesn't offer passkeys
  await clickIcon(page, "#user");
  const menu = await menuFrame(page);
  await expect(menu.getByText(words("menu_unlock_passwords"))).toBeVisible();
  await expect(menu.getByText(words("menu_use_passkey"))).toHaveCount(0);
  expect(await autocomplete(page, "#user")).toBe("username webauthn");

  // a click in the field is the browser's (its list shows there): our menu makes way
  await page.locator("#user").click({ position: { x: 20, y: 10 } });
  await expect.poll(() => menuOpen(page)).toBe(false);
});

test("an email field keeps the browser's address list, with no address icon", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await iconOn(page, "#user");
  await page.waitForTimeout(500);
  // the newsletter field (type="email", no autocomplete of its own) and the login's email field
  expect(await autocomplete(page, "#newsletter-email")).toBeNull();
  expect(await autocomplete(page, "#user")).not.toBe("off");
  await page.locator("#user").hover();
  await expect(page.locator("app-address-icon")).toHaveCount(0);
});

test("turning minimal mode on or off takes effect on open pages", async ({ context, siteUrl }) => {
  await saveSettings(context, { minimalMode: false });
  const page = await context.newPage();
  await page.goto(`${siteUrl}/passkey-login.html`);
  await expect.poll(() => autocomplete(page, "#user")).toBe("username");
  await expect(page.locator("app-autofill-icon")).toHaveCount(0);

  await saveSettings(context, { minimalMode: true });
  await iconOn(page, "#user");
  await expect.poll(() => autocomplete(page, "#user")).toBe("username webauthn");

  await saveSettings(context, { minimalMode: false });
  await expect(page.locator("app-autofill-icon")).toHaveCount(0);
  await expect.poll(() => autocomplete(page, "#user")).toBe("username");
  await page.locator("#pass").click();
  await menuFrame(page);
});

test.describe("on fields drawn around their inputs", () => {
  /** The grey box drawing `#id` (see field-frames.html). */
  const boxOf = (id: string) => `.box:has(#${id})`;

  test("the icon is centred on the box, clear of the page's own icons, and the menu opens under the box", async ({
    context,
    siteUrl,
  }) => {
    const page = await context.newPage();
    await page.goto(`${siteUrl}/field-frames.html`);
    for (const [id, firstIcon] of [
      ["mm-user", "#mm-user-clear"],
      ["mm-pass", "#mm-pass-clear"],
    ] as const) {
      const box = await page.locator(boxOf(id)).boundingBox();
      const icon = await (await iconOn(page, `#${id}`, boxOf(id))).boundingBox();
      const pageIcon = await page.locator(firstIcon).boundingBox();
      if (!box || !icon || !pageIcon) throw new Error(`missing boxes for #${id}`);
      expect(Math.abs(icon.y + icon.height / 2 - (box.y + box.height / 2))).toBeLessThanOrEqual(1);
      expect(icon.x + icon.width).toBeLessThanOrEqual(pageIcon.x - 3);
      expect(icon.x).toBeGreaterThan(box.x + box.width / 2);
    }

    await clickIcon(page, "#mm-user", boxOf("mm-user"));
    await menuFrame(page);
    const box = await page.locator(boxOf("mm-user")).boundingBox();
    const menu = await page.locator("app-autofill-menu").boundingBox();
    if (!box || !menu) throw new Error("no menu");
    expect(Math.abs(menu.y - (box.y + box.height + 4))).toBeLessThanOrEqual(1);
  });

  test("an input that draws its own box keeps the icon on it", async ({ context, siteUrl }) => {
    const page = await context.newPage();
    await page.goto(`${siteUrl}/field-frames.html`);
    const field = await page.locator("#airbnb").boundingBox();
    const icon = await (await iconOn(page, "#airbnb")).boundingBox();
    if (!field || !icon) throw new Error("no icon");
    expect(Math.abs(icon.y + icon.height / 2 - (field.y + field.height / 2))).toBeLessThanOrEqual(0.5);
    // 1px border + 16px padding
    expect(Math.abs(field.x + field.width - (icon.x + icon.width) - 17)).toBeLessThanOrEqual(0.5);
  });

  test("no icon where something else of the page's covers the field's end", async ({ context, siteUrl }) => {
    const page = await context.newPage();
    await page.goto(`${siteUrl}/field-frames.html`);
    await iconOn(page, "#mm-user", boxOf("mm-user"));
    await page.waitForTimeout(500);
    await expect(iconOn(page, "#covered", boxOf("covered"))).rejects.toThrow("no icon");
  });
});

test("the popup's switch turns minimal mode on, and the Passkeys option off meanwhile", async ({
  context,
  siteUrl,
  popupUrl,
}) => {
  await saveSettings(context, { minimalMode: false });
  const popup = await context.newPage();
  await popup.goto(popupUrl);
  await popup.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(popup.getByRole("radio", { name: words("mode_automatic") })).toBeChecked();
  await expect(popup.getByText(words("mode_automatic_detail"))).toBeVisible();
  await expect(popup.getByRole("checkbox", { name: /^Passkeys/ })).toBeVisible();

  await popup.getByText(words("mode_minimal"), { exact: true }).click();
  await expect(popup.getByRole("radio", { name: words("mode_minimal") })).toBeChecked();
  await expect(popup.getByText(words("mode_minimal_detail"))).toBeVisible();
  await expect(popup.getByRole("checkbox", { name: /^Passkeys/ })).toBeHidden();

  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await iconOn(page, "#user");
});
