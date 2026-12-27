import type { BrowserContext, Page } from "@playwright/test";
import { FakeBitwarden, type FakeCard } from "../../../../packages/fake-bitwarden/src/index.ts";
import { totp } from "../../../../packages/otp/src/totp.ts";
import { EXTENSION_ID } from "../../src/config.ts";
import { words } from "../support/messages.ts";
import { choose, expect, extensionPage, menuFrame, PAIRING_CODE, test } from "./fixtures.ts";

// Bitwarden as a second password manager, against a fake of its servers (packages/fake-bitwarden):
// the extension's requests to bitwarden.com are answered by it. Apple Passwords isn't set up here.

const SECRET = "JBSWY3DPEHPK3PXP";
const setupUrl = `chrome-extension://${EXTENSION_ID}/setup.html`;

test.use({ setUp: false });

/** Answers the extension's requests to Bitwarden's servers (or `url`, a self-hosted one) with `server`. */
async function routeBitwarden(context: BrowserContext, server: FakeBitwarden, url?: string) {
  const pattern = url ? `${url}/**` : /^https:\/\/(identity|api)\.bitwarden\.com\//;
  await context.route(pattern, async (route) => {
    const request = route.request();
    const body = request.method() === "GET" ? null : request.postDataBuffer();
    const answer = await server.handle(
      new Request(request.url(), {
        method: request.method(),
        headers: request.headers(),
        ...(body ? { body: new Uint8Array(body) } : {}),
      }),
    );
    await route.fulfill({
      status: answer.status,
      headers: Object.fromEntries(answer.headers),
      body: Buffer.from(await answer.arrayBuffer()),
    });
  });
}

/** A fake Bitwarden with a login for the test site, and `more` logins. */
async function fakeBitwarden(
  context: BrowserContext,
  siteUrl: string,
  twoFactor = false,
  more: { username: string; password: string }[] = [],
) {
  const server = await FakeBitwarden.create({
    ...(twoFactor ? { twoFactorSecret: SECRET } : {}),
    logins: [
      { name: "Test site", username: "bw-alice", password: "bw-pass", uris: [siteUrl] },
      ...more.map((login) => ({ name: "Test site", ...login, uris: [siteUrl] })),
    ],
  });
  await routeBitwarden(context, server);
  return server;
}

/** Sends a request as the popup does. */
/** After signing in on a Mac: unlock with the master password (Touch ID is offered first). */
async function chooseMasterPassword(setup: Page) {
  await expect(setup.getByRole("heading", { name: words("bw_unlock_title") })).toBeVisible();
  await setup.getByText(words("bw_unlock_master_password"), { exact: true }).click();
  await setup.getByRole("button", { name: words("continue") }).click();
}

async function signedIn(context: BrowserContext, siteUrl: string, more: { username: string; password: string }[] = []) {
  const server = await fakeBitwarden(context, siteUrl, false, more);
  const { send } = await extensionPage(context);
  const step = await send({ type: "bitwarden-sign-in", server: "us", email: server.email, password: server.password });
  expect(step).toMatchObject({ status: "signed-in" });
  return { server, send, account: (step as { account: string }).account };
}

async function fillFromMenu(page: Page, username: string) {
  await page.locator("#pass").click();
  await choose(await menuFrame(page), username);
}

test("signs in on the setup page, with a two-step code, and fills from the inline menu", { tag: "@mac" }, async ({
  context,
  siteUrl,
}) => {
  const server = await fakeBitwarden(context, siteUrl, true);
  const setup = await context.newPage();
  await setup.goto(setupUrl);
  await setup.getByRole("button", { name: /^Bitwarden/ }).click();
  await setup.getByLabel(words("bw_email")).fill(server.email);
  await setup.getByLabel(words("master_password"), { exact: true }).fill(server.password);
  // the eye shows what's typed, and hides it again
  await setup.getByRole("button", { name: words("show_password") }).click();
  await expect(setup.getByLabel(words("master_password"), { exact: true })).toHaveAttribute("type", "text");
  await setup.getByRole("button", { name: words("hide_password") }).click();
  await expect(setup.getByLabel(words("master_password"), { exact: true })).toHaveAttribute("type", "password");
  await setup.getByRole("button", { name: words("sign_in") }).click();
  await expect(setup.getByRole("heading", { name: words("bw_enter_code") })).toBeVisible();
  await setup.getByRole("textbox", { name: words("verification_code_field") }).fill(await totp(SECRET, Date.now()));
  await chooseMasterPassword(setup);
  await expect(setup.getByRole("heading", { name: words("setup_modes_title") })).toBeVisible();
  await setup.getByRole("button", { name: words("continue") }).click();
  await setup.getByRole("button", { name: words("not_now") }).click();
  await expect(setup.getByRole("heading", { name: words("setup_password_managers") })).toBeVisible();
  await expect(setup.getByText("Bitwarden is ready.")).toBeVisible();
  await expect(setup.getByText(server.email)).toBeVisible();

  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await fillFromMenu(page, "bw-alice");
  await expect(page.locator("#user")).toHaveValue("bw-alice");
  await expect(page.locator("#pass")).toHaveValue("bw-pass");
});

test("refuses a wrong master password", async ({ context, siteUrl }) => {
  const server = await fakeBitwarden(context, siteUrl);
  const setup = await context.newPage();
  await setup.goto(`${setupUrl}#bitwarden`);
  await setup.getByLabel(words("bw_email")).fill(server.email);
  await setup.getByLabel(words("master_password"), { exact: true }).fill("not it");
  await setup.getByRole("button", { name: words("sign_in") }).click();
  await expect(setup.getByText(words("bw_error_wrong_password"))).toBeVisible();
});

test("signs in to a self-hosted server, and again there once signed out", { tag: "@mac" }, async ({
  context,
  siteUrl,
}) => {
  const url = "https://vault.example.test";
  const server = await FakeBitwarden.create({
    url,
    logins: [{ name: "Test site", username: "bw-alice", password: "bw-pass", uris: [siteUrl] }],
  });
  await routeBitwarden(context, server, url);
  const setup = await context.newPage();
  await setup.goto(`${setupUrl}#bitwarden`);
  await expect(setup.getByLabel(words("bw_server_address"))).toBeHidden();
  await setup.locator("select[name=server]").selectOption("self-hosted");
  await setup.getByLabel(words("bw_server_address")).fill("vault.example.test/");
  await setup.getByLabel(words("bw_email")).fill(server.email);
  await setup.getByLabel(words("master_password"), { exact: true }).fill(server.password);
  await setup.getByRole("button", { name: words("sign_in") }).click();
  await chooseMasterPassword(setup);
  await expect(setup.getByText("Bitwarden is ready.")).toBeVisible();
  await setup.getByRole("button", { name: words("continue") }).click();
  await setup.getByRole("button", { name: words("not_now") }).click();
  await expect(setup.getByRole("heading", { name: words("setup_password_managers") })).toBeVisible();
  expect(server.requests).toContain("POST /identity/connect/token");

  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await fillFromMenu(page, "bw-alice");
  await expect(page.locator("#pass")).toHaveValue("bw-pass");

  // signed out by the server (noticed on the sync after unlocking): signing in again goes back to it
  const { send } = await extensionPage(context);
  const status = (await send({ type: "get-status" })) as { accounts: { id: string; provider: string }[] };
  const account = status.accounts.find((a) => a.provider === "bitwarden")?.id;
  server.revoked = true;
  await send({ type: "lock", account });
  await send({ type: "unlock-with-password", account, password: server.password });
  await setup.goto(`${setupUrl}#accounts`);
  await expect.poll(() => setup.reload().then(() => setup.getByText(/Signed out/).count())).toBe(1);
  await setup.getByRole("button", { name: words("sign_in") }).click();
  await expect(setup.getByRole("heading", { name: words("bw_sign_in_again") })).toBeVisible();
  await expect(setup.locator("select[name=server]")).toHaveValue("self-hosted");
  await expect(setup.getByLabel(words("bw_server_address"))).toHaveValue(url);
});

test("asks on the page before saving a new login to Bitwarden", async ({ context, siteUrl }) => {
  const { server } = await signedIn(context, siteUrl);
  const page = await context.newPage();
  await page.goto(`${siteUrl}/signin.html`);
  await page.locator("#user").fill("bw-new@example.com");
  await page.locator("#pass").fill("typed-pass");
  await page.locator("#pass").press("Escape");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Welcome!")).toBeVisible();

  const card = await expect
    .poll(() => page.frames().find((f) => f.url().includes("/save.html")) ?? null)
    .not.toBeNull()
    .then(() => page.frames().find((f) => f.url().includes("/save.html")));
  if (!card) throw new Error("no card");
  await expect(card.getByText(words("save_password_title", { account: "Bitwarden" }))).toBeVisible();
  await expect(card.getByText("bw-new@example.com")).toBeVisible();
  await expect(card.getByText("localhost", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: words("save") }).click();
  await expect(card.getByText(words("save_saved"))).toBeVisible();
  await expect.poll(() => server.ciphers.length).toBe(2);
});

test("keeps asking on the page a sign-in redirects to after the card showed (#73)", async ({ context, siteUrl }) => {
  const { server } = await signedIn(context, siteUrl);
  const page = await context.newPage();
  await page.goto(`${siteUrl}/signin.html?mode=redirect`);
  await page.locator("#user").fill("bw-new@example.com");
  await page.locator("#pass").fill("typed-pass");
  await page.locator("#pass").press("Escape");
  await page.getByRole("button", { name: "Sign in" }).click();
  // the in-between page leaves as soon as the card shows on it
  await page.waitForURL(/welcome\.html$/);
  await expect(page.getByText("Welcome!")).toBeVisible();

  const card = await expect
    .poll(() => page.frames().find((f) => f.url().includes("/save.html")) ?? null)
    .not.toBeNull()
    .then(() => page.frames().find((f) => f.url().includes("/save.html")));
  if (!card) throw new Error("no card");
  await expect(card.getByText(words("save_password_title", { account: "Bitwarden" }))).toBeVisible();
  await card.getByRole("button", { name: words("save") }).click();
  await expect(card.getByText(words("save_saved"))).toBeVisible();
  await expect.poll(() => server.ciphers.length).toBe(2);
});

test("asks before saving from inside the page's modal dialog, where it can be clicked", async ({
  context,
  siteUrl,
}) => {
  const { server } = await signedIn(context, siteUrl);
  const page = await context.newPage();
  // signing in replaces the form with a welcome message in the same dialog, which stays open
  await page.goto(`${siteUrl}/top-layer.html?in=dialog`);
  await page.locator("#user").fill("bw-new@example.com");
  await page.locator("#pass").fill("typed-pass");
  // Enter: the menu may cover the button, and Escape with no menu showing would close the dialog
  await page.locator("#pass").press("Enter");
  await expect(page.getByText("Welcome!")).toBeVisible();

  const card = await expect
    .poll(() => page.frames().find((f) => f.url().includes("/save.html")) ?? null)
    .not.toBeNull()
    .then(() => page.frames().find((f) => f.url().includes("/save.html")));
  if (!card) throw new Error("no card");
  await expect(card.getByText(words("save_password_title", { account: "Bitwarden" }))).toBeVisible();
  await card.getByRole("button", { name: words("save") }).click();
  await expect(card.getByText(words("save_saved"))).toBeVisible();
  await expect.poll(() => server.ciphers.length).toBe(2);
});

test("unlocks from the inline menu in the popup, never in the menu", async ({ context, siteUrl, popupUrl }) => {
  const { server, send, account } = await signedIn(context, siteUrl);
  await send({ type: "lock", account });
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await page.locator("#pass").click();
  const menu = await menuFrame(page);
  await expect(menu.getByText(`Bitwarden · ${server.email}`)).toBeVisible();
  await expect(menu.getByLabel(words("master_password"), { exact: true })).toHaveCount(0);

  // Chromium opens the toolbar popup for it, which Playwright can't see: the popup opened just
  // after asks what it's for, as that one does, and goes to the account's master password
  await choose(menu, words("menu_unlock_passwords"));
  const popup = await context.newPage();
  await popup.goto(popupUrl);
  await expect(popup.getByText(words("unlock_account", { account: "Bitwarden" }))).toBeVisible();
  await popup.getByLabel(words("master_password"), { exact: true }).fill("not it");
  await popup.getByRole("button", { name: words("unlock"), exact: true }).click();
  await expect(popup.getByText(words("error_wrong_master_password"))).toBeVisible();
  await popup.getByLabel(words("master_password"), { exact: true }).fill(server.password);
  await popup.getByRole("button", { name: words("unlock"), exact: true }).click();
  await expect(popup.getByText(words("popup_open_website"))).toBeVisible();

  await page.bringToFront();
  await page.reload();
  await fillFromMenu(page, "bw-alice");
  await expect(page.locator("#pass")).toHaveValue("bw-pass");
});

test("opens the web vault from the account in the popup", async ({ context, siteUrl, popupUrl }) => {
  await signedIn(context, siteUrl);
  await context.route("https://vault.bitwarden.com/**", (route) => route.fulfill({ body: "vault" }));
  const popup = await context.newPage();
  await popup.goto(popupUrl);
  const opened = context.waitForEvent("page");
  await popup.getByRole("button", { name: "Bitwarden" }).click();
  await popup.getByRole("button", { name: words("open_account", { account: "Bitwarden" }) }).click();
  // the popup's own tab is no website: the vault, with nothing searched for
  await expect.poll(async () => (await opened).url()).toBe("https://vault.bitwarden.com/#/vault");
});

test.describe("with the companion app", { tag: "@mac" }, () => {
  test.use({ companion: "ok" });

  /** The account's Touch ID setting, saved once the companion app has kept its key. */
  const touchIdSetting =
    (send: (message: Record<string, unknown>) => Promise<unknown>, account: string) => async () => {
      const accounts = (await send({ type: "list-accounts" })) as { id: string; settings: { touchId: boolean } }[];
      return accounts.find((a) => a.id === account)?.settings.touchId;
    };

  test("unlocks with Touch ID once turned on, in the popup and the inline menu", async ({
    context,
    siteUrl,
    popupUrl,
  }) => {
    const { send, account } = await signedIn(context, siteUrl);
    const popup = await context.newPage();
    await popup.goto(popupUrl);
    await popup.locator(`.dock-tile[data-account="${account}"]`).click();
    const touchId = popup.getByLabel(words("popup_touch_id_unlock"));
    await expect(touchId).not.toBeChecked();
    await touchId.check();
    await expect.poll(touchIdSetting(send, account)).toBe(true);

    // the popup tries Touch ID as it opens
    await send({ type: "lock", account });
    const again = await context.newPage();
    await again.goto(popupUrl);
    await expect(again.getByText(words("popup_open_website"))).toBeVisible();

    // the inline menu unlocks right there: no password is typed in it
    await send({ type: "lock", account });
    const page = await context.newPage();
    await page.goto(`${siteUrl}/login.html`);
    await page.locator("#pass").click();
    const menu = await menuFrame(page);
    await expect(menu.getByText(words("menu_with_touch_id"))).toBeVisible();
    await choose(menu, words("menu_unlock_passwords"));
    await fillFromMenu(page, "bw-alice");
    await expect(page.locator("#pass")).toHaveValue("bw-pass");
  });
});

test.describe("with the companion app on a Mac without Touch ID", { tag: "@mac" }, () => {
  test.use({ companion: "no-touch-id" });

  test("unlocks with the Mac's password once allowed", async ({ context, siteUrl, popupUrl }) => {
    const { send, account } = await signedIn(context, siteUrl);
    const popup = await context.newPage();
    await popup.goto(popupUrl);
    await popup.locator(`.dock-tile[data-account="${account}"]`).click();
    await expect(popup.getByText(words("mac_password_warning"))).toBeVisible();
    await popup.getByLabel(words("popup_mac_password_unlock")).check();
    await expect
      .poll(async () => {
        const accounts = (await send({ type: "list-accounts" })) as {
          id: string;
          settings: { macPassword: boolean };
        }[];
        return accounts.find((a) => a.id === account)?.settings.macPassword;
      })
      .toBe(true);

    await send({ type: "lock", account });
    const page = await context.newPage();
    await page.goto(`${siteUrl}/login.html`);
    await page.locator("#pass").click();
    const menu = await menuFrame(page);
    await expect(menu.getByText(words("menu_with_mac_password"))).toBeVisible();
    await choose(menu, words("menu_unlock_passwords"));
    await fillFromMenu(page, "bw-alice");
    await expect(page.locator("#pass")).toHaveValue("bw-pass");
  });
});

test.describe("next to Apple Passwords", () => {
  test.use({ setUp: true });

  test("removes an account while it's locked", async ({ context }) => {
    const setup = await context.newPage();
    await setup.goto(`${setupUrl}#accounts`);
    await setup
      .getByRole("button", { name: words("setup_remove_account", { account: words("apple_passwords") }) })
      .click();
    await setup.getByRole("button", { name: words("remove"), exact: true }).click();
    // nothing left: which password manager, again
    await expect(setup.getByText(words("which_password_manager"))).toBeVisible();
  });

  test("drops a locked account's logins from an open menu, and an open popup notices", async ({
    context,
    siteUrl,
    popupUrl,
  }) => {
    const { send } = await signedIn(context, siteUrl);
    const page = await context.newPage();
    await page.goto(`${siteUrl}/login.html`);
    await page.locator("#pass").click();
    const menu = await menuFrame(page);
    await choose(menu, words("unlock_account", { account: words("apple_passwords") }));
    await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
    await expect(menu.getByText("e2e-user")).toBeVisible();
    const popup = await context.newPage();
    await popup.goto(popupUrl);
    const tile = popup.locator('.dock-tile[data-account="apple"]');
    await expect(tile).toHaveAccessibleName(words("apple_passwords"));

    // locked from somewhere else, with one account still unlocked
    await send({ type: "lock", account: "apple" });
    await expect(menu.getByText("e2e-user")).toHaveCount(0);
    await expect(menu.getByText("bw-alice")).toBeVisible();
    await expect(tile).toHaveAccessibleName(`${words("apple_passwords")} · ${words("locked")}`);
  });

  test("lists logins in the user's order, and saves new ones to the first unless told otherwise", async ({
    context,
    siteUrl,
    popupUrl,
  }) => {
    const { send } = await signedIn(context, siteUrl);
    const page = await context.newPage();
    await page.goto(`${siteUrl}/login.html`);
    await page.locator("#pass").click();
    let menu = await menuFrame(page);
    await choose(menu, words("unlock_account", { account: words("apple_passwords") }));
    await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
    // Apple Passwords was set up first
    await expect(menu.getByRole("option").first()).toHaveAccessibleName(/Apple Passwords e2e-user/);

    const setup = await context.newPage();
    await setup.goto(`${setupUrl}#accounts`);
    const order = async () => ((await send({ type: "list-accounts" })) as { id: string }[]).map((a) => a.id);
    const saveTo = async () => ((await send({ type: "get-settings" })) as { saveNewLoginsTo: string }).saveNewLoginsTo;
    const saveToSelect = setup.getByLabel(words("save_new_logins_to"));
    await expect(saveToSelect).toHaveValue("apple");

    // Bitwarden up a step, with the keyboard: its logins first, and new ones go there
    const bitwardenHandle = setup.getByRole("button", { name: /^Move Bitwarden/ });
    await bitwardenHandle.focus();
    await bitwardenHandle.press("ArrowUp");
    await expect(setup.getByRole("status")).toHaveText(/Bitwarden .*, 1 of 2/);
    await expect(bitwardenHandle).toBeFocused();
    await expect.poll(order).toEqual([expect.not.stringMatching(/^apple$/), "apple"]);
    await expect(saveToSelect).not.toHaveValue("apple");
    await page.reload();
    await page.locator("#pass").click();
    menu = await menuFrame(page);
    await expect(menu.getByRole("option").first()).toHaveAccessibleName(/Bitwarden bw-alice/);

    // picked by hand: it stays, whatever the order, here and in the popup
    await saveToSelect.selectOption("apple");
    await expect.poll(saveTo).toBe("apple");

    // dragged back down, then up again: the pick stays
    for (const by of [80, -80]) {
      const box = await bitwardenHandle.boundingBox();
      if (!box) throw new Error("no handle");
      await setup.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await setup.mouse.down();
      await setup.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + by / 2, { steps: 5 });
      await setup.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + by, { steps: 5 });
      await setup.mouse.up();
      if (by > 0) await expect.poll(order).toEqual(["apple", expect.not.stringMatching(/^apple$/)]);
    }
    await expect.poll(order).toEqual([expect.not.stringMatching(/^apple$/), "apple"]);
    await expect(saveToSelect).toHaveValue("apple");

    const popup = await context.newPage();
    await popup.goto(popupUrl);
    await popup.getByRole("button", { name: words("popup_settings") }).click();
    await expect(popup.getByLabel(words("save_new_logins_to"))).toHaveValue("apple");
  });

  test("says which manager each login is from, and unlocks the other from the menu", async ({ context, siteUrl }) => {
    await signedIn(context, siteUrl);
    const page = await context.newPage();
    await page.goto(`${siteUrl}/login.html`);
    await page.locator("#pass").click();
    const menu = await menuFrame(page);
    // Apple is still locked: Bitwarden's login, and a way to unlock Apple's
    await expect(menu.getByText("bw-alice")).toBeVisible();
    await choose(menu, words("unlock_account", { account: words("apple_passwords") }));
    await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
    await expect(menu.getByText("e2e-user")).toBeVisible();
    await expect(menu.getByRole("option", { name: /Apple Passwords e2e-user/ })).toBeVisible();
    await expect(menu.getByRole("option", { name: /Bitwarden bw-alice/ })).toBeVisible();
    await expect(menu.getByText(words("unlock_account", { account: words("apple_passwords") }))).toHaveCount(0);
    // each manager opens at the site, named
    await expect(
      menu.getByRole("option", { name: words("open_account", { account: words("apple_passwords") }) }),
    ).toBeVisible();
    await expect(menu.getByRole("option", { name: words("open_account", { account: "Bitwarden" }) })).toBeVisible();
  });
});

/** Signed in (from an extension page) to a fake Bitwarden whose vault has `cards`. */
async function signedInWithCards(context: BrowserContext, cards: FakeCard[]) {
  const server = await FakeBitwarden.create({ cards });
  await routeBitwarden(context, server);
  const { send } = await extensionPage(context);
  const step = await send({ type: "bitwarden-sign-in", server: "us", email: server.email, password: server.password });
  expect(step).toMatchObject({ status: "signed-in" });
  return { server, send };
}

const TRAVEL: FakeCard = {
  name: "Travel",
  holder: "Ada Lovelace",
  brand: "Visa",
  number: "4111111111111111",
  expMonth: "8",
  expYear: "2029",
  code: "123",
};

const menuOpen = (page: Page) => page.frames().some((f) => f.url().includes("/menu.html#") && !f.isDetached());

test("fills a saved card into a payment form, and leaves other forms alone", async ({ context, siteUrl }) => {
  await signedInWithCards(context, [TRAVEL]);
  const page = await context.newPage();
  await page.goto(`${siteUrl}/checkout.html`);
  await page.locator("#number").click();
  const menu = await menuFrame(page);
  await expect(menu.getByText("Visa •••• 1111 · 08/29")).toBeVisible();
  await choose(menu, "Travel");
  await expect(page.locator("#number")).toHaveValue("4111111111111111");
  await expect(page.locator("#holder")).toHaveValue("Ada Lovelace");
  await expect(page.locator("#expiry")).toHaveValue("08 / 29");
  await expect(page.locator("#cvc")).toHaveValue("123");
  await expect.poll(() => menuOpen(page)).toBe(false);
  // the form's other fields don't offer the card again
  await page.locator("#cvc").click();
  // a name and a month beside no card number are no card's
  await page.locator("#month").click();
  await page.waitForTimeout(1_000);
  expect(menuOpen(page)).toBe(false);
});

test("a page's script can't lead the user's Enter to a card", async ({ context, siteUrl }) => {
  await signedInWithCards(context, [TRAVEL]);
  const page = await context.newPage();
  await page.goto(`${siteUrl}/checkout.html`);
  await page.bringToFront();
  await page.locator("#number").evaluate((field) => field.focus());
  await menuFrame(page);
  await page
    .locator("#number")
    .evaluate((field) => field.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
  await page.waitForTimeout(500);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
  await expect(page.locator("#number")).toHaveValue("");
  await expect(page.locator("#cvc")).toHaveValue("");
});

test("offers to save a card typed into a payment form, then fills it", async ({ context, siteUrl }) => {
  const { server } = await signedInWithCards(context, []);
  const page = await context.newPage();
  await page.goto(`${siteUrl}/checkout.html`);
  await page.locator("#number").fill("5555 5555 5555 4444");
  await page.locator("#holder").fill("Ada Lovelace");
  await page.locator("#expiry").fill("01 / 30");
  await page.locator("#cvc").fill("321");
  await page.getByRole("button", { name: "Pay" }).click();
  const card = await expect
    .poll(() => page.frames().find((f) => f.url().includes("/save.html")) ?? null)
    .not.toBeNull()
    .then(() => page.frames().find((f) => f.url().includes("/save.html")));
  if (!card) throw new Error("no card");
  await expect(card.getByText(words("save_card_title", { account: "Bitwarden" }))).toBeVisible();
  await expect(card.getByText("Mastercard •••• 4444")).toBeVisible();
  // only the last digits reach the prompt
  expect(await card.locator("body").innerText()).not.toContain("5555");
  await card.getByRole("button", { name: words("save") }).click();
  await expect(card.getByText(words("save_saved"))).toBeVisible();
  expect(server.ciphers.filter((c) => c.type === 3)).toHaveLength(1);

  await page.locator("#number").click();
  const menu = await menuFrame(page);
  await expect(menu.getByText("Mastercard •••• 4444 · 01/30")).toBeVisible();
});

test("offers to update a saved card, saying what changes", async ({ context, siteUrl }) => {
  const { server } = await signedInWithCards(context, [TRAVEL]);
  const page = await context.newPage();
  await page.goto(`${siteUrl}/checkout.html`);
  await page.locator("#number").fill(TRAVEL.number);
  await page.locator("#holder").fill("Ada King");
  await page.locator("#expiry").fill("01 / 30");
  await page.locator("#number").press("Escape");
  await page.getByRole("button", { name: "Pay" }).click();
  const card = await expect
    .poll(() => page.frames().find((f) => f.url().includes("/save.html")) ?? null)
    .not.toBeNull()
    .then(() => page.frames().find((f) => f.url().includes("/save.html")));
  if (!card) throw new Error("no card");
  await expect(card.getByText("Update Card in Bitwarden?")).toBeVisible();
  await expect(card.getByText("Travel •••• 1111")).toBeVisible();
  await expect(card.getByText("08/29 → 01/30")).toBeVisible();
  await expect(card.getByText("Ada Lovelace → Ada King")).toBeVisible();
  // left empty in the form: the saved code stays, so it isn't a change
  await expect(card.getByText(words("save_security_code"))).toHaveCount(0);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await card.getByRole("button", { name: words("update") }).click();
  await expect(card.getByText(words("save_card_updated"))).toBeVisible();
  expect(server.ciphers.filter((c) => c.type === 3)).toHaveLength(1);
});

// Our own forms filled from the user's other accounts (docs/sign-in-fill.md): Bitwarden's master
// password and two-step code saved in Apple Passwords, for its web vault.
test.describe("signing in to Bitwarden with what another password manager keeps", () => {
  const EMAIL = "tester@example.com";
  const PASSWORD = "correct horse battery staple";
  test.use({
    setUp: true,
    vaultEntries: [
      [
        { hostname: "vault.bitwarden.com", username: EMAIL, password: PASSWORD, totp: { secret: SECRET } },
        { hostname: "vault.bitwarden.com", username: "other@example.com", password: "other-pass" },
      ],
      { scope: "test" },
    ],
  });

  /** Unlocks Apple Passwords, as the popup does with the code the "Mac" shows. */
  async function unlockApple(context: BrowserContext) {
    const { page, send } = await extensionPage(context);
    await send({ type: "request-code" });
    await send({ type: "verify-code", code: PAIRING_CODE });
    await page.close();
  }

  test("fills the email, master password and code from Apple Passwords", { tag: "@mac" }, async ({ context }) => {
    const server = await FakeBitwarden.create({ email: EMAIL, password: PASSWORD, twoFactorSecret: SECRET });
    await routeBitwarden(context, server);
    await unlockApple(context);
    const setup = await context.newPage();
    await setup.goto(`${setupUrl}#bitwarden`);
    // the email field has focus: its list opens by itself, the logins saved for Bitwarden's web vault
    const list = setup.getByRole("listbox", { name: words("saved_in_password_managers") });
    await expect(list.getByRole("option")).toHaveCount(2);
    await expect(list.getByRole("option", { name: /other@example\.com/ })).toBeVisible();
    // typing narrows it down
    await setup.getByLabel(words("bw_email")).pressSequentially("test");
    await expect(list.getByRole("option")).toHaveCount(1);
    await list.getByRole("option", { name: new RegExp(EMAIL) }).click();
    await expect(list).toBeHidden();
    await expect(setup.getByLabel(words("bw_email"))).toHaveValue(EMAIL);
    await expect(setup.getByLabel(words("master_password"), { exact: true })).toHaveValue(PASSWORD);

    await setup.getByRole("button", { name: words("sign_in") }).click();
    await expect(setup.getByRole("heading", { name: words("bw_enter_code") })).toBeVisible();
    // the code Apple Passwords keeps for it: chosen, it's typed in and sent, as if typed
    await list.getByRole("option", { name: /Verification Code/ }).click();
    await chooseMasterPassword(setup);
    // Apple Passwords was set up first: straight to the list
    await expect(setup.getByText("Bitwarden is ready.")).toBeVisible();
  });

  test("offers nothing while the account that may keep it is locked", async ({ context }) => {
    const setup = await context.newPage();
    await setup.goto(`${setupUrl}#bitwarden`);
    await expect(setup.getByLabel(words("bw_email"))).toBeFocused();
    await setup.waitForTimeout(1_000);
    await expect(setup.getByRole("listbox")).toHaveCount(0);
  });

  test("offers the master password to unlock in the popup, the account's own login first", async ({
    context,
    siteUrl,
    popupUrl,
  }) => {
    const { account, send } = await signedIn(context, siteUrl);
    await send({ type: "lock", account });
    await unlockApple(context);
    const popup = await context.newPage();
    await popup.goto(popupUrl);
    await popup.locator(`.dock-tile[data-account="${account}"]`).click();
    const list = popup.getByRole("listbox", { name: words("saved_in_password_managers") });
    await expect(list.getByRole("option").first()).toContainText(EMAIL);
    await list.getByRole("option").first().click();
    await expect(popup.getByLabel(words("master_password"), { exact: true })).toHaveValue(PASSWORD);
    await popup.getByRole("button", { name: words("unlock"), exact: true }).click();
    await expect
      .poll(async () => {
        const status = (await send({ type: "get-status" })) as { accounts: { id: string; state: string }[] };
        return status.accounts.find((a) => a.id === account)?.state;
      })
      .toBe("unlocked");
  });
});

// docs/adding-codes.md; the rest of it (reading QR codes, Apple Passwords) is add-code.spec.ts's
test("adds a site's verification code to a login from the menu, and replaces one only after asking", async ({
  context,
  siteUrl,
}) => {
  const { server } = await signedIn(context, siteUrl);
  const saved = () => server.ciphers.map((cipher) => cipher.login?.totp ?? null);
  const page = await context.newPage();
  const code = page.locator("#code");
  const showSetup = (secret: string) =>
    page.evaluate(
      (uri) => (window as unknown as { showLink(uri: string): void }).showLink(uri),
      `otpauth://totp/Acme:bw-alice?secret=${secret}&issuer=Acme`,
    );
  const codesFor = async (secret: string) => {
    const now = Date.now();
    return [await totp(secret, now), await totp(secret, now - 30_000)];
  };
  await page.goto(`${siteUrl}/two-factor-setup.html`);
  expect(saved()).toEqual([null]);
  await showSetup(SECRET);
  await code.click();
  await choose(await menuFrame(page), words("code_add"));
  await expect(code).toHaveValue(/^\d{6}$/);
  expect(await codesFor(SECRET)).toContain(await code.inputValue());
  // saved by the time it's filled in, encrypted
  const [first] = saved();
  expect(first).toMatch(/^2\./);

  // another setup on the site: the code already there may be the only way in
  const other = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  await page.reload();
  await showSetup(other);
  await code.click();
  const menu = await menuFrame(page);
  await choose(menu, words("code_replace"));
  await expect(menu.getByText(words("code_replace_ask", { username: "bw-alice" }))).toBeVisible();
  expect(saved()).toEqual([first]);
  await expect(code).toHaveValue("");
  await choose(menu, words("code_replace_confirm"));
  await expect(code).toHaveValue(/^\d{6}$/);
  expect(await codesFor(other)).toContain(await code.inputValue());
  expect(saved()).toHaveLength(1);
  expect(saved()).not.toEqual([first]);
});
