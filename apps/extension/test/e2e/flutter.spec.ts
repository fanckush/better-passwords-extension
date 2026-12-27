import type { Page } from "@playwright/test";
import { words } from "../support/messages.ts";
import { choose, expect, menuFrame, PAIRING_CODE, test } from "./fixtures.ts";

// Flutter puts its form away once it loses focus, as it does to our menu (see autofill/flutter.ts)
const putAway = (page: Page) => page.locator("form").evaluate((form) => (form as HTMLElement).style.left === "-9999px");

for (const field of ["username", "password"]) {
  test(`fills a Flutter sign-in from its ${field}`, async ({ context, siteUrl }) => {
    const page = await context.newPage();
    await page.goto(`${siteUrl}/flutter.html`);
    await page.locator(`#use-${field}`).click();
    const menu = await menuFrame(page);
    await choose(menu, words("menu_unlock_passwords"));
    await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
    await choose(menu, "e2e-user");
    await expect(page.locator("#held")).toHaveText("e2e-user / e2e-pass");
    // the menu is gone, and focus with it: Flutter hears that now
    await expect.poll(() => putAway(page)).toBe(true);
  });
}

test("tells a Flutter sign-in when focus goes elsewhere than the menu", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/flutter.html`);
  await page.locator("#use-username").click();
  await menuFrame(page);
  expect(await putAway(page)).toBe(false);
  await page.locator("#elsewhere").click();
  await expect.poll(() => putAway(page)).toBe(true);
});
