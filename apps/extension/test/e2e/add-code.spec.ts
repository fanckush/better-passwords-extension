// Adding a site's verification code from the menu on its setup page (docs/adding-codes.md): reading
// the QR code however a site draws it, and the whole way with Apple Passwords. What's offered for
// every mix of accounts, logins and codes is test/unit/code-setups.test.ts's.

import type { Page } from "@playwright/test";
import encodeQR from "qr";
import { totp } from "../../../../packages/otp/src/totp.ts";
import { words } from "../support/messages.ts";
import { choose, expect, extensionPage, menuFrame, PAIRING_CODE, saveSettings, test } from "./fixtures.ts";

const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const URI = `otpauth://totp/Acme%20Corp:alice?secret=${SECRET}&issuer=Acme%20Corp&algorithm=SHA1&digits=6&period=30`;
const APPLE = "Apple Passwords";

test.use({
  vaultEntries: [
    [
      { hostname: "localhost", username: "alice", password: "alice-pass" },
      { hostname: "localhost", username: "bob", password: "bob-pass", totp: { secret: "GEZDGNBVGY3TQOJQ" } },
    ],
    { scope: "test" },
  ],
});

/** The code now, or the one just before (the test may straddle a 30 s step). */
async function codesFor(secret: string): Promise<string[]> {
  const now = Date.now();
  return [await totp(secret, now), await totp(secret, now - 30_000)];
}

type SetupWindow = { showQr(matrix: boolean[][], kind: string): void; showLink(uri: string): void };

const showQr = (page: Page, kind: string, uri = URI) =>
  page.evaluate(([matrix, how]) => (window as unknown as SetupWindow).showQr(matrix, how), [
    encodeQR(uri, "raw"),
    kind,
  ] as const);

for (const kind of ["canvas", "tiny", "png", "svg", "svg-image", "night", "component"]) {
  test(`finds the setup in a QR code drawn as: ${kind}`, async ({ context, siteUrl }) => {
    const page = await context.newPage();
    await page.goto(`${siteUrl}/two-factor-setup.html`);
    await showQr(page, kind);
    await page.locator("#code").click();
    const menu = await menuFrame(page);
    // locked still: the Passwords app takes it without
    await expect(menu.getByText(words("code_add_in", { account: APPLE }))).toBeVisible();
    await expect(menu.getByText("alice", { exact: true })).toBeVisible();
  });
}

test("finds the setup in a link", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/two-factor-setup.html`);
  await page.evaluate((uri) => (window as unknown as SetupWindow).showLink(uri), URI);
  await page.locator("#code").click();
  await expect((await menuFrame(page)).getByText(words("code_add_in", { account: APPLE }))).toBeVisible();
});

test("a QR code that appears once the field has focus is found too, and any other QR code is left alone", async ({
  context,
  siteUrl,
}) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/two-factor-setup.html`);
  await page.locator("#code").click();
  await showQr(page, "png", "https://example.com/get-our-app");
  await page.locator("#code").click();
  const menu = await menuFrame(page);
  await expect(menu.getByText(words("menu_unlock_codes"))).toBeVisible();
  await showQr(page, "png");
  await expect(async () => {
    const again = await menuFrame(page);
    await expect(again.getByText(words("code_add_in", { account: APPLE }))).toBeVisible({ timeout: 500 });
  }).toPass();
});

test("adds it in Apple Passwords, fills the code once the user says so, and says to unlock again for it", async ({
  context,
  siteUrl,
  codeSetups,
}) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await page.locator("input").first().click();
  const login = await menuFrame(page);
  await choose(login, words("menu_unlock_passwords"));
  await login.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(login.getByText("alice")).toBeVisible();

  await page.goto(`${siteUrl}/two-factor-setup.html`);
  await showQr(page, "canvas");
  await page.locator("#code").click();
  let menu = await menuFrame(page);
  // alice's login can take it; bob's has a code, which only the app can remove
  await expect(menu.getByText(words("code_has_already", { username: "bob" }))).toBeVisible();
  await choose(menu, words("code_add_in", { account: APPLE }));
  // the app suggests the login of the site it's saved for, which the link now names
  await expect.poll(codeSetups).toHaveLength(1);
  const sent = new URL(codeSetups()[0] ?? "").searchParams;
  expect(sent.get("issuer")).toBe("localhost");
  expect(sent.get("secret")).toBe(SECRET);
  // nothing is filled before the user says it was added: it would turn two-factor sign-in on
  await expect(menu.getByText(words("code_added_in", { account: APPLE }))).toBeVisible();
  await expect(page.locator("#code")).toHaveValue("");
  await choose(menu, words("code_fill"));
  await expect(page.locator("#code")).toHaveValue(/^\d{6}$/);
  expect(await codesFor(SECRET)).toContain(await page.locator("#code").inputValue());

  // signing in later, in another tab: Apple's helper doesn't list the code until it's unlocked again
  const later = await context.newPage();
  await later.goto(`${siteUrl}/two-factor.html`);
  await later.locator("#sign-in-button").click();
  await later.locator("#code").click();
  menu = await menuFrame(later);
  await expect(menu.getByText("alice · localhost")).toHaveCount(0);
  await choose(menu, words("code_unlock_again"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await choose(menu, "alice · localhost");
  await expect(later.locator("#code")).toHaveValue(/^\d{6}$/);
  expect(await codesFor(SECRET)).toContain(await later.locator("#code").inputValue());
});

test("in minimal mode the code field gets its icon once the user is in it", async ({ context, siteUrl }) => {
  await saveSettings(context, { minimalMode: true });
  const page = await context.newPage();
  await page.goto(`${siteUrl}/two-factor-setup.html`);
  await showQr(page, "canvas");
  await page.locator("#code").click();
  const icon = page.locator("app-autofill-icon");
  await expect(icon).toBeVisible();
  const box = await icon.boundingBox();
  if (!box) throw new Error("no icon");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect((await menuFrame(page)).getByText(words("code_add_in", { account: APPLE }))).toBeVisible();
});

test("only the page's own frames can offer a setup, never another site's", async ({ context, siteUrl }) => {
  const { page: ours } = await extensionPage(context);
  /** The setups held, for any tab. */
  const held = () =>
    ours.evaluate(async () => {
      type Held = { codeSetups?: { tabs: Record<string, { setups: unknown[] }> } };
      type Storage = { storage: { session: { get(key: string): Promise<Held> } } };
      const { chrome } = globalThis as unknown as { chrome: Storage };
      const { codeSetups } = await chrome.storage.session.get("codeSetups");
      return Object.values(codeSetups?.tabs ?? {}).flatMap(({ setups }) => setups).length;
    });
  const page = await context.newPage();
  const focusCodeIn = async (origin: string) => {
    await page.goto(`${siteUrl}/welcome.html`);
    await page.evaluate((src) => {
      const frame = document.createElement("iframe");
      Object.assign(frame, { id: "widget", src, width: 600, height: 500 });
      document.body.append(frame);
    }, `${origin}/two-factor-setup.html`);
    const code = page.frameLocator("#widget").locator("#code");
    await expect(code).toBeVisible();
    const frame = page.frames().find((f) => f.url().startsWith(`${origin}/two-factor-setup`));
    if (!frame) throw new Error("no frame");
    await frame.evaluate((uri) => (window as unknown as SetupWindow).showLink(uri), URI);
    await code.click();
    await expect(code).toBeFocused();
  };

  await focusCodeIn(siteUrl.replace("localhost", "127.0.0.1"));
  // nothing shows that it was refused: the time the menu would take
  await page.waitForTimeout(1_500);
  expect(await held()).toBe(0);
  expect(page.frames().some((f) => f.url().includes("/menu.html#"))).toBe(false);

  await focusCodeIn(siteUrl);
  await expect((await menuFrame(page)).getByText(words("code_add_in", { account: APPLE }))).toBeVisible();
  expect(await held()).toBe(1);
});
