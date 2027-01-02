import type { Page } from "@playwright/test";
import { EXTENSION_ID } from "../../src/config.ts";
import { words } from "../support/messages.ts";
import { choose, expect, extensionPage, menuFrame, PAIRING_CODE, requestFill, test } from "./fixtures.ts";

test("unlocks from the inline menu and fills the form", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await page.locator("#pass").click();

  // locked: the menu offers to unlock, and the code is typed inside the extension's own frame
  const menu = await menuFrame(page);
  await choose(menu, words("menu_unlock_passwords"));
  // the code box and "Show Code Again" fit: nothing to scroll
  await expect(menu.getByText(words("show_code_again"))).toBeVisible();
  await page.waitForTimeout(300);
  expect(
    await menu.evaluate(() => {
      const panel = document.getElementById("menu") as HTMLElement;
      return panel.scrollHeight - panel.clientHeight;
    }),
  ).toBeLessThanOrEqual(0);
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);

  await choose(menu, "e2e-user");
  await expect(page.locator("#user")).toHaveValue("e2e-user");
  await expect(page.locator("#pass")).toHaveValue("e2e-pass");
  await expect(page.locator("#newsletter-email")).toHaveValue("");
  // filled and done: no field is left focused
  await expect(page.locator("#pass")).not.toBeFocused();
  await expect(page.locator("#user")).not.toBeFocused();
});

for (const field of ["#user", "#pass"]) {
  test(`offers saved logins on ${field} of a sign-in without a form, next to a hidden sign-up`, async ({
    context,
    siteUrl,
  }) => {
    const page = await context.newPage();
    await page.goto(`${siteUrl}/auth-tabs.html`);
    await page.locator(field).click();
    const menu = await menuFrame(page);
    await choose(menu, words("menu_unlock_passwords"));
    await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
    await choose(menu, "e2e-user");
    await expect(page.locator("#user")).toHaveValue("e2e-user");
    await expect(page.locator("#pass")).toHaveValue("e2e-pass");
    await expect(page.locator("#new-email")).toHaveValue("");
    await expect(page.locator("#new-pass")).toHaveValue("");
  });
}

test("moving to the next field opens a fresh menu that still fills", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await page.locator("#user").click();
  let menu = await menuFrame(page);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(menu.getByText("e2e-user")).toBeVisible();

  // Tab to the password field: the old frame is replaced, so the menu gets its full height back
  // and a new nonce that the content script accepts
  const first = menu;
  await page.locator("#user").focus();
  await page.keyboard.press("Tab");
  await expect.poll(() => page.frames().some((f) => f.url().includes("/menu.html#") && f !== first)).toBe(true);
  menu = await menuFrame(page);
  await expect(menu.getByText(words("open_account", { account: words("apple_passwords") }))).toBeVisible();
  const height = await page.locator("app-autofill-menu").evaluate((el) => el.getBoundingClientRect().height);
  expect(height).toBeGreaterThan(70);

  await choose(menu, "e2e-user");
  await expect(page.locator("#pass")).toHaveValue("e2e-pass");
});

test("a site without saved logins says so on every focus, not only after unlocking", async ({ context, siteUrl }) => {
  // the vault has logins for localhost only; 127.0.0.1 is the same page with none
  const page = await context.newPage();
  await page.goto(`${siteUrl.replace("localhost", "127.0.0.1")}/login.html`);
  await page.locator("#pass").click();
  let menu = await menuFrame(page);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(menu.getByText(words("no_saved_passwords", { site: "127.0.0.1" }))).toBeVisible();

  await page.keyboard.press("Escape");
  await page.locator("#user").click();
  menu = await menuFrame(page);
  await expect(menu.getByText(words("no_saved_passwords", { site: "127.0.0.1" }))).toBeVisible();
});

test("a site without saved logins shows nothing on focus alone, until the field is clicked", async ({
  context,
  siteUrl,
}) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl.replace("localhost", "127.0.0.1")}/login.html`);
  await page.locator("#pass").click();
  const first = await menuFrame(page);
  await choose(first, words("menu_unlock_passwords"));
  await first.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(first.getByText(words("no_saved_passwords", { site: "127.0.0.1" }))).toBeVisible();

  // focus without a click (autofocus, Tab): the menu opens hidden, with nothing on screen
  await page.keyboard.press("Escape");
  await page.locator("#user").focus();
  await expect
    .poll(() => page.frames().some((f) => f.url().includes("/menu.html#") && f !== first && !f.isDetached()))
    .toBe(true);
  await page.waitForTimeout(500);
  const visibility = () =>
    page.locator("app-autofill-menu").evaluate((el) => getComputedStyle(el).visibility, undefined, { timeout: 1_000 });
  expect(await visibility()).toBe("hidden");

  // a click in the field asks for it: the empty state shows, so the extension isn't taken for broken
  await page.locator("#user").click();
  const menu = await menuFrame(page);
  await expect(menu.getByText(words("no_saved_passwords", { site: "127.0.0.1" }))).toBeVisible();
  expect(await visibility()).toBe("visible");
});

test("clicking the field's label keeps its menu open", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await page.locator("#pass").click();
  const menu = await menuFrame(page);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(menu.getByText("e2e-user")).toBeVisible();

  await page.locator("label", { hasText: "Password" }).click({ position: { x: 5, y: 5 } });
  await page.waitForTimeout(500);
  // the same menu, not one closed and opened again
  await expect(page.locator("#pass")).toBeFocused();
  expect(menu.isDetached()).toBe(false);
  expect(page.frames().filter((f) => f.url().includes("/menu.html#"))).toEqual([menu]);
  await expect(menu.getByText("e2e-user")).toBeVisible();
});

test("arrow keys move between the field and the menu", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await page.locator("#pass").click();
  const menu = await menuFrame(page);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(menu.getByText("e2e-user")).toBeVisible();

  await page.locator("#pass").focus();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("option", { name: /e2e-user/ })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(page.locator("#pass")).toBeFocused();
  // the menu stays open, and ↓ goes back into it
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("option", { name: /e2e-user/ })).toBeFocused();
});

test("opens the Passwords app for the current site", async ({ context, siteUrl, passwordsAppLaunches }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await page.locator("#pass").click();
  const menu = await menuFrame(page);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);

  await choose(menu, words("open_account", { account: words("apple_passwords") }));
  await expect.poll(passwordsAppLaunches).toEqual([siteUrl]);
  await expect.poll(() => page.locator("app-autofill-menu").count()).toBe(0);
});

test("Escape before the menu has opened keeps it closed until the user asks again", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  // focused and pressed at once: the background hasn't said what to offer yet
  await page.locator("#pass").press("Escape");
  await page.waitForTimeout(1_000);
  await expect(page.locator("app-autofill-menu")).toBeHidden();
  await page.locator("#pass").click();
  await menuFrame(page);
});

test("Escape closes the menu and keeps it closed until the user asks again", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await page.locator("#pass").click();
  const menu = await menuFrame(page);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(menu.getByText("e2e-user")).toBeVisible();

  await page.locator("#pass").focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  await expect(page.locator("#pass")).toBeFocused();
  await page.waitForTimeout(300);
  expect(await page.locator("app-autofill-menu").count()).toBe(0);

  // ↓ in the field brings it back
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => page.locator("app-autofill-menu").count()).toBe(1);
});

// the click takes the focus off the field, which then shrinks: the menu must not move from under it, as
// one that just moved fills nothing (report of a router's sign-in)
test("fills a field that's taller while it has the focus", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await page.addStyleTag({ content: "#pass:focus { border-bottom-width: 6px }" });
  await page.locator("#pass").click();
  const menu = await menuFrame(page);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(menu.getByText("e2e-user")).toBeVisible();
  // back in the field: after unlocking, the focus was in the menu, which is in place already
  await page.locator("#pass").click();
  await choose(menu, "e2e-user");
  await expect(page.locator("#pass")).toHaveValue("e2e-pass");
});

test("refuses to fill when the page makes the menu transparent", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await page.locator("#pass").click();
  const menu = await menuFrame(page);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(menu.getByText("e2e-user")).toBeVisible();

  // a clickjacking page fades everything out, hoping the user clicks blindly
  await page.evaluate(() => {
    document.documentElement.style.opacity = "0.1";
  });
  await menu.getByText("e2e-user").click({ force: true });
  await page.waitForTimeout(500);
  await expect(page.locator("#pass")).toHaveValue("");
});

test("refuses to fill when the page reveals a hidden menu only as the click lands", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await page.locator("#pass").click();
  const menu = await menuFrame(page);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(menu.getByText("e2e-user")).toBeVisible();

  // the page keeps the menu invisible, then shows it again the moment focus moves into it
  await page.evaluate(() => {
    document.documentElement.style.opacity = "0";
  });
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    document.documentElement.style.opacity = "1";
  });
  // Where the menu page can't track its own visibility (Firefox), the click itself would count,
  // so send the request it would send. The content script saw the menu hidden moments ago, so it
  // refuses, and closes the menu.
  await requestFill(menu);
  await expect.poll(() => page.locator("app-autofill-menu").count()).toBe(0);
  await expect(page.locator("#pass")).toHaveValue("");
});

test("a page can't frame the menu at its well-known address", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  // Chromium serves menu.html only at a per-session address, which pages never learn
  await page.evaluate((url) => {
    const frame = document.createElement("iframe");
    frame.src = `${url}#nonce=forged&mode=logins`;
    frame.id = "forged";
    document.body.append(frame);
  }, `chrome-extension://${EXTENSION_ID}/menu.html`);
  await page.waitForTimeout(1_000);
  await expect(page.frameLocator("#forged").locator("#menu")).toHaveCount(0);
});

test("refuses everything a copy of the menu without our nonce asks", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  // unlock through the real menu first, so a fill would otherwise succeed
  await page.locator("#pass").click();
  const menu = await menuFrame(page);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(menu.getByText("e2e-user")).toBeVisible();

  // a copy of menu.html with a made-up nonce, as a page that found its address could frame it
  // (Firefox has no per-session address): it lists nothing
  const forged = await context.newPage();
  await forged.goto(`chrome-extension://${EXTENSION_ID}/menu.html#nonce=forged&mode=logins`);
  await expect(forged.getByText("wasn't opened by Better Passwords")).toBeVisible();
  await expect(forged.getByText("e2e-user")).toHaveCount(0);

  // Nor does anything it asks get through, as an accepted click would ask it: no password is
  // fetched, and no setting changes (turning on Hide My Email would reserve addresses later).
  const replies = await forged.evaluate(async () => {
    type Runtime = { runtime: { sendMessage(message: unknown): Promise<unknown> } };
    const { chrome } = globalThis as unknown as { chrome: Runtime };
    const ask = (message: object) => chrome.runtime.sendMessage({ ...message, menuNonce: "forged" });
    return [
      await ask({ type: "fill-from-menu", nonce: "forged", username: "e2e-user" }),
      await ask({ type: "enable-hide-my-email", nonce: "forged" }),
      await ask({ type: "list-logins" }),
    ];
  });
  for (const reply of replies) {
    expect(reply).toEqual({ ok: false, error: words("error_menu_not_ours") });
  }
  await expect(page.locator("#pass")).toHaveValue("");

  const { send } = await extensionPage(context);
  expect(await send({ type: "get-settings" })).toMatchObject({ hideMyEmail: false });
});

test("a long list of logins scrolls inside the menu", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await page.locator("#pass").click();
  const menu = await menuFrame(page);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(menu.getByText("e2e-user")).toBeVisible();
  // make the list longer than the menu's cap, as on a site with many saved logins
  await menu.evaluate(() => {
    const panel = document.getElementById("menu") as HTMLElement;
    const row = panel.querySelector(".row") as HTMLElement;
    for (let i = 0; i < 15; i++) panel.prepend(row.cloneNode(true));
  });
  const scrolled = await menu.evaluate(async () => {
    const panel = document.getElementById("menu") as HTMLElement;
    panel.scrollTop = 200;
    return { scrollTop: panel.scrollTop, overflows: panel.scrollHeight > panel.clientHeight };
  });
  expect(scrolled.overflows).toBe(true);
  expect(scrolled.scrollTop).toBeGreaterThan(0);
});

test.describe("with more logins than the menu shows at once", () => {
  test.use({
    // Playwright reads a bare array here as [value, options], so the list goes in a pair of its own
    vaultEntries: [
      Array.from({ length: 24 }, (_, i) => ({
        hostname: "localhost",
        username: `user${String(i).padStart(2, "0")}@example.com`,
        password: `pass-${i}`,
      })),
      { scope: "test" },
    ],
  });

  /** The menu of a page opened once unlocked, its password field `top` px down: focus is in the field, not in the menu. */
  async function openMenu(page: Page, siteUrl: string, top: number) {
    await page.goto(`${siteUrl}/login.html`);
    await page.locator("#pass").click();
    const locked = await menuFrame(page);
    await choose(locked, words("menu_unlock_passwords"));
    await locked.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
    await expect(locked.getByText("user00@example.com")).toBeAttached();
    await page.reload();
    await page.locator("#pass").evaluate((field, top) => {
      field.style.cssText = `position: absolute; top: ${top}px; margin: 0`;
    }, top);
    await page.locator("#pass").click();
    return menuFrame(page);
  }

  test("fills the login clicked after scrolling the list", async ({ context, siteUrl }) => {
    const page = await context.newPage();
    const menu = await openMenu(page, siteUrl, 100);
    const host = await page.locator("app-autofill-menu").boundingBox();
    if (!host) throw new Error("the menu isn't drawn");
    const [x, y] = [host.x + 100, host.y + 120];
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, 400);
    const scrolled = () => menu.evaluate(() => document.getElementById("menu")?.scrollTop);
    await expect.poll(scrolled).toBe(400);
    const pointed = await menu.evaluate(
      (y) => document.elementFromPoint(100, y)?.closest(".row")?.querySelector(".title")?.textContent,
      120,
    );
    expect(pointed).toMatch(/^user(09|1\d)@/);
    // held for a moment, as a person does: the list must not move under the pointer meanwhile
    await page.mouse.down();
    await page.waitForTimeout(60);
    await page.mouse.up();
    await expect(page.locator("#user")).toHaveValue(pointed ?? "");
  });

  for (const { where, top, height, above } of [
    { where: "under its field", top: 160, height: 460, above: false },
    { where: "above its field", top: 260, height: 460, above: true },
  ]) {
    test(`shrinks to the room ${where} in a short window, and fills`, async ({ context, siteUrl }) => {
      const page = await context.newPage();
      await page.setViewportSize({ width: 900, height });
      const menu = await openMenu(page, siteUrl, top);
      const host = await page.locator("app-autofill-menu").boundingBox();
      const field = await page.locator("#pass").boundingBox();
      if (!host || !field) throw new Error("the menu or its field isn't drawn");
      expect(host.y).toBeGreaterThanOrEqual(0);
      expect(host.y + host.height).toBeLessThanOrEqual(height);
      expect(host.y < field.y).toBe(above);
      await choose(menu, "user01@example.com");
      await expect(page.locator("#user")).toHaveValue("user01@example.com");
    });
  }

  test("moves above its field when the logins don't fit where it was unlocked", async ({ context, siteUrl }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 900, height: 600 });
    await page.goto(`${siteUrl}/login.html`);
    await page.locator("#pass").evaluate((field) => {
      field.style.cssText = "position: absolute; top: 400px; margin: 0";
    });
    await page.locator("#pass").click();
    const menu = await menuFrame(page);
    await choose(menu, words("menu_unlock_passwords"));
    await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
    await choose(menu, "user01@example.com");
    await expect(page.locator("#user")).toHaveValue("user01@example.com");
  });
});

test("an open menu follows an unlock and a lock done in the popup", async ({ context, siteUrl, popupUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/login.html`);
  await page.locator("#pass").click();
  const menu = await menuFrame(page);
  await expect(menu.getByText(words("menu_unlock_passwords"))).toBeVisible();

  // the code typed into the popup instead of the menu
  const popup = await context.newPage();
  await popup.goto(popupUrl);
  await popup.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await expect(menu.getByText("e2e-user")).toBeVisible();

  await popup.getByRole("button", { name: words("lock") }).click();
  await expect(menu.getByText(words("menu_unlock_passwords"))).toBeVisible();
});

test("without room under the field, opens above it, listed bottom-up and entered with ↑", async ({
  context,
  siteUrl,
}) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/low.html`);
  await page.locator("#pass").click();
  const menu = await menuFrame(page);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  const login = menu.getByRole("option", { name: /e2e-user/ });
  const openApp = menu.getByRole("option", { name: /Open Apple Passwords/ });
  await expect(login).toBeVisible();
  const [field, host] = await Promise.all([
    page.locator("#pass").boundingBox(),
    page.locator("app-autofill-menu").boundingBox(),
  ]);
  expect(field && host && host.y + host.height <= field.y).toBe(true);
  // the login sits nearest the field, at the bottom
  const [loginBox, openAppBox] = await Promise.all([login.boundingBox(), openApp.boundingBox()]);
  expect(loginBox && openAppBox && loginBox.y > openAppBox.y).toBe(true);

  await page.locator("#pass").click();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("#pass")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(login).toBeFocused();
  // ↓ heads back toward the field
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("#pass")).toBeFocused();
});

test.describe("typing a username", () => {
  test.use({
    // Playwright reads a bare array here as [value, options], so the list goes in a pair of its own
    vaultEntries: [
      [
        { hostname: "localhost", username: "alice@example.com", password: "alice-pass" },
        { hostname: "localhost", username: "alex@example.com", password: "alex-pass" },
        { hostname: "localhost", username: "bob@example.com", password: "bob-pass" },
      ],
      { scope: "test" },
    ],
  });

  async function unlockedMenu(page: Page, siteUrl: string) {
    await page.goto(`${siteUrl}/login.html`);
    await page.locator("#user").click();
    const menu = await menuFrame(page);
    await choose(menu, words("menu_unlock_passwords"));
    await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
    await expect(menu.getByText("bob@example.com")).toBeVisible();
    await page.locator("#user").click();
    return menu;
  }

  test("narrows the menu to the logins it starts", async ({ context, siteUrl }) => {
    const page = await context.newPage();
    const menu = await unlockedMenu(page, siteUrl);
    await page.locator("#user").pressSequentially("AL");
    await expect(menu.getByText("alice@example.com")).toBeVisible();
    await expect(menu.getByText("alex@example.com")).toBeVisible();
    await expect(menu.getByText("bob@example.com")).toHaveCount(0);

    // nothing starts with "alx": the menu gets out of the way, and comes back on Backspace
    await page.locator("#user").press("x");
    await expect(page.locator("app-autofill-menu")).toBeHidden();
    await page.locator("#user").press("Backspace");
    await expect(page.locator("app-autofill-menu")).toBeVisible();
    await choose(menu, "alex@example.com");
    await expect(page.locator("#user")).toHaveValue("alex@example.com");
    await expect(page.locator("#pass")).toHaveValue("alex-pass");
  });

  test("lists the login last filled on the site first, marked Last used", async ({ context, siteUrl }) => {
    const page = await context.newPage();
    let menu = await unlockedMenu(page, siteUrl);
    const usernames = async () => (await menu.locator(".row .title").allTextContents()).filter((t) => t.includes("@"));
    expect(await usernames()).toEqual(["alice@example.com", "alex@example.com", "bob@example.com"]);
    await expect(menu.getByText(words("last_used"))).toHaveCount(0);
    await choose(menu, "bob@example.com");
    await expect(page.locator("#pass")).toHaveValue("bob-pass");

    await page.reload();
    await page.locator("#user").click();
    menu = await menuFrame(page);
    await expect(menu.getByText("bob@example.com")).toBeVisible();
    expect(await usernames()).toEqual(["bob@example.com", "alice@example.com", "alex@example.com"]);
    await expect(menu.locator(".row").first().getByText(words("last_used"))).toBeVisible();

    // typed past it: the others are left, unmarked
    await page.locator("#user").pressSequentially("al");
    await expect(menu.getByText("bob@example.com")).toHaveCount(0);
    await expect(menu.getByText(words("last_used"))).toHaveCount(0);
  });

  test("ignores text the page puts in the field", async ({ context, siteUrl }) => {
    const page = await context.newPage();
    const menu = await unlockedMenu(page, siteUrl);
    await page.locator("#user").evaluate((field: HTMLInputElement) => {
      field.value = "zzz";
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.waitForTimeout(300);
    await expect(page.locator("app-autofill-menu")).toBeVisible();
    await expect(menu.getByText("alice@example.com")).toBeVisible();
    await expect(menu.getByText("bob@example.com")).toBeVisible();
  });

  test("ignores text the page puts in the field as the menu opens, or as if it was typed", async ({
    context,
    siteUrl,
  }) => {
    const page = await context.newPage();
    await unlockedMenu(page, siteUrl);
    await page.reload();
    await page.locator("#user").evaluate((field: HTMLInputElement) => {
      field.focus();
      field.value = "zzz";
    });
    const menu = await menuFrame(page);
    await expect(menu.getByText("alice@example.com")).toBeVisible();
    // the browser sends a trusted input event for this one
    await page.locator("#user").evaluate(() => document.execCommand("insertText", false, "zzz"));
    await page.waitForTimeout(300);
    await expect(menu.getByText("alice@example.com")).toBeVisible();
    await expect(menu.getByText("bob@example.com")).toBeVisible();
  });

  test("typing a password of one's own hides the logins until asked for again", async ({ context, siteUrl }) => {
    const page = await context.newPage();
    const first = await unlockedMenu(page, siteUrl);
    // Tab, not a click: the email field's menu covers the password field
    await page.keyboard.press("Tab");
    await expect.poll(() => page.frames().some((f) => f.url().includes("/menu.html#") && f !== first)).toBe(true);
    const menu = await menuFrame(page);
    await expect(menu.getByText("alice@example.com")).toBeVisible();

    await page.locator("#pass").pressSequentially("hunter2");
    await expect(page.locator("app-autofill-menu")).toBeHidden();
    // emptied: back by itself
    await page.locator("#pass").press("ControlOrMeta+a");
    await page.locator("#pass").press("Backspace");
    await expect(page.locator("app-autofill-menu")).toBeVisible();

    // a click brings it back over the typed password, and the next key hides it again
    await page.locator("#pass").pressSequentially("hunter2");
    await expect(page.locator("app-autofill-menu")).toBeHidden();
    await page.locator("#pass").click();
    await expect(page.locator("app-autofill-menu")).toBeVisible();
    await expect(menu.getByText("bob@example.com")).toBeVisible();
    await page.locator("#pass").press("x");
    await expect(page.locator("app-autofill-menu")).toBeHidden();
    await page.locator("#pass").press("ArrowDown");
    await expect(page.locator("app-autofill-menu")).toBeVisible();
    await expect(menu.getByRole("option", { name: /alice@example.com/ })).toBeFocused();
  });
});

test.describe("a sign-in in two steps", () => {
  test.use({
    vaultEntries: [
      [
        { hostname: "localhost", username: "alice@example.com", password: "alice-pass" },
        { hostname: "localhost", username: "bob@example.com", password: "bob-pass" },
      ],
      { scope: "test" },
    ],
  });

  test("fills the email without reading the password, then offers just that login for the password", async ({
    context,
    siteUrl,
    passwordReads,
  }) => {
    const page = await context.newPage();
    await page.goto(`${siteUrl}/two-step.html`);
    await page.locator("#email").click();
    let menu = await menuFrame(page);
    await choose(menu, words("menu_unlock_passwords"));
    await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
    await choose(menu, "bob@example.com");
    await expect(page.locator("#email")).toHaveValue("bob@example.com");
    // no password field yet: no password read, so no Touch ID
    expect(passwordReads()).toBe(0);

    // back in the email field, every account is offered (the user may want another one)
    await page.locator("#email").click();
    menu = await menuFrame(page);
    await expect(menu.getByText("alice@example.com")).toBeVisible();
    await expect(menu.getByText("bob@example.com")).toBeVisible();
    await page.keyboard.press("Escape");

    await page.locator("#next").click();
    await page.locator("#password").click();
    menu = await menuFrame(page);
    await expect(menu.getByText("bob@example.com")).toBeVisible();
    await expect(menu.getByText("alice@example.com")).toHaveCount(0);
    // the others are a click away
    await choose(menu, words("other_accounts_one", { count: 1 }));
    await expect(menu.getByText("alice@example.com")).toBeVisible();
    await choose(menu, "bob@example.com");
    await expect(page.locator("#password")).toHaveValue("bob-pass");
    expect(passwordReads()).toBe(1);
  });
});
