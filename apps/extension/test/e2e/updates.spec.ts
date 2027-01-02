import type { BrowserContext, Worker } from "@playwright/test";
import { words } from "../support/messages.ts";
import { choose, expect, menuFrame, reopened, test } from "./fixtures.ts";

// The browser's part (it downloaded an update, the user is away) is played in the background. The
// extension really restarts itself, and it's the same version that starts again.

type Event = { dispatch(...args: unknown[]): void };
type Chrome = {
  runtime: { onUpdateAvailable: Event };
  alarms: { onAlarm: Event };
  idle: { queryState: () => Promise<string> };
};

const worker = async (context: BrowserContext): Promise<Worker> =>
  context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));

const updateDownloaded = async (context: BrowserContext) =>
  (await worker(context)).evaluate(() => {
    (globalThis as unknown as { chrome: Chrome }).chrome.runtime.onUpdateAvailable.dispatch({ version: "9.9.9" });
  });

/** The next look at whether the update can go in, with the user there or not. */
const nextLook = async (context: BrowserContext, state: "active" | "idle") =>
  (await worker(context)).evaluate((state) => {
    const { chrome } = globalThis as unknown as { chrome: Chrome };
    chrome.idle.queryState = async () => state;
    chrome.alarms.onAlarm.dispatch({ name: "keep-alive" });
  }, state);

test.describe("an update of the extension, connecting without asking", () => {
  test.use({ companion: "quiet" });

  test("installs while the user is away, and passwords still fill", async ({ context, siteUrl, popupUrl }) => {
    const popup = await context.newPage();
    await popup.goto(popupUrl);
    await expect(popup.getByText(words("popup_open_website"))).toBeVisible();
    await updateDownloaded(context);
    await popup.reload();
    await expect(popup.getByText(words("popup_version_available", { version: "9.9.9" }))).toBeVisible();
    await expect(popup.getByText(words("popup_updating_locks"))).toHaveCount(0);
    // not under the user's eyes: with the popup open, or while they're there
    await nextLook(context, "idle");
    await popup.close();
    await nextLook(context, "active");
    const before = await worker(context);
    await before.evaluate(() => new Promise((done) => setTimeout(done, 300)));

    expect(context.serviceWorkers()).toContain(before);
    const restarted = new Promise((done) => before.once("close", done));
    await nextLook(context, "idle");
    await restarted;

    const again = await reopened(context);
    const page = await again.newPage();
    await page.goto(`${siteUrl}/login.html`);
    await page.locator("#pass").click();
    await choose(await menuFrame(page), "e2e-user");
    await expect(page.locator("#pass")).toHaveValue("e2e-pass");
    await again.close();
  });
});

test.describe("an update of the extension, where unlocking asks", () => {
  test.use({ companion: "ok" });

  test("waits, and says that updating locks", async ({ context, popupUrl }) => {
    const popup = await context.newPage();
    await popup.goto(popupUrl);
    await expect(popup.getByText(words("popup_open_website"))).toBeVisible();
    await updateDownloaded(context);
    await popup.close();
    const background = await worker(context);
    await nextLook(context, "idle");
    await background.evaluate(() => new Promise((done) => setTimeout(done, 500)));
    expect(context.serviceWorkers()).toContain(background);
    const again = await context.newPage();
    await again.goto(popupUrl);
    await expect(again.getByText(words("popup_updating_locks"))).toBeVisible();
  });
});

test.describe("an update of the Mac app it can't install itself", () => {
  test.use({ companion: "update" });

  test("is on the popup's home", async ({ context, popupUrl }) => {
    const popup = await context.newPage();
    await popup.goto(popupUrl);
    const card = popup.locator(".app-update");
    await expect(card).toContainText(words("popup_version_available", { version: "9.9.9" }));
    await expect(card.getByRole("button", { name: words("update") })).toBeVisible();
  });
});
