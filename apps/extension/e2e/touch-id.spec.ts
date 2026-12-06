import { words } from "../test/support/messages.ts";
import { choose, expect, menuFrame, PAIRING_CODE, test } from "./fixtures.ts";

// The Touch ID companion is replaced by a fake native host that answers as the real one does
// after the user confirmed (or cancelled) Touch ID.

test.describe("with the companion app", () => {
  test.use({ companion: "ok" });

  test("the popup unlocks with Touch ID, without typing", async ({ context, popupUrl }) => {
    const popup = await context.newPage();
    await popup.goto(popupUrl);
    await expect(popup.getByText(words("popup_open_website"))).toBeVisible();
    await expect(popup.getByLabel(words("popup_touch_id_unlock"))).toBeChecked();
  });

  test("the inline menu unlocks with Touch ID and fills", async ({ context, siteUrl }) => {
    const page = await context.newPage();
    await page.goto(`${siteUrl}/login.html`);
    await page.locator("#pass").click();
    const menu = await menuFrame(page);
    await expect(menu.getByText(words("menu_touch_id_enters_code"))).toBeVisible();
    await choose(menu, words("menu_unlock_passwords"));
    await choose(menu, "e2e-user");
    await expect(page.locator("#pass")).toHaveValue("e2e-pass");
  });

  test("Touch ID shows a fresh code, in case an earlier one was closed", async ({
    context,
    popupUrl,
    siteUrl,
    codesShown,
  }) => {
    // a code asked for earlier (say, to type it) whose window the user then closed
    const page = await context.newPage();
    await page.goto(popupUrl.replace("popup.html", "companion.html"));
    await page.evaluate(() => {
      type Runtime = { runtime: { sendMessage(message: unknown): Promise<unknown> } };
      const { chrome } = globalThis as unknown as { chrome: Runtime };
      return chrome.runtime.sendMessage({ type: "request-code" });
    });
    await expect.poll(codesShown).toBe(1);

    await page.goto(`${siteUrl}/login.html`);
    await page.locator("#pass").click();
    const menu = await menuFrame(page);
    await choose(menu, words("menu_unlock_passwords"));
    await choose(menu, "e2e-user");
    expect(codesShown()).toBe(2);
  });

  test("turning Touch ID off goes back to typing the code", async ({ context, popupUrl }) => {
    const popup = await context.newPage();
    await popup.goto(popupUrl);
    await popup.getByLabel(words("popup_touch_id_unlock")).uncheck();
    await popup.getByRole("button", { name: words("lock") }).click();

    const again = await context.newPage();
    await again.goto(popupUrl);
    await expect(again.getByText(words("menu_enter_code", { computer: "Mac" }))).toBeVisible();
    await expect(again.getByRole("button", { name: words("popup_enter_code_for_me") })).toHaveCount(0);
  });
});

test.describe("when Touch ID is cancelled", () => {
  test.use({ companion: "cancelled" });

  test("the code can still be typed", async ({ context, popupUrl }) => {
    const popup = await context.newPage();
    await popup.goto(popupUrl);
    await expect(popup.getByText("Touch ID was cancelled.")).toBeVisible();
    await expect(popup.getByRole("button", { name: words("popup_enter_code_for_me") })).toBeVisible();
    await popup.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
    await expect(popup.getByText(words("popup_open_website"))).toBeVisible();
  });
});

test.describe("when the companion still needs setup", () => {
  test.use({ companion: "needs-accessibility" });

  test("the popup asks for the code and says how to finish setup", async ({ context, popupUrl }) => {
    const popup = await context.newPage();
    await popup.goto(popupUrl);
    await expect(popup.getByText(words("menu_enter_code", { computer: "Mac" }))).toBeVisible();
    await expect(popup.getByText("finish setting up the companion app")).toBeVisible();
    await popup.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
    await expect(popup.getByRole("button", { name: words("finish_setting_up") })).toBeVisible();
  });
});
