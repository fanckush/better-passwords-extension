import type { BrowserContext, Frame, Page } from "@playwright/test";
import { FakeBitwarden } from "../../../../packages/fake-bitwarden/src/index.ts";
import { EXTENSION_ID } from "../../src/config.ts";
import { words } from "../support/messages.ts";
import {
  choose,
  type Envelope,
  expect,
  extensionPage,
  menuFrame,
  PAIRING_CODE,
  setSettings,
  test,
} from "./fixtures.ts";

// "Save new logins to: All accounts" (docs/saving.md): one card lists every account. The mixes of
// what accounts have and can do are in test/unit/save-all.test.ts; here it's the card and settings.

const setupUrl = `chrome-extension://${EXTENSION_ID}/setup.html`;

/** Signs in to a fake Bitwarden of its own at `url`. */
async function addBitwarden(context: BrowserContext, siteUrl: string, email: string, url: string) {
  const server = await FakeBitwarden.create({
    url,
    email,
    logins: [{ name: "Test site", username: "bw-alice@example.com", password: "bw-pass", uris: [siteUrl] }],
  });
  await context.route(`${url}/**`, async (route) => {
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
  const { page, send } = await extensionPage(context);
  const step = await send({ type: "bitwarden-sign-in", server: { url }, email, password: server.password });
  expect(step).toMatchObject({ status: "signed-in" });
  await page.close();
  return { server, account: (step as { account: string }).account };
}

async function signIn(page: Page, siteUrl: string, username: string, password: string) {
  await page.goto(`${siteUrl}/signin.html`);
  await page.locator("#user").fill(username);
  await page.locator("#pass").fill(password);
  await page.locator("#pass").press("Enter");
  await expect(page.getByText("Welcome!")).toBeVisible();
}

async function saveCard(page: Page): Promise<Frame> {
  await expect.poll(() => page.frames().some((f) => f.url().includes("/save.html"))).toBe(true);
  return page.frames().find((f) => f.url().includes("/save.html")) as Frame;
}

const row = (card: Frame, name: string) => card.getByRole("listitem").filter({ hasText: name });
const saveToAll = (card: Frame) => card.getByRole("button", { name: words("save_to_all"), exact: true });

test("picked in the settings, saves to Apple Passwords and Bitwarden once both are unlocked", async ({
  context,
  siteUrl,
  popupUrl,
  helperSaves,
}) => {
  const { server } = await addBitwarden(context, siteUrl, "ada@example.com", "https://vault.example.test");
  const setup = await context.newPage();
  await setup.goto(`${setupUrl}#accounts`);
  await setup.getByLabel(words("save_new_logins_to")).selectOption({ label: words("save_to_all_accounts") });
  await setup.reload();
  await expect(setup.getByLabel(words("save_new_logins_to"))).toHaveValue("all");

  const page = await context.newPage();
  await signIn(page, siteUrl, "new@example.com", "typed-pass");
  const card = await saveCard(page);
  await expect(card.getByText(words("save_all_title"))).toBeVisible();
  await expect(row(card, "Bitwarden")).toContainText(words("save_row_new"));
  await expect(row(card, "Apple Passwords")).toContainText(words("locked"));
  await expect(saveToAll(card)).toBeDisabled();
  // all of it shows: nothing is cut off at the frame's edges
  await expect
    .poll(() =>
      card.evaluate(() => {
        const { scrollWidth, scrollHeight } = document.body;
        return scrollWidth <= window.innerWidth && scrollHeight <= window.innerHeight;
      }),
    )
    .toBe(true);

  // its Unlock opens the popup to it
  await row(card, "Apple Passwords").getByRole("button").click();
  const popup = await context.newPage();
  await popup.goto(popupUrl);
  await popup.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(row(card, "Apple Passwords")).toContainText(words("save_row_new"));
  expect(server.ciphers.length).toBe(1);
  expect(helperSaves()).toEqual([]);

  await page.bringToFront();
  await saveToAll(card).click();
  await expect.poll(() => server.ciphers.length).toBe(2);
  await expect
    .poll(helperSaves)
    .toEqual([{ hostname: "localhost", username: "new@example.com", password: "typed-pass" }]);
  // each has it: the card closes by itself
  await expect.poll(() => page.frames().some((f) => f.url().includes("/save.html"))).toBe(false);
});

test.describe("two Bitwarden accounts", () => {
  test.use({ setUp: false });

  test("are told apart, updated together, and one can be left out while it's locked", async ({ context, siteUrl }) => {
    const home = await addBitwarden(context, siteUrl, "ada@home.example", "https://home.example.test");
    const work = await addBitwarden(context, siteUrl, "ada@work.example", "https://work.example.test");
    await setSettings(context, { saveNewLoginsTo: "all" });
    const page = await context.newPage();
    const revisions = () => [home, work].map(({ server }) => JSON.stringify(server.ciphers));
    const before = revisions();
    await signIn(page, siteUrl, "bw-alice@example.com", "changed-pass");
    let card = await saveCard(page);
    for (const email of ["ada@home.example", "ada@work.example"]) {
      await expect(row(card, email)).toContainText(words("save_row_changed"));
    }
    await expect(card.getByRole("button", { name: words("save_never") })).toHaveCount(0);
    await saveToAll(card).click();
    await expect.poll(() => revisions().map((now, i) => now !== before[i])).toEqual([true, true]);
    await expect.poll(() => page.frames().some((f) => f.url().includes("/save.html"))).toBe(false);

    const { send } = await extensionPage(context);
    await send({ type: "lock", account: work.account });
    await page.bringToFront();
    await signIn(page, siteUrl, "second@example.com", "typed-pass");
    card = await saveCard(page);
    await expect(row(card, "ada@work.example")).toContainText(words("locked"));
    await card.getByRole("button", { name: words("save_to_unlocked") }).click();
    await expect.poll(() => home.server.ciphers.length).toBe(2);
    await expect.poll(() => page.frames().some((f) => f.url().includes("/save.html"))).toBe(false);
    expect(work.server.ciphers.length).toBe(1);
  });
});
