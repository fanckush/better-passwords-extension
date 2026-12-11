import type { BrowserContext, Frame, Page } from "@playwright/test";
import { EXTENSION_ID } from "../../src/config.ts";
import { words } from "../support/messages.ts";
import { choose, expect, menuFrame, type StrongboxSetup, strongboxTaken, test } from "./fixtures.ts";

// Strongbox as a password manager, against a fake of its Mac app and afproxy (packages/fake-strongbox)
// that the fake companion app links, as the real one does: our manifest pointing at afproxy. Apple
// Passwords isn't set up here.

const setupUrl = `chrome-extension://${EXTENSION_ID}/setup.html`;
const PERSONAL = "6E7A1A40-1F43-4A0B-9A54-0C3C2B0F7A11";
const WORK = "9B2D7C61-3E85-4C7F-8D19-5A4E6F0B2C22";

function strongbox(overrides: Partial<StrongboxSetup> = {}): StrongboxSetup {
  return {
    databases: [
      {
        uuid: PERSONAL,
        nickName: "Personal",
        locked: false,
        entries: [{ username: "sb-alice@example.com", password: "sb-pass", url: "http://localhost" }],
      },
      {
        uuid: WORK,
        nickName: "Work",
        entries: [{ username: "sb-work@example.com", password: "work-pass", url: "http://localhost" }],
      },
    ],
    ...overrides,
  };
}

test.use({ setUp: false, companion: "ok", strongbox: strongbox() });

/** Starts adding Strongbox on the setup page, as a person would. */
async function connectStrongbox(context: BrowserContext): Promise<Page> {
  const setup = await context.newPage();
  await setup.goto(`${setupUrl}#strongbox`);
  await setup.getByRole("button", { name: words("sb_connect") }).click();
  return setup;
}

/** Adds Strongbox: done once the page asks how suggestions should show (the first manager added). */
async function addStrongbox(context: BrowserContext): Promise<Page> {
  const setup = await connectStrongbox(context);
  await expect(setup.getByRole("heading", { name: words("setup_modes_title") })).toBeVisible();
  return setup;
}

async function saveCard(page: Page): Promise<Frame> {
  await expect.poll(() => page.frames().some((f) => f.url().includes("/save.html"))).toBe(true);
  const card = page.frames().find((f) => f.url().includes("/save.html"));
  if (!card) throw new Error("no card");
  return card;
}

async function signIn(page: Page, siteUrl: string, username: string, password: string) {
  await page.goto(`${siteUrl}/signin.html`);
  await page.locator("#user").fill(username);
  await page.locator("#pass").fill(password);
  // a saved username opens the menu, which may cover the button: Enter, as a person would
  await page.locator("#pass").press("Enter");
  await expect(page.getByText("Welcome!")).toBeVisible();
}

test("adds a database per AutoFill one, and fills from the unlocked one", async ({ context, siteUrl }) => {
  const setup = await addStrongbox(context);
  // the first password manager: how suggestions show comes first
  await setup.getByRole("button", { name: words("continue") }).click();
  await expect(setup.locator(`[data-account="strongbox-${PERSONAL}"]`)).toContainText("Personal");
  await expect(setup.locator(`[data-account="strongbox-${WORK}"]`)).toContainText("Work");

  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await page.locator("#pass").click();
  const menu = await menuFrame(page);
  // Work is locked: its unlock row names it, and nothing of it is listed
  await expect(menu.getByText(words("unlock_account", { account: "Work" }))).toBeVisible();
  await expect(menu.getByText("sb-work@example.com")).toHaveCount(0);
  await choose(menu, "sb-alice@example.com");
  await expect(page.locator("#user")).toHaveValue("sb-alice@example.com");
  await expect(page.locator("#pass")).toHaveValue("sb-pass");
});

test("unlocks a locked database in Strongbox's own window, from the menu", async ({ context, siteUrl }) => {
  await addStrongbox(context);
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await page.locator("#pass").click();
  const menu = await menuFrame(page);
  await choose(menu, words("unlock_account", { account: "Work" }));
  // the fake unlocks as the window would, once the user is done there
  await expect.poll(() => strongboxTaken(context, "unlock")).toEqual([{ databaseId: WORK }]);
  await choose(await menuFrame(page), "sb-work@example.com");
  await expect(page.locator("#pass")).toHaveValue("work-pass");
});

test.describe("Strongbox closed", () => {
  test.use({ strongbox: strongbox({ running: false }) });

  test("opens Strongbox while adding it, then lists its databases", async ({ context }) => {
    const setup = await connectStrongbox(context);
    await setup.getByRole("button", { name: words("sb_open") }).click();
    await expect(setup.getByRole("button", { name: words("continue") })).toBeVisible();
  });
});

test.describe("Strongbox without Browser AutoFill", () => {
  test.use({ strongbox: strongbox({ link: "autofill-off" }) });

  test("says where to turn it on", async ({ context }) => {
    const setup = await connectStrongbox(context);
    await expect(setup.getByRole("heading", { name: words("strongbox_autofill_off") })).toBeVisible();
  });
});

test("saves a new login to Strongbox, asking on the page", async ({ context, siteUrl }) => {
  await addStrongbox(context);
  const page = await context.newPage();
  await signIn(page, siteUrl, "sb-new@example.com", "typed-pass");
  const card = await saveCard(page);
  await expect(card.getByText(words("save_password_title", { account: "Strongbox (Personal)" }))).toBeVisible();
  await card.getByRole("button", { name: words("save"), exact: true }).click();
  await expect(card.getByText(words("save_saved"))).toBeVisible();
  expect(strongboxTaken(context, "createEntry")).toMatchObject([
    { databaseId: PERSONAL, username: "sb-new@example.com", password: "typed-pass", title: "localhost" },
  ]);
});

test("gives a changed password to copy, as Strongbox can't change it", async ({ context, siteUrl }) => {
  await addStrongbox(context);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const page = await context.newPage();
  await signIn(page, siteUrl, "sb-alice@example.com", "a-new-pass");
  const card = await saveCard(page);
  await expect(card.getByText(words("save_copy_title", { account: "Strongbox (Personal)" }))).toBeVisible();
  await card.getByRole("button", { name: words("copy_password") }).click();
  await expect(card.getByRole("button", { name: words("copied") })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("a-new-pass");
  expect(strongboxTaken(context, "createEntry")).toEqual([]);
});
