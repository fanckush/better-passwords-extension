import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Page } from "@playwright/test";
import { words } from "../test/support/messages.ts";
import { choose, expect, menuFrame, PAIRING_CODE, test } from "./fixtures.ts";

// Apple's helper offers a whole domain's logins: on home.example.test, the ones saved for
// files.example.test too (a self-hosted domain may have a dozen). The page's own come first, each
// login shows the site it's saved for, and the rest wait behind a row. With none of its own
// (Google's sign-in, saved for myaccount.google.com), the others are simply the list.

const it = test.extend<object, { https: { port: number } }>({
  https: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright fixture signature
    async ({}, use) => {
      const dir = mkdtempSync(join(tmpdir(), "app-e2e-tls-"));
      const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
      const subject = ["-subj", "/CN=example.test", "-keyout", key, "-out", cert];
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", ...subject], {
        stdio: "ignore",
      });
      const login = readFileSync(resolve(import.meta.dirname, "pages", "login.html"));
      const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (_req, res) =>
        res.writeHead(200, { "content-type": "text/html" }).end(login),
      );
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      await use({ port: (server.address() as AddressInfo).port });
      server.close();
      rmSync(dir, { recursive: true, force: true });
    },
    { scope: "worker" },
  ],
  browserArgs: async ({ https }, use) => {
    await use([`--host-resolver-rules=MAP *.example.test:443 127.0.0.1:${https.port}`, "--ignore-certificate-errors"]);
  },
});

const home = ["home.example.test"];

it.use({
  vaultEntries: [
    [
      { hostname: "home.example.test", username: "sam", password: "home-pass" },
      { hostname: "files.example.test", username: "sam", password: "files-pass", alsoOfferedOn: home },
      { hostname: "media.example.test", username: "media-admin", password: "media-pass", alsoOfferedOn: home },
      { hostname: "wiki.example.test", username: "wiki-admin", password: "wiki-pass", alsoOfferedOn: home },
      {
        hostname: "myaccount.example.test",
        username: "dana",
        password: "dana-pass",
        alsoOfferedOn: ["accounts.example.test"],
      },
    ],
    { scope: "test" },
  ],
});

async function unlockedMenu(page: Page, url: string) {
  await page.goto(url);
  await page.locator("#pass").click();
  const menu = await menuFrame(page);
  await choose(menu, words("menu_unlock_passwords"));
  await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
  return menu;
}

it("lists the page's own login first and the other subdomains' behind a row", async ({ context }) => {
  const page = await context.newPage();
  const menu = await unlockedMenu(page, `https://home.example.test/login.html`);

  const rows = menu.locator(".row");
  await expect(rows.first()).toContainText("sam");
  await expect(rows.first()).toContainText("home.example.test");
  await expect(menu.getByText("files.example.test")).toHaveCount(0);
  await expect(menu.locator("#menu > hr.separator")).toHaveCount(1);

  await choose(menu, "3 more from other sites");
  await expect(menu.getByText("files.example.test")).toBeVisible();
  await expect(menu.getByText("media.example.test")).toBeVisible();
  await expect(menu.getByText("wiki.example.test")).toBeVisible();

  // the same username on another subdomain fills that login's password, not this site's
  await choose(menu, "files.example.test");
  await expect(page.locator("#user")).toHaveValue("sam");
  await expect(page.locator("#pass")).toHaveValue("files-pass");
});

it("lists another subdomain's logins plainly when the page has none of its own", async ({ context }) => {
  const page = await context.newPage();
  const menu = await unlockedMenu(page, `https://accounts.example.test/login.html`);
  await expect(menu.getByText("myaccount.example.test")).toBeVisible();
  await expect(menu.getByText(/more from other sites/)).toHaveCount(0);
  // no line between the page's logins and others: they're all there is
  await expect(menu.locator("#menu > hr.separator")).toHaveCount(0);

  await choose(menu, "dana");
  await expect(page.locator("#pass")).toHaveValue("dana-pass");
});
