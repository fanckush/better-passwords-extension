import type { BrowserContext, Frame, Page } from "@playwright/test";
import { verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
import { FakeBitwarden, type FakePasskey } from "../../../../packages/fake-bitwarden/src/index.ts";
import { newKey, toBase64Url, uuidBytes } from "../../../../packages/webauthn/src/index.ts";
import { words } from "../support/messages.ts";
import { clickIn, expect, extensionPage, menuFrame, test } from "./fixtures.ts";

// Passkeys saved in Bitwarden (docs/passkeys.md), against a fake of its servers, on a test site that
// asks for them the way sites do. What the site gets is checked like a server checks it
// (@simplewebauthn/server). Apple Passwords isn't set up here.

test.use({ setUp: false });

const CREDENTIAL_ID = "3ba3f7f1-6e6e-4b5a-9ae5-2a8f9c1c0f11";
const CHALLENGE = "c2l0ZS1jaGFsbGVuZ2U";

async function routeBitwarden(context: BrowserContext, server: FakeBitwarden) {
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
}

/** A passkey as Bitwarden's apps save one, with its public key for checking what the site gets. */
async function bitwardenPasskey(rpId = "localhost") {
  const key = await newKey();
  const passkey: FakePasskey = {
    credentialId: CREDENTIAL_ID,
    keyValue: toBase64Url(key.privateKey),
    rpId,
    userHandle: "dXNlci0x",
    userName: "alice@example.com",
  };
  return { passkey, publicKey: key.cosePublicKey, id: toBase64Url(uuidBytes(CREDENTIAL_ID)) };
}

/** Signs in to a fake Bitwarden holding `passkey`, and waits for the page script to be registered. */
async function signedIn(context: BrowserContext, siteUrl: string, passkey?: FakePasskey) {
  const server = await FakeBitwarden.create({
    logins: passkey
      ? [{ name: "Passkey site", username: "alice@example.com", password: "", uris: [siteUrl], passkey }]
      : [],
  });
  await routeBitwarden(context, server);
  const { page, send } = await extensionPage(context);
  const step = await send({ type: "bitwarden-sign-in", server: "us", email: server.email, password: server.password });
  expect(step).toMatchObject({ status: "signed-in" });
  await page.close();
  await expect.poll(() => registeredScripts(context)).toEqual(["passkeys", "passkeys-page"]);
  return { server, account: (step as { account: string }).account };
}

async function registeredScripts(context: BrowserContext): Promise<string[]> {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  return worker.evaluate(async () => {
    type Scripting = { scripting: { getRegisteredContentScripts(): Promise<{ id: string }[]> } };
    const { chrome } = globalThis as unknown as { chrome: Scripting };
    return (await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id).sort();
  });
}

async function site(context: BrowserContext, siteUrl: string, query = "") {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/passkey-site.html${query}`);
  return page;
}

type Result = {
  kind: string;
  error?: string;
  message?: string;
  json?: Record<string, unknown> & { id: string; response: Record<string, unknown> };
  isCredential?: boolean;
  isAssertion?: boolean;
  isAttestation?: boolean;
  rawIdBytes?: number;
  extensions?: Record<string, unknown>;
};

async function result(page: Page): Promise<Result> {
  await expect(page.locator("#result")).not.toBeEmpty();
  return JSON.parse((await page.locator("#result").textContent()) ?? "{}") as Result;
}

/** The passkey card on the page, once it shows. */
async function passkeyCard(page: Page): Promise<Frame> {
  await expect.poll(() => page.frames().some((f) => f.url().includes("/passkey.html"))).toBe(true);
  const frame = page.frames().find((f) => f.url().includes("/passkey.html")) as Frame;
  await frame.waitForSelector(".card .title");
  return frame;
}

async function saveCard(page: Page): Promise<Frame> {
  await expect.poll(() => page.frames().some((f) => f.url().includes("/save.html"))).toBe(true);
  const frame = page.frames().find((f) => f.url().includes("/save.html")) as Frame;
  await frame.waitForSelector(".card .title");
  return frame;
}

async function checkSignIn(json: Result["json"], siteUrl: string, publicKey: Uint8Array, id: string) {
  const verified = await verifyAuthenticationResponse({
    response: json as never,
    expectedChallenge: CHALLENGE,
    expectedOrigin: new URL(siteUrl).origin,
    expectedRPID: "localhost",
    credential: { id, publicKey: new Uint8Array(publicKey), counter: 0 },
    // the site asks for "preferred": a passkey from Bitwarden says no one was verified
    requireUserVerification: false,
  });
  expect(verified.verified).toBe(true);
}

/** Chrome's virtual authenticator, as the browser's own passkeys (with one for the site, if `withPasskey`). */
async function browserPasskeys(page: Page, withPasskey: boolean) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  const browserId = "YnJvd3Nlci1wYXNza2V5";
  if (withPasskey) {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
    const pkcs8 = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
    await cdp.send("WebAuthn.addCredential", {
      authenticatorId,
      credential: {
        credentialId: Buffer.from("browser-passkey").toString("base64"),
        isResidentCredential: true,
        rpId: "localhost",
        privateKey: pkcs8,
        userHandle: Buffer.from("user-2").toString("base64"),
        signCount: 0,
      },
    });
  }
  return { browserId };
}

test("leaves passkeys to the browser without an account that keeps them", async ({ context, siteUrl }) => {
  const page = await site(context, siteUrl);
  expect(await registeredScripts(context)).toEqual([]);
  expect(await page.evaluate(() => navigator.credentials.get.toString())).toContain("[native code]");
});

test("signs in with a passkey saved in Bitwarden, from the card", async ({ context, siteUrl }) => {
  const { passkey, publicKey, id } = await bitwardenPasskey();
  await signedIn(context, siteUrl, passkey);
  const page = await site(context, siteUrl);
  await page.locator("#sign-in").click();
  const card = await passkeyCard(page);
  await expect(card.getByText(words("passkey_sign_in_title"))).toBeVisible();
  await clickIn(card, card.getByRole("button", { name: /alice@example\.com/ }));
  const answer = await result(page);
  expect(answer).toMatchObject({ kind: "get", isCredential: true, isAssertion: true, rawIdBytes: 16 });
  expect(answer.json?.id).toBe(id);
  await checkSignIn(answer.json, siteUrl, publicKey, id);
  await expect.poll(() => page.frames().some((f) => f.url().includes("/passkey.html"))).toBe(false);
});

test("offers only the passkeys the site names", async ({ context, siteUrl }) => {
  const { passkey } = await bitwardenPasskey();
  await signedIn(context, siteUrl, passkey);
  const page = await site(context, siteUrl);
  await browserPasskeys(page, true);
  // the site names another passkey only: ours isn't it, so the browser answers without our card
  await page.evaluate(() => {
    (window as unknown as { ask: { allow: string[] } }).ask.allow = ["YnJvd3Nlci1wYXNza2V5"];
  });
  await page.locator("#sign-in").click();
  const answer = await result(page);
  expect(answer.kind).toBe("get");
  expect(answer.json?.id).toBe("YnJvd3Nlci1wYXNza2V5");
  expect(page.frames().some((f) => f.url().includes("/passkey.html"))).toBe(false);
});

test("hands the request to the browser with Use Another Passkey", async ({ context, siteUrl }) => {
  const { passkey } = await bitwardenPasskey();
  await signedIn(context, siteUrl, passkey);
  const page = await site(context, siteUrl);
  const { browserId } = await browserPasskeys(page, true);
  await page.locator("#sign-in").click();
  const card = await passkeyCard(page);
  await clickIn(card, card.getByRole("button", { name: words("passkey_use_another") }));
  const answer = await result(page);
  expect(answer).toMatchObject({ kind: "get", isCredential: true });
  expect(answer.json?.id).toBe(browserId);
});

test("goes straight to the browser when Bitwarden has no passkey for the site", async ({ context, siteUrl }) => {
  const { passkey } = await bitwardenPasskey("example.com");
  await signedIn(context, siteUrl, passkey);
  const page = await site(context, siteUrl);
  const { browserId } = await browserPasskeys(page, true);
  await page.locator("#sign-in").click();
  const answer = await result(page);
  expect(answer.json?.id).toBe(browserId);
  expect(page.frames().some((f) => f.url().includes("/passkey.html"))).toBe(false);
});

test("closing the card is the user saying no", async ({ context, siteUrl }) => {
  const { passkey } = await bitwardenPasskey();
  await signedIn(context, siteUrl, passkey);
  const page = await site(context, siteUrl);
  await page.locator("#sign-in").click();
  const card = await passkeyCard(page);
  await clickIn(card, card.getByRole("button", { name: words("cancel") }));
  expect(await result(page)).toMatchObject({ kind: "get", error: "NotAllowedError" });
});

test("offers to unlock Bitwarden when it's locked with passkeys saved", async ({ context, siteUrl }) => {
  const { passkey } = await bitwardenPasskey();
  const { account } = await signedIn(context, siteUrl, passkey);
  const { page: extension, send } = await extensionPage(context);
  await send({ type: "lock", account });
  await extension.close();
  const page = await site(context, siteUrl);
  await page.locator("#sign-in").click();
  const card = await passkeyCard(page);
  await expect(card.getByText(words("passkey_locked_may_have", { account: "Bitwarden" }))).toBeVisible();
  await expect(card.getByRole("button", { name: words("unlock_account", { account: "Bitwarden" }) })).toBeVisible();
});

test("saves a new passkey to Bitwarden, and signs in with it", async ({ context, siteUrl }) => {
  const { server } = await signedIn(context, siteUrl);
  const page = await site(context, siteUrl);
  await page.locator("#register").click();
  const card = await saveCard(page);
  await expect(card.getByText(words("save_passkey_title", { account: "Bitwarden" }))).toBeVisible();
  await expect(card.getByText("alice@example.com")).toBeVisible();
  await card.getByRole("button", { name: words("save"), exact: true }).click();
  const created = await result(page);
  expect(created).toMatchObject({
    kind: "create",
    isCredential: true,
    isAttestation: true,
    rawIdBytes: 16,
    extensions: { credProps: { rk: true } },
  });
  const registered = await verifyRegistrationResponse({
    response: created.json as never,
    expectedChallenge: CHALLENGE,
    expectedOrigin: new URL(siteUrl).origin,
    expectedRPID: "localhost",
    requireUserVerification: false,
  });
  expect(registered.verified).toBe(true);
  // kept as Bitwarden keeps passkeys, on a new login for the site
  expect(server.ciphers.some((c) => Array.isArray(c.login?.fido2Credentials))).toBe(true);

  await page.locator("#sign-in").click();
  const signIn = await passkeyCard(page);
  await signIn.getByRole("button", { name: /alice@example\.com/ }).click();
  const answer = await result(page);
  const info = registered.registrationInfo;
  if (!info) throw new Error("not registered");
  await checkSignIn(answer.json, siteUrl, info.credential.publicKey, info.credential.id);
});

test("tells the site a passkey it has is saved already", async ({ context, siteUrl }) => {
  const { passkey, id } = await bitwardenPasskey();
  await signedIn(context, siteUrl, passkey);
  const page = await site(context, siteUrl);
  await page.evaluate((id) => {
    (window as unknown as { ask: { exclude: string[] } }).ask.exclude = [id];
  }, id);
  await page.locator("#register").click();
  expect(await result(page)).toMatchObject({ kind: "create", error: "InvalidStateError" });
  const card = await passkeyCard(page);
  await expect(card.getByText(words("passkey_already_saved_title"))).toBeVisible();
});

test("saves another way when the user picks the browser", async ({ context, siteUrl }) => {
  const { server } = await signedIn(context, siteUrl);
  const page = await site(context, siteUrl);
  await browserPasskeys(page, false);
  await page.locator("#register").click();
  const card = await saveCard(page);
  await clickIn(card, card.getByRole("button", { name: words("save_another_way") }));
  // the browser's own authenticator made it: nothing saved in Bitwarden
  expect(await result(page)).toMatchObject({ kind: "create", isCredential: true });
  expect(server.ciphers.some((c) => Array.isArray(c.login?.fido2Credentials))).toBe(false);
});

test("offers its passkeys in the menu of the username field", async ({ context, siteUrl }) => {
  const { passkey, publicKey, id } = await bitwardenPasskey();
  await signedIn(context, siteUrl, passkey);
  const page = await site(context, siteUrl, "?conditional");
  await page.locator("#user").click();
  const menu = await menuFrame(page);
  await menu.getByRole("option", { name: /alice@example\.com/ }).click();
  const answer = await result(page);
  expect(answer).toMatchObject({ kind: "conditional", isCredential: true, isAssertion: true });
  await checkSignIn(answer.json, siteUrl, publicKey, id);
});
