import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { words } from "../test/support/messages.ts";
import { choose, expect, menuFrame, PAIRING_CODE, requestFill, test } from "./fixtures.ts";

test("fills a sign-in inside an iframe of the page's own origin", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/framed-login.html`);
  const form = page.frameLocator("#widget");
  await form.locator("#user").click();

  const menu = await menuFrame(page);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  await choose(menu, "e2e-user");

  await expect(form.locator("#user")).toHaveValue("e2e-user");
  await expect(form.locator("#pass")).toHaveValue("e2e-pass");
});

test("closes the menu when focus leaves the iframe for the page around it", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/framed-login.html`);
  await page.frameLocator("#widget").locator("#user").click();
  await menuFrame(page);

  await page.locator("#outside").click();
  await expect.poll(() => page.frames().some((f) => f.url().includes("/menu.html#"))).toBe(false);
});

test("no menu in an iframe of another origin", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/welcome.html`);
  const other = siteUrl.replace("localhost", "127.0.0.1");
  await page.evaluate((src) => {
    const frame = document.createElement("iframe");
    frame.id = "widget";
    frame.src = src;
    document.body.append(frame);
  }, `${other}/framed-login-form.html`);

  const field = page.frameLocator("#widget").locator("#user");
  await field.click();
  await expect(field).toBeFocused();
  await page.waitForTimeout(1_500);
  expect(page.frames().some((f) => f.url().includes("/menu.html#"))).toBe(false);
});

test("no menu in an iframe of the page's origin inside another site's iframe", async ({ context, siteUrl }) => {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/welcome.html`);
  const other = siteUrl.replace("localhost", "127.0.0.1");
  await page.evaluate((src) => {
    const frame = document.createElement("iframe");
    frame.id = "outer";
    frame.src = src;
    document.body.append(frame);
  }, `${other}/welcome.html`);
  await expect.poll(() => page.frames().some((f) => f.url().startsWith(other))).toBe(true);
  const outer = page.frames().find((f) => f.url().startsWith(other));
  await outer?.waitForLoadState();
  await outer?.evaluate((src) => {
    const frame = document.createElement("iframe");
    frame.id = "widget";
    frame.src = src;
    document.body.append(frame);
  }, `${siteUrl}/framed-login-form.html`);

  const field = page.frameLocator("#outer").frameLocator("#widget").locator("#user");
  await field.click();
  await expect(field).toBeFocused();
  await page.waitForTimeout(1_500);
  expect(page.frames().some((f) => f.url().includes("/menu.html#"))).toBe(false);
});

test.describe("a sign-in frame on another host of the page's site", () => {
  test.use({
    // Playwright reads a bare array here as [value, options], so the list goes in a pair of its own
    vaultEntries: [
      [
        { hostname: "sws-gateway-nr.schwab.com", username: "investor", password: "frame-pass" },
        { hostname: "www.schwab.com", username: "page-user", password: "page-pass" },
        { hostname: "idmsa.apple.com", username: "dev@example.com", password: "apple-pass" },
      ],
      { scope: "test" },
    ],
  });

  const form = readFileSync(resolve(import.meta.dirname, "pages/framed-login-form.html"), "utf8");
  const schwabFrame = "https://sws-gateway-nr.schwab.com/ui/host/";

  /** Serves `pageUrl` holding `frameUrl` (and, if asked, a sign-in of its own), without any network. */
  async function serve(context: BrowserContext, pageUrl: string, frameUrl: string, ownSignIn = false) {
    await context.route(frameUrl, (route) => route.fulfill({ contentType: "text/html", body: form }));
    const own = ownSignIn
      ? '<input id="page-user" autocomplete="username"><input id="page-pass" type="password" autocomplete="current-password">'
      : "";
    const body = `<!doctype html>${own}<iframe id="widget" src="${frameUrl}" style="width:100%;height:600px"></iframe>`;
    await context.route(pageUrl, (route) => route.fulfill({ contentType: "text/html", body }));
  }

  /** Unlocks the menu on `field` and picks `username`. */
  async function fill(field: Locator, username: string) {
    await field.click();
    const menu = await menuFrame(field.page());
    await choose(menu, words("menu_unlock_passwords"));
    await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
    await choose(menu, username);
  }

  test("is filled, like Schwab's", async ({ context }) => {
    await serve(context, "https://www.schwab.com/", schwabFrame);
    const page = await context.newPage();
    await page.goto("https://www.schwab.com/");
    const widget = page.frameLocator("#widget");
    await fill(widget.locator("#user"), "investor");

    await expect(widget.locator("#user")).toHaveValue("investor");
    await expect(widget.locator("#pass")).toHaveValue("frame-pass");
  });

  test("is filled, like Apple's on another Apple site", async ({ context }) => {
    const frameUrl = "https://idmsa.apple.com/appleauth/auth/signin";
    await serve(context, "https://appstoreconnect.apple.com/login", frameUrl);
    const page = await context.newPage();
    await page.goto("https://appstoreconnect.apple.com/login");
    const widget = page.frameLocator("#widget");
    await fill(widget.locator("#user"), "dev@example.com");

    await expect(widget.locator("#user")).toHaveValue("dev@example.com");
    await expect(widget.locator("#pass")).toHaveValue("apple-pass");
  });

  test("leaves the page's own sign-in to the page", async ({ context }) => {
    await serve(context, "https://www.schwab.com/", schwabFrame, true);
    const page = await context.newPage();
    await page.goto("https://www.schwab.com/");
    await fill(page.frameLocator("#widget").locator("#user"), "investor");
    await expect(page.frameLocator("#widget").locator("#pass")).toHaveValue("frame-pass");

    await page.locator("#page-user").click();
    await choose(await menuFrame(page), "page-user");
    await expect(page.locator("#page-user")).toHaveValue("page-user");
    await expect(page.locator("#page-pass")).toHaveValue("page-pass");
  });

  test.describe("short, like Schwab's (#47)", () => {
    // Schwab's sign-in frame is 65px tall and doesn't scroll, its fields in a row near its top: a
    // menu drawn inside it would be cut off at its bottom edge. The page draws it instead.
    const shortForm = `<!doctype html><body style="margin:0;font:14px system-ui">
      <div style="display:flex;gap:8px;padding:17px 8px 0">
        <input id="user" placeholder="Login ID" style="width:200px;height:30px;box-sizing:border-box">
        <input id="pass" type="password" placeholder="Password" style="width:200px;height:30px;box-sizing:border-box">
      </div></body>`;
    const shortFrame = (src: string) =>
      `<iframe id="widget" src="${src}" height="65" width="630" scrolling="no" style="border:0;display:block"></iframe>`;

    /** Serves Schwab's page with its short sign-in frame; `frames` replaces the frame with others around it. */
    async function serveShort(context: BrowserContext, frames = shortFrame(schwabFrame)) {
      await context.route(schwabFrame, (route) => route.fulfill({ contentType: "text/html", body: shortForm }));
      const body = `<!doctype html><body style="margin:0"><p id="outside" style="height:40px;margin:0">Schwab</p>${frames}<div style="height:2000px"></div></body>`;
      await context.route("https://www.schwab.com/", (route) => route.fulfill({ contentType: "text/html", body }));
    }

    /** Where the menu should be: just under the field, by the page's coordinates. */
    async function expectUnder(page: Page, field: Locator) {
      await expect
        .poll(async () => {
          const menu = await page.locator("app-autofill-menu").boundingBox();
          const box = await field.boundingBox();
          return menu && box ? [Math.round(menu.x - box.x), Math.round(menu.y - (box.y + box.height))] : undefined;
        })
        .toEqual([0, 4]);
    }

    test("shows the whole menu, drawn by the page over the frame", async ({ context }) => {
      await serveShort(context);
      const page = await context.newPage();
      await page.goto("https://www.schwab.com/");
      const widget = page.frameLocator("#widget");
      const field = widget.locator("#user");
      await field.click();
      const menu = await menuFrame(page);

      // drawn in the page, not the frame, and reaching past the frame's bottom edge
      await expect(widget.locator("app-autofill-menu")).toHaveCount(0);
      await expectUnder(page, field);
      const frameBox = await page.locator("#widget").boundingBox();
      const menuBox = await page.locator("app-autofill-menu").boundingBox();
      expect(menuBox && frameBox && menuBox.y + menuBox.height).toBeGreaterThan(
        (frameBox?.y ?? 0) + (frameBox?.height ?? 0) + 20,
      );

      // the frame still fills its own fields
      await choose(menu, words("menu_unlock_passwords"));
      await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
      await choose(menu, "investor");
      await expect(field).toHaveValue("investor");
      await expect(widget.locator("#pass")).toHaveValue("frame-pass");
      await expect(page.locator("app-autofill-menu")).toHaveCount(0);
    });

    test("follows the frame as the page scrolls", async ({ context }) => {
      await serveShort(context);
      const page = await context.newPage();
      await page.goto("https://www.schwab.com/");
      const field = page.frameLocator("#widget").locator("#user");
      await field.click();
      await menuFrame(page);
      await expectUnder(page, field);

      await page.evaluate(() => window.scrollBy(0, 30));
      await expectUnder(page, field);
    });

    test("closes when the page around the frame is clicked", async ({ context }) => {
      await serveShort(context);
      const page = await context.newPage();
      await page.goto("https://www.schwab.com/");
      await page.frameLocator("#widget").locator("#user").click();
      await menuFrame(page);

      await page.locator("#outside").click();
      await expect(page.locator("app-autofill-menu")).toHaveCount(0);
    });

    test("takes the keyboard from the field and gives it back", async ({ context }) => {
      await serveShort(context);
      const page = await context.newPage();
      await page.goto("https://www.schwab.com/");
      const field = page.frameLocator("#widget").locator("#user");
      await field.click();
      const menu = await menuFrame(page);

      // ↓ into the menu, ↑ back out of it: the menu stays open
      await page.keyboard.press("ArrowDown");
      await expect.poll(() => menu.evaluate(() => document.hasFocus())).toBe(true);
      await page.keyboard.press("ArrowUp");
      await expect(field).toBeFocused();
      await expect(page.locator("app-autofill-menu")).toHaveCount(1);

      // Escape in the menu closes it, back in the field
      await page.keyboard.press("ArrowDown");
      await expect.poll(() => menu.evaluate(() => document.hasFocus())).toBe(true);
      await page.keyboard.press("Escape");
      await expect(page.locator("app-autofill-menu")).toHaveCount(0);
      await expect(field).toBeFocused();
    });

    test("is drawn by the page for a frame inside a frame of the page's origin", async ({ context }) => {
      const inner = "https://www.schwab.com/inner";
      await context.route(inner, (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><body style="margin:0;padding:10px">${shortFrame(schwabFrame.replace("sws-gateway-nr.", "www."))}</body>`,
        }),
      );
      await context.route(schwabFrame.replace("sws-gateway-nr.", "www."), (route) =>
        route.fulfill({ contentType: "text/html", body: shortForm }),
      );
      await serveShort(
        context,
        `<iframe id="outer" src="${inner}" style="border:3px solid;padding:5px;width:700px;height:100px"></iframe>`,
      );
      const page = await context.newPage();
      await page.goto("https://www.schwab.com/");
      const field = page.frameLocator("#outer").frameLocator("#widget").locator("#user");
      await field.click();
      const menu = await menuFrame(page);
      await expectUnder(page, field);

      await choose(menu, words("menu_unlock_passwords"));
      await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
      await choose(menu, "page-user");
      await expect(field).toHaveValue("page-user");
    });

    const covers: [string, (page: Page) => Promise<void>][] = [
      [
        "covers the menu with a see-through popover",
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
        "moves the frame, and the menu with it, under the pointer",
        (page) =>
          page.evaluate(() => {
            const frame = document.getElementById("widget") as HTMLIFrameElement;
            frame.style.position = "relative";
            let step = 0;
            setInterval(() => {
              step = (step + 1) % 4;
              frame.style.left = `${step * 40}px`;
            }, 100);
          }),
      ],
    ];
    for (const [name, apply] of covers) {
      test(`refuses to fill when the page ${name}`, async ({ context }) => {
        await serveShort(context);
        const page = await context.newPage();
        await page.goto("https://www.schwab.com/");
        const field = page.frameLocator("#widget").locator("#user");
        await field.click();
        const menu = await menuFrame(page);
        await choose(menu, words("menu_unlock_passwords"));
        await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
        await expect(menu.getByText("investor")).toBeVisible();

        await apply(page);
        await page.waitForTimeout(600);
        await requestFill(menu, "investor");
        await page.waitForTimeout(500);
        await expect(field).toHaveValue("");
      });
    }
  });

  test.describe("gets no menu", () => {
    const pairs: [page: string, frame: string][] = [
      ["https://evil.example/", schwabFrame],
      ["https://alice.github.io/", "https://mallory.github.io/login"],
    ];
    for (const [pageUrl, frameUrl] of pairs) {
      test(`for ${new URL(frameUrl).hostname} inside ${new URL(pageUrl).hostname}`, async ({ context }) => {
        await serve(context, pageUrl, frameUrl);
        const page = await context.newPage();
        await page.goto(pageUrl);
        const field = page.frameLocator("#widget").locator("#user");
        await field.click();
        await expect(field).toBeFocused();
        await page.waitForTimeout(1_500);
        expect(page.frames().some((f) => f.url().includes("/menu.html#"))).toBe(false);
      });
    }
  });
});
