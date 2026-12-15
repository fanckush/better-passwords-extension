// The popup fills a sign-in that sits in an iframe on another host of the page's site (a bank's
// login host inside its portal), as the inline menu does, with nothing in the frame focused first.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type Envelope, expect, extensionPage, PAIRING_CODE, test } from "./fixtures.ts";

const pages = resolve(import.meta.dirname, "pages");
const form = readFileSync(join(pages, "framed-login-form.html"), "utf8");

/** A portal whose sign-in iframe is on `frameHost`. */
const portal = (frameHost: string) =>
  `<!doctype html><title>Portal</title><iframe id="widget" title="Sign in" style="width:600px;height:400px" src="https://${frameHost}/form.html"></iframe>`;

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
      const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
        const host = req.headers.host?.split(":")[0];
        const html =
          req.url === "/form.html"
            ? form
            : portal(req.url === "/other" ? "login.elsewhere.test" : "login.bank.example.test");
        res.writeHead(200, { "content-type": "text/html" }).end(host ? html : "");
      });
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      await use({ port: (server.address() as AddressInfo).port });
      server.close();
      rmSync(dir, { recursive: true, force: true });
    },
    { scope: "worker" },
  ],
  browserArgs: async ({ https }, use) => {
    const maps = ["*.bank.example.test", "*.elsewhere.test", "bank.example.test"].map(
      (host) => `MAP ${host}:443 127.0.0.1:${https.port}`,
    );
    await use([`--host-resolver-rules=${maps.join(",")}`, "--ignore-certificate-errors"]);
  },
});

it.use({
  vaultEntries: [
    [
      { hostname: "my-bank.test", username: "12345678", password: "bank-pw" },
      { hostname: "bank.example.test", username: "portal-user", password: "portal-pw" },
    ],
    { scope: "test" },
  ],
});

type Found = { ref: string; username: string; thisSite: boolean };

async function openPortal(context: Parameters<typeof extensionPage>[0], url: string) {
  const site = await context.newPage();
  await site.goto(url);
  await expect(site.frameLocator("#widget").locator("#user")).toBeVisible();
  const { page, ask } = await extensionPage(context);
  expect(((await ask({ type: "request-code" })) as Envelope).ok).toBe(true);
  expect(((await ask({ type: "verify-code", code: PAIRING_CODE })) as Envelope).ok).toBe(true);
  const tabId = await page.evaluate(async (target) => {
    const { chrome } = globalThis as unknown as {
      chrome: { tabs: { query(q: unknown): Promise<{ id: number; url: string }[]> } };
    };
    return (await chrome.tabs.query({})).find((tab) => tab.url === target)?.id;
  }, site.url());
  const search = async (query: string) => {
    const found = await ask({ type: "search-logins", query, tabId });
    return found.value as { hostname: string; logins: Found[] };
  };
  return { site, ask, tabId, search };
}

/** "Fill Anyway": a bank login the user chose on a page of another site. */
async function fillAnyway(context: Parameters<typeof extensionPage>[0], url: string) {
  const { site, ask, tabId, search } = await openPortal(context, url);
  const { hostname, logins } = await search("my-bank.test");
  const reply = await ask({ type: "fill-found", tabId, hostname, login: logins[0] as Found });
  return { site, result: (reply.value as { result: string }).result };
}

it("fills a login into a sign-in iframe on another host of the page's site", async ({ context }) => {
  const { site, result } = await fillAnyway(context, "https://bank.example.test/");
  expect(result).toBe("filled");
  const frame = site.frameLocator("#widget");
  await expect(frame.locator("#user")).toHaveValue("12345678");
  await expect(frame.locator("#pass")).toHaveValue("bank-pw");
});

it("fills a login the user chose for another site into a sign-in iframe of a third site", async ({ context }) => {
  const { site, result } = await fillAnyway(context, "https://bank.example.test/other");
  expect(result).toBe("filled");
  const frame = site.frameLocator("#widget");
  await expect(frame.locator("#user")).toHaveValue("12345678");
  await expect(frame.locator("#pass")).toHaveValue("bank-pw");
});

it("never fills the page's own login into an iframe of another site", async ({ context }) => {
  const { site, ask, tabId, search } = await openPortal(context, "https://bank.example.test/other");
  const { hostname, logins } = await search("bank.example.test");
  const own = logins.find((login) => login.thisSite) as Found;
  expect(own.username).toBe("portal-user");
  const reply = await ask({ type: "fill-found", tabId, hostname, login: own });
  expect((reply.value as { result: string }).result).toBe("no-fields");
  const frame = site.frameLocator("#widget");
  await expect(frame.locator("#user")).toHaveValue("");
  await expect(frame.locator("#pass")).toHaveValue("");
});
