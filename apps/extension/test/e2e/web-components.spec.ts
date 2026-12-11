import { words } from "../support/messages.ts";
import { choose, expect, menuFrame, PAIRING_CODE, test } from "./fixtures.ts";

// A sign-in built from web components (pages/components.html): each field lives in its component's
// shadow root, as on Reddit's sign-in and identity.chrome.dev. Playwright's locators see into them.

test("fills a sign-in whose fields are inside web components", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/components.html`);
  await page.locator("#pass input").click();
  const menu = await menuFrame(page);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);

  await choose(menu, "e2e-user");
  await expect(page.locator("#user input")).toHaveValue("e2e-user");
  await expect(page.locator("#pass input")).toHaveValue("e2e-pass");
  // the components heard it, as they hear typing: the page reads its values from them
  expect(await page.locator("#user").evaluate((el) => (el as HTMLInputElement).value)).toBe("e2e-user");
  expect(await page.locator("#pass").evaluate((el) => (el as HTMLInputElement).value)).toBe("e2e-pass");
});

test("saves a login sent from web components", async ({ context, siteUrl, helperSaves }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/components.html`);
  await page.locator("#pass input").click();
  const menu = await menuFrame(page);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(menu.getByText(words("open_account", { account: words("apple_passwords") }))).toBeVisible();
  await page.locator("#user input").fill("new@example.com");
  await page.locator("#pass input").fill("typed-pass-1");
  await page.locator("#pass input").press("Escape");

  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Welcome!")).toBeVisible();
  await expect
    .poll(helperSaves)
    .toEqual([{ hostname: "localhost", username: "new@example.com", password: "typed-pass-1" }]);
});
