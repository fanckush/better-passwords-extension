import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { type BrowserContext, chromium, expect, type Page, test } from "@playwright/test";
import { FakeBitwarden } from "../../../packages/fake-bitwarden/src/index.ts";
import { EXTENSION_ID } from "../src/config.ts";
import { menuFrame, profileWithFakeHelper } from "../test/e2e/fixtures.ts";

const mediaDir = resolve(import.meta.dirname, "../../../docs/images/store");
const demoHtml = readFileSync(resolve(import.meta.dirname, "demo.html"), "utf8");
const readmeHtml = readFileSync(resolve(import.meta.dirname, "readme.html"), "utf8");
const l10nDir = resolve(import.meta.dirname, "l10n");
const extensionPath = resolve(import.meta.dirname, "../.output/chrome-mv3");
const executable = process.env.STORE_MEDIA_BROWSER_EXECUTABLE ?? "/Applications/Helium.app/Contents/MacOS/Helium";
const origin = "https://northwind.example";
/** The stores' sizes, in the page's own pixels: captured at 2x. demo.html lays its scenes out at these sizes. */
const SCREENSHOT = { width: 640, height: 400 };
const MARQUEE = { width: 700, height: 280 };
const TILE = { width: 220, height: 140 };
/** The README's picture (readme.html), and the popup in it, at the popup's own size (src/ui/pages.css). */
const README = { width: 856, height: 690 };
const POPUP = { width: 340, height: 520 };

const LANGUAGES = ["en", ...readdirSync(l10nDir).map((file) => file.replace(".json", ""))];
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));

/**
 * The built extension speaking `language`, whatever the browser's own: that language's messages take
 * the place of the default ones. (Chromium on a Mac follows the system's language, not a switch.)
 */
function extensionIn(language: string, dir: string) {
  const path = resolve(dir, "extension");
  cpSync(extensionPath, path, { recursive: true });
  const english = resolve(path, "_locales/en/messages.json");
  const messages: Record<string, { message: string }> = {
    ...json(english),
    ...json(resolve(path, `_locales/${language}/messages.json`)),
  };
  writeFileSync(english, JSON.stringify(messages));
  const words = (key: string) => {
    const text = messages[key]?.message;
    if (!text) throw new Error(`no message ${key}`);
    return text;
  };
  return { path, words };
}

/** The demo page in `language`. */
function demoIn(language: string): string {
  if (language === "en") return demoHtml;
  const texts = json(resolve(l10nDir, `${language}.json`));
  return demoHtml
    .replace(
      '<html lang="en">',
      `<html lang="${language.replace("_", "-")}" dir="${language === "ar" ? "rtl" : "ltr"}">`,
    )
    .replace("const texts = {};", () => `const texts = ${JSON.stringify(texts)};`);
}

/** Answers the extension's requests to Bitwarden's servers with a fake of them, holding one demo login. */
async function fakeBitwarden(context: BrowserContext): Promise<FakeBitwarden> {
  const server = await FakeBitwarden.create({
    email: "jane@example.com",
    logins: [{ name: "Northwind", username: "jane.team@example.com", password: "Dummy-password-03!", uris: [origin] }],
  });
  await context.route(/^https:\/\/(identity|api)\.bitwarden\.com\//, async (route) => {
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
  return server;
}

/**
 * The toolbar popup, opened by the browser itself over the tab in front, as a PNG in base64.
 * Playwright can't see that popup, so this talks to the browser's debugging port.
 */
async function popupPhoto(context: BrowserContext, profile: string, dark: boolean): Promise<string> {
  const [port, path] = readFileSync(resolve(profile, "DevToolsActivePort"), "utf8").trim().split("\n");
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  const waiting = new Map<number, (result: Record<string, unknown>) => void>();
  socket.onmessage = ({ data }) => {
    const { id, result = {} } = JSON.parse(String(data));
    waiting.get(id)?.(result);
  };
  let id = 0;
  let sessionId: string | undefined;
  const ask = <T>(method: string, params: object = {}): Promise<T> =>
    new Promise((resolve) => {
      waiting.set(++id, (result) => resolve(result as T));
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  try {
    await context
      .serviceWorkers()[0]
      ?.evaluate(() =>
        (globalThis as unknown as { chrome: { action: { openPopup(): Promise<void> } } }).chrome.action.openPopup(),
      );
    const { targetInfos } = await ask<{ targetInfos: { targetId: string; url: string }[] }>("Target.getTargets");
    const targetId = targetInfos.find(({ url }) => url.endsWith("/popup.html"))?.targetId;
    if (!targetId) throw new Error("the popup didn't open");
    ({ sessionId } = await ask<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true }));
    await ask("Emulation.setEmulatedMedia", {
      features: [
        { name: "prefers-color-scheme", value: dark ? "dark" : "light" },
        { name: "prefers-reduced-motion", value: "reduce" },
      ],
    });
    // the search has the keyboard, and its caret would blink into the photo or not
    const ready = `document.activeElement.blur(); document.querySelectorAll(".logins .login").length === 4 && innerHeight === ${POPUP.height}`;
    await expect
      .poll(
        async () =>
          (await ask<{ result: { value?: boolean } }>("Runtime.evaluate", { expression: ready })).result.value,
      )
      .toBe(true);
    const { data } = await ask<{ data: string }>("Page.captureScreenshot", { format: "png" });
    await ask("Runtime.evaluate", { expression: "window.close()" });
    return data;
  } finally {
    socket.close();
  }
}

for (const language of LANGUAGES) {
  test(`capture the real extension in ${language}`, async () => {
    const english = language === "en";
    mkdirSync(resolve(mediaDir, language), { recursive: true });
    const dir = profileWithFakeHelper("ok", false, "jane@example.com,jane.work@example.com", [
      {
        hostname: "northwind.example",
        username: "jane@example.com",
        password: "Dummy-password-01!",
        totp: { secret: "JBSWY3DPEHPK3PXP" },
      },
      { hostname: "northwind.example", username: "jane.work@example.com", password: "Dummy-password-02!" },
    ]);
    const extension = extensionIn(language, dir);
    const html = demoIn(language);
    const context = await chromium.launchPersistentContext(resolve(dir, "profile"), {
      executablePath: executable,
      headless: true,
      // The browser's own 2x: with Playwright's emulated one, the menu's frame is drawn at half its size.
      // The window is larger than any scene, so the menu never shrinks to fit it.
      viewport: null,
      timeout: 20_000,
      args: [
        "--force-device-scale-factor=2",
        "--window-size=1000,800",
        "--screen-info={3200x2400 devicePixelRatio=2}",
        // for the popup's photo; any free port
        "--remote-debugging-port=0",
        `--disable-extensions-except=${extension.path}`,
        `--load-extension=${extension.path}`,
      ],
    });
    context.setDefaultTimeout(10_000);
    try {
      // Every demo request is fulfilled locally. None reaches a website or a real iCloud account.
      await context.route(/^https:\/\/northwind\.example\//, (route) =>
        route.fulfill({
          contentType: "text/html",
          body: new URL(route.request().url()).searchParams.get("scene") === "readme" ? readmeHtml : html,
        }),
      );
      await context.route(/https:\/\/[^/]*icloud\.com\//, async (route) => {
        const path = new URL(route.request().url()).pathname;
        const result =
          path === "/setup/ws/1/validate"
            ? { webservices: { premiummailsettings: { url: "https://p1-maildomainws.icloud.com", status: "active" } } }
            : path === "/v2/hme/list"
              ? {
                  success: true,
                  result: {
                    hmeEmails: [{ hme: "northwind.demo@icloud.com", label: "northwind.example", isActive: true }],
                  },
                }
              : { success: false };
        return route.fulfill({ contentType: "application/json", body: JSON.stringify(result) });
      });

      if (context.serviceWorkers().length === 0) await context.waitForEvent("serviceworker");

      /** Sends a message to the extension, as its popup does. */
      async function send(message: unknown): Promise<unknown> {
        const control = await context.newPage();
        await control.goto(`chrome-extension://${EXTENSION_ID}/popup.html`);
        const reply = await control.evaluate(async (m) => {
          const runtime = (
            globalThis as unknown as { chrome: { runtime: { sendMessage(message: unknown): Promise<unknown> } } }
          ).chrome.runtime;
          return runtime.sendMessage(m);
        }, message);
        await control.close();
        return reply;
      }

      async function scene(name: string, dark = false): Promise<Page> {
        const page = await context.newPage();
        await page.emulateMedia({ colorScheme: dark ? "dark" : "light", reducedMotion: "reduce" });
        await page.goto(`${origin}/?scene=${name}`);
        await page.bringToFront();
        return page;
      }
      /** Clicks the field and waits for `row` in its menu; `hover` highlights that row. */
      async function openMenu(page: Page, field: string, row: string, hover = false) {
        await page.locator(field).click();
        const menu = await menuFrame(page);
        const item = menu.getByText(row, { exact: true });
        await expect(item).toBeVisible();
        if (hover) await item.hover();
        else await page.mouse.move(1, 1);
        return menu;
      }
      async function capture(page: Page, file: string, size = SCREENSHOT) {
        const clip = { x: 0, y: 0, ...size };
        await page.screenshot({ path: resolve(mediaDir, file), type: "png", animations: "disabled", clip });
        await page.close();
      }

      // Locked: the menu offers Touch ID. Opening the popup then unlocks, as the fake companion says yes.
      const touchId = await scene("touch-id");
      await openMenu(touchId, "#email", extension.words("menu_unlock_passwords"), true);
      await capture(touchId, `${language}/02-touch-id.png`);
      const popup = await context.newPage();
      await popup.goto(`chrome-extension://${EXTENSION_ID}/popup.html`);
      await expect(popup.getByText(extension.words("popup_open_website"))).toBeVisible();
      await popup.close();

      const signin = await scene("sign-in");
      await openMenu(signin, "#email", "jane@example.com", true);
      await capture(signin, `${language}/01-sign-in.png`);

      // The promo tiles are the same in every language, and only Firefox has room for the last two.
      if (english) {
        const marquee = await scene("marquee");
        await openMenu(marquee, "#email", "jane@example.com", true);
        await capture(marquee, "marquee-promo-tile.png", MARQUEE);
        await capture(await scene("tile"), "small-promo-tile.png", TILE);
      }

      const generate = await scene("strong-password");
      await generate.locator("#email").fill("jane@example.com");
      await openMenu(generate, "#password", extension.words("menu_strong_password"), true);
      await capture(generate, `${language}/03-strong-password.png`);

      await send({ type: "set-settings", settings: { hideMyEmail: true } });
      const email = await scene("hide-my-email");
      const emails = await openMenu(email, "#email", "northwind.demo@icloud.com", true);
      await expect(emails.getByText("jane.work@example.com", { exact: true })).toBeVisible();
      await capture(email, `${language}/04-hide-my-email.png`);

      if (english) {
        const codes = await scene("codes");
        await openMenu(codes, "#code", "Verification Code", true);
        await capture(codes, `${language}/06-verification-codes.png`);

        // Minimal mode: a click in the field opens nothing, the icon at its end does.
        await send({ type: "set-settings", settings: { minimalMode: true } });
        const minimal = await scene("minimal", true);
        const icon = minimal.locator("app-autofill-icon").first();
        await expect(icon).toBeVisible();
        const box = await icon.boundingBox();
        if (!box) throw new Error("no field icon");
        await minimal.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        const minimalMenu = await menuFrame(minimal);
        await minimalMenu.getByText("jane@example.com", { exact: true }).hover();
        await capture(minimal, `${language}/07-minimal-mode.png`);
        await send({ type: "set-settings", settings: { minimalMode: false } });
      }

      // Bitwarden next to Apple Passwords: logins from both in one menu.
      const bitwarden = await fakeBitwarden(context);
      const step = await send({
        type: "bitwarden-sign-in",
        server: "us",
        email: bitwarden.email,
        password: bitwarden.password,
      });
      expect(step).toMatchObject({ ok: true, value: { status: "signed-in" } });
      const both = await scene("both");
      const menu = await openMenu(both, "#email", "jane.team@example.com", true);
      await expect(menu.getByText("jane@example.com", { exact: true })).toBeVisible();
      await capture(both, `${language}/05-apple-and-bitwarden.png`);

      // The README's: the menu and the popup side by side, light and dark.
      if (english) {
        for (const dark of [false, true]) {
          const readme = await scene("readme", dark);
          const photo = await popupPhoto(context, resolve(dir, "profile"), dark);
          await readme.bringToFront();
          await readme.evaluate(
            async ([popup, icon]) => {
              for (const [id, src] of [
                ["popup", popup],
                ["icon", icon],
              ] as const) {
                const image = document.getElementById(id) as HTMLImageElement;
                image.src = `data:image/png;base64,${src}`;
                await image.decode();
              }
            },
            [photo, readFileSync(resolve(extensionPath, "icon/48.png"), "base64")] as const,
          );
          await openMenu(readme, "#email", "jane@example.com", true);
          await readme.screenshot({
            path: resolve(mediaDir, `../screenshot-${dark ? "dark" : "light"}.png`),
            animations: "disabled",
            omitBackground: true,
            clip: { x: 0, y: 0, ...README },
          });
          await readme.close();
        }
      }
    } finally {
      await context.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
