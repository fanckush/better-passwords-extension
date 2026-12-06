import type { Frame, Page } from "@playwright/test";
import { words } from "../test/support/messages.ts";
import { choose, expect, menuFrame, PAIRING_CODE, requestFill, test } from "./fixtures.ts";

// Sign-in forms in the page's own top layer (#40). A modal dialog makes everything outside it
// inert, so a menu at the end of <html> drew on top but let clicks through to the dialog. A page's
// popover="auto" closed as soon as the menu was clicked. The menu goes inside them instead.

const holders = [
  ["dialog", "a modal dialog"],
  ["popover", "a popover"],
  ["component", "a web component's modal dialog"],
] as const;

async function unlockedMenu(page: Page): Promise<Frame> {
  await page.locator("#pass").click();
  const menu = await menuFrame(page);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(menu.getByText("e2e-user")).toBeVisible();
  return menu;
}

/** Whether the page's dialog or popover holding the form is still open. */
function holderOpen(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const holder = document.getElementById("holder") as HTMLElement & { dialog?: HTMLDialogElement };
    return holder.dialog?.open ?? (holder instanceof HTMLDialogElement ? holder.open : holder.matches(":popover-open"));
  });
}

for (const [where, name] of holders) {
  test(`fills from the menu on a sign-in in ${name}`, async ({ context, siteUrl }) => {
    const page = await context.newPage();
    await page.goto(`${siteUrl}/top-layer.html?in=${where}`);
    const menu = await unlockedMenu(page);
    await choose(menu, "e2e-user");
    await expect(page.locator("#user")).toHaveValue("e2e-user");
    await expect(page.locator("#pass")).toHaveValue("e2e-pass");
    expect(await holderOpen(page)).toBe(true);
  });
}

for (const [where, name] of holders) {
  test(`Escape closes the menu, not ${name} around it`, async ({ context, siteUrl }) => {
    const page = await context.newPage();
    await page.goto(`${siteUrl}/top-layer.html?in=${where}`);
    await unlockedMenu(page);
    await page.locator("#pass").press("Escape");
    await expect(page.locator("app-autofill-menu")).toHaveCount(0);
    expect(await holderOpen(page)).toBe(true);
    // with no menu, Escape is the page's again
    await page.locator("#pass").press("Escape");
    await expect.poll(() => holderOpen(page)).toBe(false);
  });
}

test("closes the menu with the dialog holding its field", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/top-layer.html`);
  await unlockedMenu(page);
  await page.evaluate(() => (document.getElementById("holder") as HTMLDialogElement).close());
  await expect(page.locator("app-autofill-menu")).toHaveCount(0);
});

test.describe("with a popover of the page's open before the menu", () => {
  /** An empty popover the page keeps open (as conform.tools does), opened before the menu: below it. */
  async function withVeil(page: Page, siteUrl: string) {
    await page.goto(`${siteUrl}/login.html`);
    await page.evaluate(() => {
      const veil = document.createElement("div");
      veil.id = "veil";
      veil.popover = "manual";
      veil.style.cssText = "inset: 0; width: 0; height: 0; margin: 0; border: 0; padding: 0; pointer-events: none";
      document.body.append(veil);
      veil.showPopover();
    });
  }

  test("fills: the popover is below the menu", async ({ context, siteUrl }) => {
    const page = await context.newPage();
    await withVeil(page, siteUrl);
    const menu = await unlockedMenu(page);
    await choose(menu, "e2e-user");
    await expect(page.locator("#pass")).toHaveValue("e2e-pass");
  });

  test("refuses to fill once the popover comes back above the menu", async ({ context, siteUrl }) => {
    const page = await context.newPage();
    await withVeil(page, siteUrl);
    const menu = await unlockedMenu(page);
    // see-through and taking no clicks, over the whole page: only its place in the top layer changed
    await page.evaluate(() => {
      const veil = document.getElementById("veil") as HTMLElement;
      veil.hidePopover();
      veil.style.cssText =
        "inset: 0; width: 100vw; height: 100vh; margin: 0; border: 0; pointer-events: none; background: white";
      veil.showPopover();
    });
    await page.waitForTimeout(600);
    await requestFill(menu);
    await page.waitForTimeout(500);
    await expect(page.locator("#pass")).toHaveValue("");
  });
});
