import { EXTENSION_ID, REPO_URL, SETUP_PREVIEW_COMMAND } from "../src/config.ts";
import { words } from "../test/support/messages.ts";
import { choose, expect, menuFrame, PAIRING_CODE, test } from "./fixtures.ts";

// A browser the setup script hasn't run for yet. The extension welcomes the user, says what to
// do, and notices by itself once it's done (`runSetup` registers the helper, as the script does).

test.use({ setUp: false });

const setupUrl = `chrome-extension://${EXTENSION_ID}/setup.html`;

test("the popup welcomes, notices the setup, and moves on to the code", async ({ context, popupUrl, runSetup }) => {
  const popup = await context.newPage();
  await popup.goto(popupUrl);
  await expect(popup.getByRole("heading", { name: words("welcome") })).toBeVisible();
  // "not set up" is the normal first state, not an error
  await expect(popup.getByText(/native messaging host/i)).toHaveCount(0);
  await popup.getByRole("button", { name: /^Apple Passwords/ }).click();

  // first, how it connects, before the app or the command is asked for
  await expect(popup.getByRole("heading", { name: words("setup_how_it_connects") })).toBeVisible();
  await expect(popup.getByRole("link", { name: words("download_mac_app") })).toHaveCount(0);
  await popup.getByRole("button", { name: words("continue") }).click();
  await expect(popup.getByRole("heading", { name: words("setup_set_up") })).toBeVisible();

  // one route at a time: the Terminal one replaces the app's
  await popup.getByRole("button", { name: words("setup_rather_not_install") }).click();
  await expect(popup.getByRole("link", { name: words("download_mac_app") })).toHaveCount(0);
  await expect(popup.getByText(words("setup_waiting"))).toBeHidden();
  // the preview copies the dry run, and isn't taken for starting the setup
  // (the clipboard is stubbed: extension origins can't be granted clipboard access)
  await popup.evaluate(() => {
    const copied = window as unknown as { copied?: string };
    navigator.clipboard.writeText = async (text: string) => {
      copied.copied = text;
    };
  });
  await popup.getByRole("button", { name: words("setup_preview") }).click();
  await expect(popup.getByRole("button", { name: /only lists what it would change/ })).toBeVisible();
  expect(await popup.evaluate(() => (window as unknown as { copied?: string }).copied)).toBe(SETUP_PREVIEW_COMMAND);
  await expect(popup.getByText(words("setup_waiting"))).toBeHidden();
  await popup.getByRole("button", { name: words("setup_copy_terminal") }).click();
  await expect(popup.getByText(words("setup_waiting"))).toBeVisible();

  runSetup();
  await expect(popup.getByRole("heading", { name: words("setup_connected") })).toBeVisible();
  await popup.getByRole("button", { name: words("continue") }).click();
  await popup.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(popup.getByText("You're all set.")).toBeVisible();
});

test("a popup reopened after setup says it worked, once", async ({ context, popupUrl, runSetup }) => {
  const popup = await context.newPage();
  await popup.goto(popupUrl);
  await popup.getByRole("button", { name: /^Apple Passwords/ }).click();
  await popup.getByRole("button", { name: words("continue") }).click();
  await popup.getByRole("button", { name: words("setup_rather_not_install") }).click();
  await popup.getByRole("button", { name: words("setup_copy_terminal") }).click();
  // the popup closes while the user is in Terminal
  await popup.close();

  // reopened before it's done: still waiting, without the explanation again
  const waiting = await context.newPage();
  await waiting.goto(popupUrl);
  await expect(waiting.getByText(words("setup_waiting"))).toBeVisible();
  await expect(waiting.getByRole("heading", { name: words("setup_how_it_connects") })).toHaveCount(0);
  // and never a dead end: Back leads to the choice, which a reopened popup then keeps
  await waiting.getByRole("button", { name: words("back"), exact: true }).click();
  await expect(waiting.getByText(words("which_password_manager"))).toBeVisible();
  await waiting.reload();
  await expect(waiting.getByText(words("which_password_manager"))).toBeVisible();
  await waiting.close();
  runSetup();

  const again = await context.newPage();
  await again.goto(popupUrl);
  await expect(again.getByRole("heading", { name: words("setup_connected") })).toBeVisible();
  await expect(async () => {
    await again.reload();
    await expect(again.getByText(words("menu_enter_code", { computer: "Mac" }))).toBeVisible({ timeout: 1_000 });
  }).toPass();
});

test("the inline menu offers the setup on login fields", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await page.locator("#pass").click();
  const menu = await menuFrame(page);
  const opened = context.waitForEvent("page", { predicate: (p) => p.url() === setupUrl });
  await choose(menu, words("menu_set_up"));
  const setup = await opened;
  await expect(setup.getByRole("heading", { name: words("welcome") })).toBeVisible();
});

test("the setup page follows along until unlocked", async ({ context, popupUrl, runSetup }) => {
  const setup = await context.newPage();
  await setup.goto(setupUrl);
  await expect(setup.getByRole("heading", { name: words("welcome") })).toBeVisible();

  runSetup();
  await expect(setup.getByRole("heading", { name: words("setup_connected") })).toBeVisible();

  // nothing starts by itself: unlocking (and macOS's code window) waits for the button
  // the toolbar popup can't be reached from a test: the background's call to open it does nothing,
  // and the popup is opened as a page below, as if by that call
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  await worker.evaluate(() => {
    const { chrome } = globalThis as unknown as { chrome: { action: { openPopup: () => Promise<void> } } };
    chrome.action.openPopup = async () => {};
  });
  await setup.getByRole("button", { name: words("setup_unlock_now") }).click();
  // the code is typed in the popup, clear of macOS's window, which shows just that this once
  const popup = await context.newPage();
  await popup.goto(popupUrl);
  await expect(popup.getByRole("textbox", { name: words("verification_code_field") })).toBeVisible();
  await expect(popup.getByText(words("popup_suggestions"), { exact: true })).toHaveCount(0);
  await expect(popup.getByRole("radio", { name: /Automatic/ })).toHaveCount(0);
  await popup.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);

  // the first password manager set up: how suggestions appear, automatic unless the user says so
  await expect(setup.getByRole("heading", { name: words("setup_modes_title") })).toBeVisible();
  await expect(setup.getByText("Apple Passwords is ready.")).toBeVisible();
  await expect(setup.getByRole("radio", { name: /^Automatic/ })).toBeChecked();
  await setup.getByText(words("mode_minimal"), { exact: true }).click();
  await expect(setup.getByRole("radio", { name: /^Minimal/ })).toBeChecked();
  await setup.getByRole("button", { name: words("continue") }).click();

  // opened again, the popup is its usual self
  const again = await context.newPage();
  await again.goto(popupUrl);
  await expect(again.getByText(words("popup_open_website"))).toBeVisible();

  await expect(setup.getByRole("heading", { name: words("setup_password_managers") })).toBeVisible();
  await expect(setup.getByText("Click the icon in a login field on any website")).toBeVisible();
});

test("a fresh install opens the setup page", async ({ context }) => {
  const setup =
    context.pages().find((p) => p.url() === setupUrl) ??
    (await context.waitForEvent("page", { predicate: (p) => p.url() === setupUrl }));
  await expect(setup.getByRole("heading", { name: words("welcome") })).toBeVisible();
});

test.describe("when this browser is set up already", () => {
  test.use({ setUp: true });

  test("installing opens nothing", async ({ context, popupUrl }) => {
    const popup = await context.newPage();
    await popup.goto(popupUrl);
    await expect(popup.getByText(words("menu_enter_code", { computer: "Mac" }))).toBeVisible();
    expect(context.pages().map((p) => p.url())).not.toContain(setupUrl);
  });
});

test("the setup is offered on a login form's email field too", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  // like many sites: an email field that isn't marked as the username, next to a password field
  await page.locator("#user").evaluate((el: HTMLInputElement) => {
    el.autocomplete = "email";
  });
  await page.locator("#user").click();
  const menu = await menuFrame(page);
  await expect(menu.getByText(words("menu_set_up"))).toBeVisible();
});

test("the welcome links to a bug form filled in with this browser's details", async ({ context, popupUrl }) => {
  const popup = await context.newPage();
  await popup.goto(popupUrl);
  const github = popup.getByRole("link", { name: words("report_github") });
  await expect(github).toHaveAttribute("href", new RegExp(`^${REPO_URL}/issues/new\\?template=bug\\.yml&version=`));
  // Chromium reads its own name and version from the client hints
  await expect(github).toHaveAttribute("href", /&browser=/);
});

test.describe("with the companion app's Touch ID", () => {
  test.use({ companion: "ok" });

  test("the setup page unlocks after Touch ID, with nothing to type", async ({ context, runSetup }) => {
    const setup = await context.newPage();
    await setup.goto(setupUrl);
    runSetup();
    await expect(setup.getByRole("heading", { name: words("setup_connected") })).toBeVisible();
    await setup.getByRole("button", { name: words("unlock_with_touch_id") }).click();
    await expect(setup.getByRole("heading", { name: words("setup_modes_title") })).toBeVisible();
  });
});

test.describe("when Touch ID is cancelled on the setup page", () => {
  test.use({ companion: "cancelled" });

  test("the button turns to typing the code", async ({ context, runSetup }) => {
    const setup = await context.newPage();
    await setup.goto(setupUrl);
    runSetup();
    await setup.getByRole("button", { name: words("unlock_with_touch_id") }).click();
    await expect(setup.getByRole("button", { name: words("setup_type_code") })).toBeVisible();
    await expect(setup.getByRole("heading", { name: words("setup_connected") })).toBeVisible();
  });
});
