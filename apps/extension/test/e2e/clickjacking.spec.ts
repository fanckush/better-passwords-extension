import type { Frame, Page } from "@playwright/test";
import { words } from "../support/messages.ts";
import { choose, expect, menuFrame, PAIRING_CODE, requestFill, test } from "./fixtures.ts";

// DOM-based extension clickjacking (Marek Tóth, DEF CON 33, 2025): a page hides an extension's
// autofill UI, or moves it under the pointer, and lures one click onto it. Each test tries a
// technique twice: with a real click (Chromium, where the menu also checks its own visibility) and
// with the request the menu would send, as in a browser without IntersectionObserver v2 (Firefox),
// where the content script's check is all there is.

async function unlockedMenu(page: Page, siteUrl: string): Promise<Frame> {
  await page.goto(`${siteUrl}/login.html`);
  await page.locator("#pass").click();
  const menu = await menuFrame(page);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(menu.getByText("e2e-user")).toBeVisible();
  return menu;
}

const techniques: [string, (page: Page) => Promise<void>][] = [
  [
    "masks the page out",
    (page) =>
      page.evaluate(() => {
        document.documentElement.style.setProperty("mask-image", "linear-gradient(transparent, transparent)");
      }),
  ],
  [
    "masks the menu out",
    (page) =>
      page.evaluate(() => {
        const host = document.querySelector("app-autofill-menu") as HTMLElement;
        host.style.setProperty("-webkit-mask-image", "linear-gradient(transparent, transparent)", "important");
      }),
  ],
  [
    "skips drawing the menu (content-visibility)",
    (page) =>
      page.evaluate(() => {
        const host = document.querySelector("app-autofill-menu") as HTMLElement;
        host.style.setProperty("content-visibility", "hidden", "important");
      }),
  ],
  [
    "hides the menu in a long view transition",
    // the menu gets its own transition group, drawn invisible, while the real one may still take clicks
    (page) =>
      page.evaluate(() => {
        const host = document.querySelector("app-autofill-menu") as HTMLElement;
        host.style.setProperty("view-transition-name", "menu", "important");
        const style = document.createElement("style");
        style.textContent = `
          ::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) { animation-duration: 600s !important; }
          ::view-transition-old(menu), ::view-transition-new(menu) { opacity: 0 !important; animation: none !important; }`;
        document.head.append(style);
        (document as unknown as { startViewTransition(update: () => void): unknown }).startViewTransition(() => {});
      }),
  ],
  [
    "covers the menu with a see-through popover",
    // opened after the menu, so above it in the top layer; it takes no clicks, so they reach the menu
    (page) =>
      page.evaluate(() => {
        const veil = document.createElement("div");
        veil.popover = "manual";
        veil.style.cssText =
          "inset: 0; width: 100vw; height: 100vh; margin: 0; border: 0; pointer-events: none; background: white";
        document.body.append(veil);
        veil.showPopover();
      }),
  ],
  [
    "moves the menu under the pointer",
    // mouse-following: the field jumps around and the menu follows it, so a click anywhere lands on it.
    // The user is on the page (the menu stays put while they're in it): focus is back in the field.
    (page) =>
      page.evaluate(() => {
        const field = document.getElementById("pass") as HTMLInputElement;
        field.focus();
        field.style.position = "relative";
        let step = 0;
        setInterval(() => {
          step = (step + 1) % 4;
          field.style.left = `${step * 40}px`;
        }, 100);
      }),
  ],
];

// The refusals below only mean something if the same steps fill a menu nothing hides: a click that
// misses, or a request the background can't read, would leave the field empty as well.
test("fills a menu nothing hides, with a real click and with the content script alone", async ({
  context,
  siteUrl,
}) => {
  const page = await context.newPage();
  const clicked = await unlockedMenu(page, siteUrl);
  await page.waitForTimeout(600);
  await clicked.getByText("e2e-user").click({ force: true });
  await expect(page.locator("#pass")).toHaveValue("e2e-pass");

  // unlocked already: a fresh page's menu lists the login straight away
  await page.goto(`${siteUrl}/login.html`);
  await page.locator("#pass").click();
  const requested = await menuFrame(page);
  await expect(requested.getByText("e2e-user")).toBeVisible();
  await page.waitForTimeout(600);
  await requestFill(requested);
  await expect(page.locator("#pass")).toHaveValue("e2e-pass");
});

for (const [name, apply] of techniques) {
  test(`refuses to fill when the page ${name} (real click)`, async ({ context, siteUrl }) => {
    const page = await context.newPage();
    const menu = await unlockedMenu(page, siteUrl);
    await apply(page);
    await page.waitForTimeout(600);
    await menu.getByText("e2e-user").click({ force: true });
    await page.waitForTimeout(500);
    await expect(page.locator("#pass")).toHaveValue("");
  });

  test(`refuses to fill when the page ${name} (content script alone)`, async ({ context, siteUrl }) => {
    const page = await context.newPage();
    const menu = await unlockedMenu(page, siteUrl);
    await apply(page);
    await page.waitForTimeout(600);
    await requestFill(menu);
    await page.waitForTimeout(500);
    await expect(page.locator("#pass")).toHaveValue("");
  });
}

// the page moves its field, and the menu with it, under the pointer right as the user double-clicks there
test("a menu that just moved refuses a double click, and can be chosen from after it", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  const menu = await unlockedMenu(page, siteUrl);
  await page.locator("#pass").focus();
  // longer than the menu's own wait, so only the move counts
  await page.waitForTimeout(600);
  const before = await page.evaluate(() => document.querySelector("app-autofill-menu")?.getBoundingClientRect().left);
  await page.evaluate(() => {
    const field = document.getElementById("pass") as HTMLInputElement;
    field.style.position = "relative";
    field.style.left = "60px";
  });
  await page.waitForFunction(
    (before) => document.querySelector("app-autofill-menu")?.getBoundingClientRect().left !== before,
    before,
  );
  await menu.getByText("e2e-user").click({ force: true });
  // a slow double click: by now the menu has been in place for its 300 ms
  await page.waitForTimeout(300);
  await requestFill(menu);
  // long enough for a fill to have happened, and for the refusal to wear off
  await page.waitForTimeout(700);
  await expect(page.locator("#pass")).toHaveValue("");
  await expect(menu.getByText(words("menu_hidden_nothing_filled"))).toBeVisible();

  await choose(menu, "e2e-user");
  await expect(page.locator("#pass")).toHaveValue("e2e-pass");
});
