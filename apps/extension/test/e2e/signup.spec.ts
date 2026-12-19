import type { Frame, Page } from "@playwright/test";
import { words } from "../support/messages.ts";
import { choose, expect, menuFrame, PAIRING_CODE, setSettings, test } from "./fixtures.ts";

/** A suggested password: hidden but for its start, shown while the eye is hovered. */
async function revealed(menu: Frame, index: number): Promise<string> {
  const detail = menu.locator(".password").nth(index);
  expect(await detail.textContent()).toMatch(/^.{3}[•-]+$/);
  // the menu resizes as it renders; hover once it has settled, as a person would
  await menu.page().waitForTimeout(500);
  await menu.locator(".reveal").nth(index).hover();
  await expect(detail).not.toContainText("•");
  return (await detail.textContent()) ?? "";
}

// These tests are about passwords: keep the email field's hints (Hide My Email, the companion app)
// out of the way, as a user who dismissed them would.
test.beforeEach(async ({ context }) => {
  await setSettings(context, { hideMyEmailHint: false, companionEmailsHint: false });
});

/** Opens the menu on the new password field and unlocks it. */
async function unlockedMenu(page: Page): Promise<Frame> {
  await page.locator("#new").click();
  const menu = await menuFrame(page);
  // still unlocked from earlier in the test: nothing to do
  if (await menu.getByText(words("menu_unlock_suggest")).isVisible()) {
    await choose(menu, words("menu_unlock_suggest"));
    await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  }
  return menu;
}

/** Unlocks, picks the strong password and returns it. */
async function fillStrongPassword(page: Page): Promise<string> {
  const menu = await unlockedMenu(page);
  const password = await revealed(menu, 0);
  await choose(menu, words("menu_strong_password"));
  await expect(page.locator("#new")).toHaveValue(password);
  return password;
}

/** Nothing gets saved, given time for a save to happen. */
async function expectNoSave(page: Page, helperSaves: () => unknown[]) {
  await page.waitForTimeout(2_000);
  expect(helperSaves()).toEqual([]);
}

/**
 * The field's menu afresh, as a person gets it: Escape closes the open one, a click asks again.
 * (Not by way of the email field: its menu, open by then or not, would cover the field below.)
 */
async function reopenMenu(page: Page, selector: string) {
  await page.locator(selector).focus();
  await page.locator(selector).press("Escape");
  await page.locator(selector).click();
}

const create = (page: Page) => page.getByRole("button", { name: "Create account" }).click();

/** Opens the sign-up page with these attributes on its new password field. */
async function signupWith(page: Page, siteUrl: string, attributes: Record<string, string>) {
  await page.goto(`${siteUrl}/signup.html`);
  await page.locator("#new").evaluate((field, attrs) => {
    for (const [name, value] of Object.entries(attrs)) field.setAttribute(name, value);
  }, attributes);
}

test("follows the first field's limits when opened on the confirmation", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await signupWith(page, siteUrl, { maxlength: "8" });
  await page.locator("#confirm").click();
  const menu = await menuFrame(page);
  if (await menu.getByText(words("menu_unlock_suggest")).isVisible()) {
    await choose(menu, words("menu_unlock_suggest"));
    await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  }
  await expect(menu.getByText(words("menu_suggested_password"), { exact: true })).toBeVisible();
  await choose(menu, words("menu_suggested_password"));
  await expect(page.locator("#new")).toHaveValue(/^.{8}$/);
  await expect(page.locator("#confirm")).toHaveValue(await page.locator("#new").inputValue());
});

test("fills a strong password at once and saves it once the sign-up goes through", async ({
  context,
  siteUrl,
  helperSaves,
}) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/signup.html?mode=spa`);
  await page.locator("#email").fill("new-user@example.com");
  const password = await fillStrongPassword(page);

  // like Safari: filled right away, nothing saved yet
  await expect(page.locator("#confirm")).toHaveValue(password);
  expect(helperSaves()).toEqual([]);
  await reopenMenu(page, "#confirm");
  await expect((await menuFrame(page)).getByText(words("menu_asked_to_save"))).toBeVisible();

  // the site moves on (here: the URL changes): saved with the form's username
  await page.locator("#email").fill("renamed@example.com");
  await create(page);
  await expect.poll(helperSaves).toEqual([{ hostname: "localhost", username: "renamed@example.com", password }]);
  await expect
    .poll(async () => {
      await reopenMenu(page, "#new");
      return (await menuFrame(page)).getByText(words("menu_strong_password_saved")).isVisible();
    })
    .toBe(true);
});

test("fills a confirmation marked current-password, and copies the password before and after", async ({
  context,
  siteUrl,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const page = await context.newPage();
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await page.goto(`${siteUrl}/signup.html`);
  // as JYSK's sign-up has it
  await page.locator("#confirm").evaluate((field) => {
    field.setAttribute("name", "passwordConfirm");
    field.setAttribute("autocomplete", "current-password");
  });
  const menu = await unlockedMenu(page);
  const password = await revealed(menu, 0);
  await menu.locator(".copy").first().click();
  await expect(menu.locator(`.copy[title="${words("copied")}"]`)).toBeVisible();
  // copied only: nothing is filled, and the menu is still there to choose from
  await expect(page.locator("#new")).toHaveValue("");
  await choose(menu, words("menu_strong_password"));
  await expect(page.locator("#new")).toHaveValue(password);
  await expect(page.locator("#confirm")).toHaveValue(password);
  await page.bringToFront();
  await page.locator("#email").focus();
  expect(await clipboard()).toBe(password);

  // filled already: its menu still copies it
  await page.evaluate(() => navigator.clipboard.writeText("something else"));
  await reopenMenu(page, "#confirm");
  const done = await menuFrame(page);
  await expect(done.getByText(words("menu_asked_to_save"))).toBeVisible();
  await page.waitForTimeout(500);
  await done.locator(".copy").click();
  await expect(done.locator(`.copy[title="${words("copied")}"]`)).toBeVisible();
  await page.locator("#email").focus();
  expect(await clipboard()).toBe(password);
});

test.describe("asks to save once the page moves on with the password", () => {
  // the rest of when it asks: test/tab-memory.test.ts, test/sent-forms.test.ts
  test("not while the browser blocks an invalid form", async ({ context, siteUrl, helperSaves }) => {
    const page = await context.newPage();
    await page.goto(`${siteUrl}/signup.html`);
    await page.locator("#email").fill("not-an-email");
    const password = await fillStrongPassword(page);
    await create(page);
    await expectNoSave(page, helperSaves);
    // fixed and sent again: saved
    await page.locator("#email").fill("fixed@example.com");
    await create(page);
    await expect.poll(helperSaves).toEqual([{ hostname: "localhost", username: "fixed@example.com", password }]);
  });
});

test.describe("when the user doesn't save", () => {
  test.use({ declineSaves: true });

  test("the password stays filled, and the field says it isn't saved", async ({ context, siteUrl, helperSaves }) => {
    const page = await context.newPage();
    await page.goto(`${siteUrl}/signup.html?mode=spa`);
    await page.locator("#email").fill("no-save@example.com");
    const password = await fillStrongPassword(page);
    await create(page);
    await expectNoSave(page, helperSaves);
    await expect(page.locator("#new")).toHaveValue(password);
    await reopenMenu(page, "#new");
    await expect((await menuFrame(page)).getByText(words("menu_asked_to_save"))).toBeVisible();
  });
});

test("typing a password of one's own closes the suggestions", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/signup.html`);
  const menu = await unlockedMenu(page);
  await expect(menu.getByText(words("menu_without_special"))).toBeVisible();
  await page.locator("#new").focus();
  await page.keyboard.type("my own password");
  await expect.poll(() => page.locator("app-autofill-menu").count()).toBe(0);
  // and it stays closed for that field
  await reopenMenu(page, "#new");
  await page.waitForTimeout(500);
  expect(await page.locator("app-autofill-menu").count()).toBe(0);
});
