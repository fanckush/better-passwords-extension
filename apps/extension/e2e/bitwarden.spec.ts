import type { BrowserContext, Page } from "@playwright/test";
import { FakeBitwarden, type FakeCard } from "../../../packages/fake-bitwarden/src/index.ts";
import { totp } from "../../../packages/otp/src/totp.ts";
import { EXTENSION_ID } from "../src/config.ts";
import { words } from "../test/support/messages.ts";
import { choose, expect, menuFrame, PAIRING_CODE, test } from "./fixtures.ts";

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
async function extensionPage(context: BrowserContext, popupUrl: string) {
  const page = await context.newPage();
  await page.goto(popupUrl);
  const send = (message: unknown): Promise<unknown> =>
    page.evaluate(async (m) => {
      type Runtime = { runtime: { sendMessage(message: unknown): Promise<unknown> } };
      const { chrome } = globalThis as unknown as { chrome: Runtime };
      const reply = (await chrome.runtime.sendMessage(m)) as { ok: boolean; value?: unknown; error?: string };
      if (!reply.ok) throw new Error(reply.error);
      return reply.value;
    }, message);
  return { page, send };
}

/** After signing in on a Mac: unlock with the master password (Touch ID is offered first). */
async function chooseMasterPassword(setup: Page) {
  await expect(setup.getByRole("heading", { name: words("bw_unlock_title") })).toBeVisible();
  await setup.getByText(words("bw_unlock_master_password"), { exact: true }).click();
  await setup.getByRole("button", { name: words("continue") }).click();
}

async function signedIn(
  context: BrowserContext,
  siteUrl: string,
  popupUrl: string,
  more: { username: string; password: string }[] = [],
) {
  const server = await fakeBitwarden(context, siteUrl, false, more);
  const { page, send } = await extensionPage(context, popupUrl);
  const step = await send({ type: "bitwarden-sign-in", server: "us", email: server.email, password: server.password });
  expect(step).toMatchObject({ status: "signed-in" });
  return { server, popup: page, send, account: (step as { account: string }).account };
}

async function fillFromMenu(page: Page, username: string) {
  await page.locator("#pass").click();
  await choose(await menuFrame(page), username);
}

test("signs in on the setup page, with a two-step code, and fills from the inline menu", async ({
  context,
  siteUrl,
}) => {
  const server = await fakeBitwarden(context, siteUrl, true);
  const setup = await context.newPage();
  await setup.goto(setupUrl);
  await setup.getByRole("button", { name: /^Bitwarden/ }).click();
  await setup.getByLabel(words("bw_email")).fill(server.email);
  await setup.getByLabel(words("master_password")).fill(server.password);
  // the eye shows what's typed, and hides it again
  await setup.getByRole("button", { name: words("show_password") }).click();
  await expect(setup.getByLabel(words("master_password"))).toHaveAttribute("type", "text");
  await setup.getByRole("button", { name: words("hide_password") }).click();
  await expect(setup.getByLabel(words("master_password"))).toHaveAttribute("type", "password");
  await setup.getByRole("button", { name: words("sign_in") }).click();
  await expect(setup.getByRole("heading", { name: words("bw_enter_code") })).toBeVisible();
  await setup.getByRole("textbox", { name: words("verification_code_field") }).fill(await totp(SECRET, Date.now()));
  await chooseMasterPassword(setup);
  await expect(setup.getByRole("heading", { name: words("setup_modes_title") })).toBeVisible();
  await setup.getByRole("button", { name: words("continue") }).click();
  await expect(setup.getByRole("heading", { name: words("setup_password_managers") })).toBeVisible();
  await expect(setup.getByText("Bitwarden is ready.")).toBeVisible();
  await expect(setup.getByText(server.email)).toBeVisible();

  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await fillFromMenu(page, "bw-alice");
  await expect(page.locator("#user")).toHaveValue("bw-alice");
  await expect(page.locator("#pass")).toHaveValue("bw-pass");
});

test("goes back to choosing a password manager the same way from each", async ({ context }) => {
  const setup = await context.newPage();
  await setup.goto(setupUrl);
  const picker = setup.getByText(words("which_password_manager"));
  for (const name of [/^Apple Passwords/, /^Bitwarden/]) {
    await setup.getByRole("button", { name }).click();
    await expect(picker).toHaveCount(0);
    await setup.getByRole("button", { name: words("back"), exact: true }).click();
    await expect(picker).toBeVisible();
  }
});

test("goes back from a code to the sign-in form, as filled in", async ({ context, siteUrl }) => {
  const server = await fakeBitwarden(context, siteUrl, true);
  const setup = await context.newPage();
  await setup.goto(setupUrl);
  await setup.getByRole("button", { name: /^Bitwarden/ }).click();
  await setup.getByLabel(words("bw_email")).fill(server.email);
  await setup.getByLabel(words("master_password")).fill(server.password);
  await setup.getByRole("button", { name: words("sign_in") }).click();
  await expect(setup.getByRole("textbox", { name: words("verification_code_field") })).toBeVisible();
  await setup.getByRole("button", { name: words("back"), exact: true }).click();
  await expect(setup.getByLabel(words("bw_email"))).toHaveValue(server.email);
  await setup.getByRole("button", { name: words("back"), exact: true }).click();
  await expect(setup.getByText(words("which_password_manager"))).toBeVisible();
});

test("asks which password manager in the popup, before anything is set up", async ({ context, popupUrl }) => {
  const popup = await context.newPage();
  await popup.goto(popupUrl);
  await expect(popup.getByText(words("which_password_manager"))).toBeVisible();
  await popup.getByRole("button", { name: /^Apple Passwords/ }).click();
  await expect(popup.getByRole("heading", { name: words("setup_how_it_connects") })).toBeVisible();
  await popup.getByRole("button", { name: words("continue") }).click();
  await expect(popup.getByRole("heading", { name: words("setup_set_up") })).toBeVisible();
  // Back goes a step at a time: to the explanation, then to the list
  await popup.getByRole("button", { name: words("back"), exact: true }).click();
  await expect(popup.getByRole("heading", { name: words("setup_how_it_connects") })).toBeVisible();
  await popup.getByRole("button", { name: words("back"), exact: true }).click();
  await expect(popup.getByText(words("which_password_manager"))).toBeVisible();
});

test("refuses a wrong master password", async ({ context, siteUrl }) => {
  const server = await fakeBitwarden(context, siteUrl);
  const setup = await context.newPage();
  await setup.goto(`${setupUrl}#bitwarden`);
  await setup.getByLabel(words("bw_email")).fill(server.email);
  await setup.getByLabel(words("master_password")).fill("not it");
  await setup.getByRole("button", { name: words("sign_in") }).click();
  await expect(setup.getByText(words("bw_error_wrong_password"))).toBeVisible();
});

test("signs in to a self-hosted server, and again there once signed out", async ({ context, siteUrl, popupUrl }) => {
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
  await setup.getByLabel(words("master_password")).fill(server.password);
  await setup.getByRole("button", { name: words("sign_in") }).click();
  await chooseMasterPassword(setup);
  await expect(setup.getByText("Bitwarden is ready.")).toBeVisible();
  await setup.getByRole("button", { name: words("continue") }).click();
  await expect(setup.getByRole("heading", { name: words("setup_password_managers") })).toBeVisible();
  expect(server.requests).toContain("POST /identity/connect/token");

  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await fillFromMenu(page, "bw-alice");
  await expect(page.locator("#pass")).toHaveValue("bw-pass");

  // signed out by the server (noticed on the sync after unlocking): signing in again goes back to it
  const { send } = await extensionPage(context, popupUrl);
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

test("asks on the page before saving a new login to Bitwarden", async ({ context, siteUrl, popupUrl }) => {
  const { server } = await signedIn(context, siteUrl, popupUrl);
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

test("asks before saving from inside the page's modal dialog, where it can be clicked", async ({
  context,
  siteUrl,
  popupUrl,
}) => {
  const { server } = await signedIn(context, siteUrl, popupUrl);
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

test("doesn't ask after signing in with a saved login, only once its password changed", async ({
  context,
  siteUrl,
  popupUrl,
}) => {
  // the sign-in page's username is an email
  const login = { username: "bw-bob@example.com", password: "bw-bob-pass" };
  const { server } = await signedIn(context, siteUrl, popupUrl, [login]);
  const page = await context.newPage();
  const signIn = async (username: string, password: string) => {
    await page.goto(`${siteUrl}/signin.html`);
    await page.locator("#user").fill(username);
    await page.locator("#pass").fill(password);
    await page.locator("#pass").press("Escape");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Welcome!")).toBeVisible();
  };
  const card = () => page.frames().find((f) => f.url().includes("/save.html"));

  // typed in another case: still the saved login, with the password it has
  await signIn("BW-Bob@example.com", login.password);
  await page.waitForTimeout(3_000);
  expect(card()).toBeUndefined();

  await signIn(login.username, "bw-bob-changed");
  await expect.poll(() => card() ?? null).not.toBeNull();
  const frame = card();
  if (!frame) throw new Error("no card");
  await expect(frame.getByText(words("save_update_password_title", { account: "Bitwarden" }))).toBeVisible();
  await frame.getByRole("button", { name: words("update") }).click();
  await expect(frame.getByText(words("save_password_updated"))).toBeVisible();
  expect(server.ciphers).toHaveLength(2);
});

test("asks on the page that loads next before saving a generated password to Bitwarden", async ({
  context,
  siteUrl,
  popupUrl,
}) => {
  const { server, send } = await signedIn(context, siteUrl, popupUrl);
  // the email field's hints aren't what this is about
  await send({ type: "set-settings", settings: { hideMyEmailHint: false, companionEmailsHint: false } });
  // the page that loads next takes its time, as real ones do
  await context.route(`${siteUrl}/welcome.html`, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><title>Welcome</title><p>Welcome!</p><script src="slow.js"></script>`,
    }),
  );
  await context.route(`${siteUrl}/slow.js`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    await route.fulfill({ contentType: "text/javascript", body: "" });
  });
  const page = await context.newPage();
  await page.goto(`${siteUrl}/signup.html?mode=navigate`);
  await page.locator("#email").fill("bw-signup@example.com");
  await page.locator("#new").click();
  await choose(await menuFrame(page), words("menu_strong_password"));
  await expect(page.locator("#new")).not.toHaveValue("");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("Welcome!")).toBeVisible();

  const card = await expect
    .poll(() => page.frames().find((f) => f.url().includes("/save.html")) ?? null)
    .not.toBeNull()
    .then(() => page.frames().find((f) => f.url().includes("/save.html")));
  if (!card) throw new Error("no card");
  await expect(card.getByText("bw-signup@example.com")).toBeVisible();
  await card.getByRole("button", { name: words("save") }).click();
  await expect(card.getByText(words("save_saved"))).toBeVisible();
  await expect.poll(() => server.ciphers.length).toBe(2);
});

test("unlocks from the inline menu in the popup, never in the menu", async ({ context, siteUrl, popupUrl }) => {
  const { server, send, account } = await signedIn(context, siteUrl, popupUrl);
  await send({ type: "lock", account });
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await page.locator("#pass").click();
  const menu = await menuFrame(page);
  await expect(menu.getByText(`Bitwarden · ${server.email}`)).toBeVisible();
  await expect(menu.getByLabel(words("master_password"))).toHaveCount(0);

  // Chromium opens the toolbar popup for it, which Playwright can't see: the popup opened just
  // after asks what it's for, as that one does, and goes to the account's master password
  await choose(menu, words("menu_unlock_passwords"));
  const popup = await context.newPage();
  await popup.goto(popupUrl);
  await expect(popup.getByText(words("unlock_account", { account: "Bitwarden" }))).toBeVisible();
  await popup.getByLabel(words("master_password")).fill("not it");
  await popup.getByRole("button", { name: words("unlock"), exact: true }).click();
  await expect(popup.getByText(words("error_wrong_master_password"))).toBeVisible();
  await popup.getByLabel(words("master_password")).fill(server.password);
  await popup.getByRole("button", { name: words("unlock"), exact: true }).click();
  await expect(popup.getByText(words("popup_open_website"))).toBeVisible();

  await page.bringToFront();
  await page.reload();
  await fillFromMenu(page, "bw-alice");
  await expect(page.locator("#pass")).toHaveValue("bw-pass");
});

test("lists the account, and removes it only once confirmed", async ({ context, siteUrl, popupUrl }) => {
  const { popup, server } = await signedIn(context, siteUrl, popupUrl);
  await popup.reload();
  await expect(popup.getByText(server.email)).toBeVisible();
  await expect(popup.getByRole("button", { name: /^Remove/ })).toHaveCount(0);

  await popup.goto(`${setupUrl}#accounts`);
  const remove = popup.getByRole("button", { name: `Remove Bitwarden ${server.email}` });
  // asked again, and backed out of: with Cancel, Escape, or a click elsewhere
  for (const backOut of [
    () => popup.getByRole("button", { name: words("cancel") }).click(),
    () => popup.keyboard.press("Escape"),
    () => popup.getByRole("heading", { name: words("setup_password_managers") }).click(),
  ]) {
    await remove.click();
    await expect(popup.getByText(words("setup_passwords_stay"))).toBeVisible();
    await backOut();
    await expect(remove).toBeVisible();
  }
  await remove.click();
  await popup.getByRole("button", { name: words("remove"), exact: true }).click();
  await expect(popup.getByText(server.email)).toHaveCount(0);
});

test("opens the web vault from the account in the popup", async ({ context, siteUrl, popupUrl }) => {
  const { popup } = await signedIn(context, siteUrl, popupUrl);
  await context.route("https://vault.bitwarden.com/**", (route) => route.fulfill({ body: "vault" }));
  await popup.reload();
  const opened = context.waitForEvent("page");
  await popup.getByRole("button", { name: words("open_account", { account: "Bitwarden" }) }).click();
  // the popup's own tab is no website: the vault, with nothing searched for
  await expect.poll(async () => (await opened).url()).toBe("https://vault.bitwarden.com/#/vault");
});

test.describe("with the companion app", () => {
  test.use({ companion: "ok" });

  /** The account's Touch ID setting, saved once the companion app has kept its key. */
  const touchIdSetting = (send: (message: unknown) => Promise<unknown>, account: string) => async () => {
    const accounts = (await send({ type: "list-accounts" })) as { id: string; settings: { touchId: boolean } }[];
    return accounts.find((a) => a.id === account)?.settings.touchId;
  };

  test("unlocks with Touch ID once turned on, in the popup and the inline menu", async ({
    context,
    siteUrl,
    popupUrl,
  }) => {
    const { popup, send, account } = await signedIn(context, siteUrl, popupUrl);
    await popup.reload();
    const touchId = popup.getByLabel(words("popup_touch_id_for_bitwarden"));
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

  test("signing in on the setup page turns Touch ID on right there", async ({ context, siteUrl, popupUrl }) => {
    const server = await fakeBitwarden(context, siteUrl);
    const setup = await context.newPage();
    await setup.goto(`${setupUrl}#bitwarden`);
    await setup.getByLabel(words("bw_email")).fill(server.email);
    await setup.getByLabel(words("master_password")).fill(server.password);
    await setup.getByRole("button", { name: words("sign_in") }).click();
    await expect(setup.getByRole("heading", { name: words("bw_unlock_title") })).toBeVisible();
    await setup.getByRole("button", { name: words("continue") }).click();
    await expect(setup.getByRole("heading", { name: words("setup_modes_title") })).toBeVisible();

    const { send } = await extensionPage(context, popupUrl);
    const status = (await send({ type: "get-status" })) as { accounts: { id: string; provider: string }[] };
    const account = status.accounts.find((a) => a.provider === "bitwarden")?.id ?? "";
    await expect.poll(touchIdSetting(send, account)).toBe(true);
  });

  test("a popup open as it locks waits to be asked before Touch ID", async ({ context, siteUrl, popupUrl }) => {
    const { popup, send, account } = await signedIn(context, siteUrl, popupUrl);
    await popup.reload();
    await popup.getByLabel(words("popup_touch_id_for_bitwarden")).check();
    await expect.poll(touchIdSetting(send, account)).toBe(true);

    await send({ type: "lock", account });
    await expect(popup.getByLabel(words("master_password"))).toBeVisible();
    await expect
      .poll(async () => (await send({ type: "list-accounts" })) as { state: string }[])
      .toEqual(expect.arrayContaining([expect.objectContaining({ id: account, state: "locked" })]));
    await popup.getByRole("button", { name: words("unlock_with_touch_id") }).click();
    await expect(popup.getByText(words("popup_open_website"))).toBeVisible();
  });

  test("turns Touch ID on only while unlocked, and back to the password once off", async ({
    context,
    siteUrl,
    popupUrl,
  }) => {
    const { popup, send, account, server } = await signedIn(context, siteUrl, popupUrl);
    await send({ type: "lock", account });
    await popup.reload();
    await expect(popup.getByText(words("popup_touch_id_unlock_first"))).toBeVisible();
    await expect(popup.getByLabel(words("popup_touch_id_for_bitwarden"))).toBeDisabled();

    await send({ type: "unlock-with-password", account, password: server.password });
    await popup.reload();
    await popup.getByLabel(words("popup_touch_id_for_bitwarden")).check();
    await expect.poll(touchIdSetting(send, account)).toBe(true);
    await popup.getByLabel(words("popup_touch_id_for_bitwarden")).uncheck();
    await expect.poll(touchIdSetting(send, account)).toBe(false);
    await send({ type: "lock", account });

    const again = await context.newPage();
    await again.goto(popupUrl);
    await expect(again.getByLabel(words("master_password"))).toBeVisible();
    // the fingerprint now offers to turn it on again, with this unlock
    await again.getByRole("button", { name: words("unlock_with_touch_id") }).click();
    await expect(again.getByText(words("popup_touch_id_password_once"))).toBeVisible();
  });

  test("the fingerprint next to the password turns Touch ID on with that unlock", async ({
    context,
    siteUrl,
    popupUrl,
  }) => {
    const { send, account, server } = await signedIn(context, siteUrl, popupUrl);
    await send({ type: "lock", account });
    const popup = await context.newPage();
    await popup.goto(popupUrl);
    await popup.getByRole("button", { name: words("unlock_with_touch_id") }).click();
    await expect(popup.getByText(words("popup_touch_id_password_once"))).toBeVisible();
    await popup.getByLabel(words("master_password")).fill(server.password);
    await popup.getByRole("button", { name: words("unlock"), exact: true }).click();
    await expect.poll(touchIdSetting(send, account)).toBe(true);

    // next time, the fingerprint unlocks
    await send({ type: "lock", account });
    const again = await context.newPage();
    await again.goto(popupUrl);
    await expect(again.getByText(words("popup_open_website"))).toBeVisible();
  });
});

test("after signing in, offers Touch ID with the Mac app, or the master password", async ({ context, siteUrl }) => {
  const server = await fakeBitwarden(context, siteUrl);
  const setup = await context.newPage();
  await setup.goto(`${setupUrl}#bitwarden`);
  await setup.getByLabel(words("bw_email")).fill(server.email);
  await setup.getByLabel(words("master_password")).fill(server.password);
  await setup.getByRole("button", { name: words("sign_in") }).click();
  await expect(setup.getByRole("heading", { name: words("bw_unlock_title") })).toBeVisible();
  await expect(setup.getByRole("radio", { name: /Touch ID/ })).toBeChecked();
  await setup.getByRole("button", { name: words("continue") }).click();

  // no app yet: why it's needed, and where to get it
  await expect(setup.getByRole("heading", { name: words("bw_get_app") })).toBeVisible();
  await expect(setup.getByRole("link", { name: words("download_mac_app") })).toHaveAttribute("href", /download\/mac/);
  // Back goes to the choice, not the list
  await setup.getByRole("button", { name: words("back") }).click();
  await expect(setup.getByRole("heading", { name: words("bw_unlock_title") })).toBeVisible();
  await setup.getByRole("button", { name: words("continue") }).click();
  await setup.getByRole("button", { name: words("bw_use_password_instead") }).click();
  await expect(setup.getByRole("heading", { name: words("setup_modes_title") })).toBeVisible();
});

test("without the companion app, the fingerprint says what Touch ID needs, until told not to", async ({
  context,
  siteUrl,
  popupUrl,
}) => {
  const { send, account } = await signedIn(context, siteUrl, popupUrl);
  await send({ type: "lock", account });
  const popup = await context.newPage();
  await popup.goto(popupUrl);
  const fingerprint = popup.getByRole("button", { name: words("unlock_with_touch_id") });
  await fingerprint.click();
  await expect(popup.getByText(words("popup_touch_id_needs_app"))).toBeVisible();
  const offer = popup.locator(".touch-id-offer");
  await expect(offer.getByRole("button", { name: words("get_companion_app") })).toBeVisible();
  // how it works only when asked
  const how = popup.getByText(words("mac_app_connects_touch_id"));
  await expect(how).toBeHidden();
  await offer.getByText(words("how_it_works")).click();
  await expect(how).toBeVisible();
  // the password still works meanwhile; a second click folds it away
  await expect(popup.getByLabel(words("master_password"))).toBeEditable();
  await fingerprint.click();
  await expect(offer).toBeHidden();

  await fingerprint.click();
  await popup.getByRole("button", { name: words("dont_show_again_button") }).click();
  await expect(fingerprint).toHaveCount(0);
  await popup.reload();
  await expect(popup.getByLabel(words("master_password"))).toBeVisible();
  await expect(popup.getByRole("button", { name: words("unlock_with_touch_id") })).toHaveCount(0);
});

test.describe("when Touch ID is cancelled", () => {
  test.use({ companion: "cancelled" });

  test("Touch ID stays off", async ({ context, siteUrl, popupUrl }) => {
    const { popup } = await signedIn(context, siteUrl, popupUrl);
    await popup.reload();
    await popup.getByLabel(words("popup_touch_id_for_bitwarden")).check();
    await expect(popup.getByText("Touch ID was cancelled.")).toBeVisible();
    await expect(popup.getByLabel(words("popup_touch_id_for_bitwarden"))).not.toBeChecked();
  });
});

test.describe("next to Apple Passwords", () => {
  test.use({ setUp: true });

  test("keeps both locked accounts in one card, and the one being unlocked open", async ({
    context,
    siteUrl,
    popupUrl,
  }) => {
    const { server, send, account } = await signedIn(context, siteUrl, popupUrl);
    await send({ type: "lock", account });
    const popup = await context.newPage();
    await popup.goto(popupUrl);
    // two locked: a row each, neither asking for anything yet
    await expect(popup.getByRole("button", { name: /Unlock Apple Passwords/ })).toBeVisible();
    await popup.getByRole("button", { name: /Unlock Bitwarden/ }).click();
    await expect(popup.getByRole("textbox", { name: words("master_password") })).toBeVisible();
    // the popup closes (the user went to look the password up): back where they were
    await popup.reload();
    await expect(popup.getByRole("textbox", { name: words("master_password") })).toBeVisible();
    await popup.getByRole("textbox", { name: words("master_password") }).fill(server.password);
    await popup.getByRole("button", { name: words("unlock"), exact: true }).click();
    // Bitwarden's logins now, Apple's row where it was
    await expect(popup.getByRole("textbox", { name: words("master_password") })).toHaveCount(0);
    await expect(popup.getByRole("button", { name: /Unlock Apple Passwords/ })).toBeVisible();
  });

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
    const { send } = await signedIn(context, siteUrl, popupUrl);
    const page = await context.newPage();
    await page.goto(`${siteUrl}/login.html`);
    await page.locator("#pass").click();
    const menu = await menuFrame(page);
    await choose(menu, words("unlock_account", { account: words("apple_passwords") }));
    await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
    await expect(menu.getByText("e2e-user")).toBeVisible();
    const popup = await context.newPage();
    await popup.goto(popupUrl);
    await expect(popup.getByRole("button", { name: words("lock"), exact: true })).toHaveCount(2);

    // locked from somewhere else, with one account still unlocked
    await send({ type: "lock", account: "apple" });
    await expect(menu.getByText("e2e-user")).toHaveCount(0);
    await expect(menu.getByText("bw-alice")).toBeVisible();
    await expect(popup.getByRole("button", { name: /Unlock Apple Passwords/ })).toBeVisible();
  });

  test("lists logins in the user's order, and saves new ones to the first unless told otherwise", async ({
    context,
    siteUrl,
    popupUrl,
  }) => {
    const { send } = await signedIn(context, siteUrl, popupUrl);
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
    await expect(popup.getByLabel(words("save_new_logins_to"))).toHaveValue("apple");
  });

  test("says which manager each login is from, and unlocks the other from the menu", async ({
    context,
    siteUrl,
    popupUrl,
  }) => {
    await signedIn(context, siteUrl, popupUrl);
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
async function signedInWithCards(context: BrowserContext, popupUrl: string, cards: FakeCard[]) {
  const server = await FakeBitwarden.create({ cards });
  await routeBitwarden(context, server);
  const { send } = await extensionPage(context, popupUrl);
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

test("fills a saved card into a payment form, and leaves other forms alone", async ({ context, siteUrl, popupUrl }) => {
  await signedInWithCards(context, popupUrl, [TRAVEL]);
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

test("offers to unlock on a payment form, only with cards saved", async ({ context, siteUrl, popupUrl }) => {
  const { send } = await signedInWithCards(context, popupUrl, [TRAVEL]);
  await send({ type: "lock" });
  const page = await context.newPage();
  await page.goto(`${siteUrl}/checkout.html`);
  await page.locator("#number").click();
  const menu = await menuFrame(page);
  await expect(menu.getByText(words("menu_unlock_cards"))).toBeVisible();
});

test("stays out of a payment form with no cards saved", async ({ context, siteUrl, popupUrl }) => {
  await signedInWithCards(context, popupUrl, []);
  const page = await context.newPage();
  await page.goto(`${siteUrl}/checkout.html`);
  await page.locator("#number").click();
  await expect(page.locator("#number")).toBeFocused();
  await page.waitForTimeout(1_500);
  expect(menuOpen(page)).toBe(false);
});

test("offers to save a card typed into a payment form, then fills it", async ({ context, siteUrl, popupUrl }) => {
  const { server } = await signedInWithCards(context, popupUrl, []);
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

test("asks to unlock a locked account to save a card to it, then saves", async ({ context, siteUrl, popupUrl }) => {
  const { server, send } = await signedInWithCards(context, popupUrl, []);
  const status = (await send({ type: "get-status" })) as { accounts: { id: string; provider: string }[] };
  const account = status.accounts.find((a) => a.provider === "bitwarden")?.id ?? "";
  await send({ type: "lock", account });
  const page = await context.newPage();
  await page.goto(`${siteUrl}/checkout.html`);
  await page.locator("#number").fill("5555 5555 5555 4444");
  await page.locator("#expiry").fill("01 / 30");
  await page.getByRole("button", { name: "Pay" }).click();
  const card = await expect
    .poll(() => page.frames().find((f) => f.url().includes("/save.html")) ?? null)
    .not.toBeNull()
    .then(() => page.frames().find((f) => f.url().includes("/save.html")));
  if (!card) throw new Error("no card");
  await expect(card.getByText(words("save_card_title", { account: "Bitwarden" }))).toBeVisible();
  await expect(card.getByText("Locked · localhost")).toBeVisible();
  await card.getByRole("button", { name: words("save_unlock_and_save") }).click();
  await expect(card.getByText("Unlock Bitwarden from the toolbar, then it saves.")).toBeVisible();
  // the user unlocks (from the popup that opened): the card carries on by itself
  await send({ type: "unlock-with-password", account, password: server.password });
  await expect.poll(() => server.ciphers.filter((c) => c.type === 3).length).toBe(1);
  await expect(card.getByText(words("save_saved"))).toBeVisible();
});

test("asks nothing about a card it just filled", async ({ context, siteUrl, popupUrl }) => {
  const { server } = await signedInWithCards(context, popupUrl, [TRAVEL]);
  const page = await context.newPage();
  await page.goto(`${siteUrl}/checkout.html`);
  await page.locator("#number").click();
  await choose(await menuFrame(page), "Travel");
  await expect(page.locator("#cvc")).toHaveValue("123");
  await page.getByRole("button", { name: "Pay" }).click();
  await page.waitForTimeout(2_000);
  expect(page.frames().some((f) => f.url().includes("/save.html"))).toBe(false);
  expect(server.ciphers.filter((c) => c.type === 3)).toHaveLength(1);
});

test("offers to update a saved card, saying what changes", async ({ context, siteUrl, popupUrl }) => {
  const { server } = await signedInWithCards(context, popupUrl, [TRAVEL]);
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
  async function unlockApple(context: BrowserContext, popupUrl: string) {
    const { page, send } = await extensionPage(context, popupUrl);
    await send({ type: "request-code" });
    await send({ type: "verify-code", code: PAIRING_CODE });
    await page.close();
  }

  test("fills the email, master password and code from Apple Passwords", async ({ context, popupUrl }) => {
    const server = await FakeBitwarden.create({ email: EMAIL, password: PASSWORD, twoFactorSecret: SECRET });
    await routeBitwarden(context, server);
    await unlockApple(context, popupUrl);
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
    await expect(setup.getByLabel(words("master_password"))).toHaveValue(PASSWORD);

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
    const { account, send } = await signedIn(context, siteUrl, popupUrl);
    await send({ type: "lock", account });
    await unlockApple(context, popupUrl);
    const popup = await context.newPage();
    await popup.goto(popupUrl);
    await popup.getByRole("button", { name: /^Unlock Bitwarden/ }).click();
    const list = popup.getByRole("listbox", { name: words("saved_in_password_managers") });
    await expect(list.getByRole("option").first()).toContainText(EMAIL);
    await list.getByRole("option").first().click();
    await expect(popup.getByLabel(words("master_password"))).toHaveValue(PASSWORD);
    await popup.getByRole("button", { name: words("unlock"), exact: true }).click();
    await expect
      .poll(async () => {
        const status = (await send({ type: "get-status" })) as { accounts: { id: string; state: string }[] };
        return status.accounts.find((a) => a.id === account)?.state;
      })
      .toBe("unlocked");
  });
});
