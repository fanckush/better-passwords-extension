import { words } from "../support/messages.ts";
import { choose, expect, menuFrame, test } from "./fixtures.ts";

// The Touch ID companion is replaced by a fake native host that answers as the real one does
// after the user confirmed (or cancelled) Touch ID.

test.describe("with the companion app", { tag: "@mac" }, () => {
  test.use({ companion: "ok" });

  test("the popup unlocks with Touch ID, without typing", async ({ context, popupUrl }) => {
    const popup = await context.newPage();
    await popup.goto(popupUrl);
    await expect(popup.getByText(words("popup_open_website"))).toBeVisible();
    await popup.getByRole("button", { name: words("apple_passwords") }).click();
    await expect(popup.getByLabel(words("popup_touch_id_unlock"))).toBeChecked();
  });

  test("the inline menu unlocks with Touch ID and fills", async ({ context, siteUrl }) => {
    const page = await context.newPage();
    await page.goto(`${siteUrl}/login.html`);
    await page.locator("#pass").click();
    const menu = await menuFrame(page);
    await expect(menu.getByText(words("menu_with_touch_id"))).toBeVisible();
    await choose(menu, words("menu_unlock_passwords"));
    await choose(menu, "e2e-user");
    await expect(page.locator("#pass")).toHaveValue("e2e-pass");
  });
});

test.describe("with the companion app on a Mac without Touch ID", { tag: "@mac" }, () => {
  test.use({ companion: "no-touch-id" });

  test("unlocks with the Mac's password, and never mentions Touch ID", async ({ context, siteUrl, popupUrl }) => {
    const page = await context.newPage();
    await page.goto(`${siteUrl}/login.html`);
    await page.locator("#pass").click();
    const menu = await menuFrame(page);
    await expect(menu.getByText(words("menu_with_mac_password"))).toBeVisible();
    await choose(menu, words("menu_unlock_passwords"));
    await choose(menu, "e2e-user");
    await expect(page.locator("#pass")).toHaveValue("e2e-pass");

    const popup = await context.newPage();
    await popup.goto(popupUrl);
    await popup.getByRole("button", { name: words("apple_passwords") }).click();
    await expect(popup.getByLabel(words("popup_mac_password_unlock"))).toBeChecked();
    await expect(popup.getByText("Touch ID")).toHaveCount(0);
  });
});
