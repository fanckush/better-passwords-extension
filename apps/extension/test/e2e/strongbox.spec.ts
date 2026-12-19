import type { BrowserContext, Frame, Page } from "@playwright/test";
import { EXTENSION_ID } from "../../src/config.ts";
import { words } from "../support/messages.ts";
import {
  choose,
  companionConnection,
  expect,
  menuFrame,
  type StrongboxSetup,
  strongboxTaken,
  test,
} from "./fixtures.ts";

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

/** Adds Strongbox and both its databases: done once the page asks how suggestions should show. */
async function addStrongbox(context: BrowserContext): Promise<Page> {
  const setup = await connectStrongbox(context);
  await setup.getByRole("checkbox", { name: "Personal" }).check();
  await setup.getByRole("checkbox", { name: "Work" }).check();
  await setup.getByRole("button", { name: words("sb_add"), exact: true }).click();
  await expect(setup.getByRole("heading", { name: words("setup_modes_title") })).toBeVisible();
  return setup;
}

/** The setup page's row for a database's account. */
const accountRow = (setup: Page, database: string) => setup.locator(`[data-account="strongbox-${database}"]`);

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

test("adds the databases picked, and fills from the unlocked one", async ({ context, siteUrl }) => {
  const setup = await addStrongbox(context);
  // the first password manager: how suggestions show comes first
  await setup.getByRole("button", { name: words("continue") }).click();
  await setup.getByRole("button", { name: words("not_now") }).click();
  await expect(accountRow(setup, PERSONAL)).toContainText("Personal");
  await expect(accountRow(setup, WORK)).toContainText("Work");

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

test("offers to open the app when it isn't connected here, then carries on by itself", async ({ context }) => {
  const connection = companionConnection(context);
  connection.remove();
  const setup = await connectStrongbox(context);
  await expect(setup.getByRole("heading", { name: words("sb_get_app") })).toBeVisible();
  await expect(setup.getByRole("link", { name: words("open_better_passwords") })).toHaveAttribute(
    "href",
    "betterpasswords://connect?for=strongbox",
  );
  // the app's link connected this browser
  connection.restore();
  await expect(setup.getByRole("heading", { name: words("sb_choose_title") })).toBeVisible();
});

// Add Another offers Strongbox only on a Mac
test("adds only what's picked, another database later, and removes one alone", { tag: "@mac" }, async ({ context }) => {
  const setup = await connectStrongbox(context);
  // two can be added: nothing is picked for the user
  const add = setup.getByRole("button", { name: words("sb_add"), exact: true });
  await expect(add).toBeDisabled();
  await setup.getByRole("checkbox", { name: "Work" }).check();
  await add.click();
  await setup.getByRole("button", { name: words("continue") }).click();
  await setup.getByRole("button", { name: words("not_now") }).click();
  await expect(accountRow(setup, WORK)).toBeVisible();
  await expect(accountRow(setup, PERSONAL)).toHaveCount(0);

  // Add Another says one is left, and goes straight to it, picked as the only one
  const another = setup.locator("button.provider", { hasText: "Strongbox" });
  await expect(another).toContainText(words("sb_not_added_one", { count: "1" }));
  await another.click();
  await expect(setup.getByRole("checkbox", { name: "Personal" })).toBeChecked();
  // the one added already is listed with a check, not a checkbox
  await expect(setup.getByRole("checkbox", { name: "Work" })).toHaveCount(0);
  await expect(setup.locator(".database.done", { hasText: "Work" }).getByText(words("setup_added"))).toBeVisible();
  await setup.getByRole("button", { name: words("sb_add"), exact: true }).click();
  await expect(accountRow(setup, PERSONAL)).toBeVisible();
  await expect(accountRow(setup, WORK)).toBeVisible();

  // removing one leaves the other, and it doesn't come back
  await setup.getByRole("button", { name: words("setup_remove_account", { account: "Strongbox Work" }) }).click();
  await setup.getByRole("button", { name: words("remove"), exact: true }).click();
  await expect(accountRow(setup, WORK)).toHaveCount(0);
  await setup.reload();
  await expect(accountRow(setup, PERSONAL)).toBeVisible();
  await expect(accountRow(setup, WORK)).toHaveCount(0);
});

test.describe("a database with AutoFill off", () => {
  test.use({
    strongbox: strongbox({
      databases: [
        { uuid: PERSONAL, nickName: "Personal", locked: false, entries: [] },
        { uuid: WORK, nickName: "Work", autoFillEnabled: false, entries: [] },
      ],
    }),
  });

  test("is listed, but can't be picked until it's on", async ({ context }) => {
    const setup = await connectStrongbox(context);
    await expect(setup.getByRole("checkbox", { name: "Personal" })).toBeChecked();
    const work = setup.getByRole("checkbox", { name: /^Work/ });
    await expect(work).toBeDisabled();
    await expect(setup.getByText(words("sb_turn_on_to_add"))).toBeVisible();
  });
});

test.describe("Strongbox closed", () => {
  test.use({ strongbox: strongbox({ running: false }) });

  test("opens Strongbox while adding it, then lists its databases", async ({ context }) => {
    const setup = await connectStrongbox(context);
    await setup.getByRole("button", { name: words("sb_open") }).click();
    await expect(setup.getByRole("heading", { name: words("sb_choose_title") })).toBeVisible();
  });
});

test.describe("Strongbox without Browser AutoFill", () => {
  test.use({ strongbox: strongbox({ link: "autofill-off" }) });

  test("says where to turn it on", async ({ context }) => {
    const setup = await connectStrongbox(context);
    await expect(setup.getByRole("heading", { name: words("sb_autofill_off_title") })).toBeVisible();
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
