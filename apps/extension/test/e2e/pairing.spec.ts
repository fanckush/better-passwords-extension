import { words } from "../support/messages.ts";
import { expect, PAIRING_CODE, test } from "./fixtures.ts";

test("pairs with the helper over native messaging and keeps the session", { tag: "@mac" }, async ({
  context,
  popupUrl,
}) => {
  const popup = await context.newPage();
  await popup.goto(popupUrl);

  // opening the popup asks the helper for a code straight away
  const code = popup.getByRole("textbox", { name: words("verification_code_field") });
  await expect(popup.getByText(words("menu_enter_code", { computer: "Mac" }))).toBeVisible();
  await code.fill(PAIRING_CODE);

  // unlocked: the popup itself is not a website, so it explains what to do
  await expect(popup.getByText(words("popup_open_website"))).toBeVisible();

  // without the Mac app, Touch ID is offered as getting it
  await popup.getByRole("button", { name: words("apple_passwords") }).click();
  await expect(popup.getByRole("button", { name: words("get_companion_app") })).toBeVisible();

  // reopening must reuse the session instead of asking for a new code
  await popup.reload();
  await expect(popup.getByText(words("popup_open_website"))).toBeVisible();
});

test("the popup opens the Passwords app", async ({ context, popupUrl, passwordsAppLaunches }) => {
  const popup = await context.newPage();
  await popup.goto(popupUrl);
  await popup.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(popup.getByText(words("popup_open_website"))).toBeVisible();
  await popup.getByRole("button", { name: words("apple_passwords") }).click();
  await popup.getByRole("button", { name: words("open_account", { account: words("apple_passwords") }) }).click();
  // the popup's own tab is not a website, so no search is passed
  await expect.poll(passwordsAppLaunches).toEqual([""]);
});
