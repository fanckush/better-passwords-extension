import { describe, expect, it } from "vitest";
import { HideMyEmail, headerRule, type SignInFound, sheetLabel } from "../../src/aliases/icloud/hide-my-email.ts";
import { words } from "../support/messages.ts";

type Call = { url: string; init?: RequestInit };

/** A fake icloud.com: answers by path, records calls. */
function fakeICloud(routes: Record<string, () => { status?: number; body: unknown }>) {
  const calls: Call[] = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    calls.push({ url, ...(init ? { init } : {}) });
    const path = new URL(url).pathname;
    const route = routes[path];
    const { status = 200, body } = route ? route() : { status: 404, body: {} };
    return new Response(JSON.stringify(body), { status });
  };
  return { calls, fetchImpl };
}

const signedIn = () => ({
  body: { webservices: { premiummailsettings: { url: "https://p1-maildomainws.icloud.com" } } },
});
// setup.icloud.com's own words (2026-12-12): both come with a 421
const signedOut = () => ({ status: 421, body: { success: false, error: "Missing X-APPLE-WEBAUTH-TOKEN cookie" } });
const wrongOrigin = () => ({ status: 421, body: { success: false, error: "Invalid or missing Origin header" } });
const generated = () => ({ body: { success: true, result: { hme: "fresh@icloud.com" } } });

describe("HideMyEmail", () => {
  it("finds the address made for a site before", async () => {
    const icloud = fakeICloud({
      "/setup/ws/1/validate": signedIn,
      "/v2/hme/list": () => ({
        body: {
          success: true,
          result: {
            hmeEmails: [
              { hme: "old@icloud.com", label: "example.com", isActive: false },
              { hme: "kept@icloud.com", label: "example.com", isActive: true },
              { hme: "other@icloud.com", label: "other.test", isActive: true },
            ],
          },
        },
      }),
    });
    const hme = new HideMyEmail(icloud.fetchImpl);
    expect(await hme.addressesFor("example.com")).toEqual(["kept@icloud.com"]);
    expect(await hme.addressesFor("new.test")).toEqual([]);
    // the session is validated once and reused
    expect(icloud.calls.filter((c) => c.url.endsWith("/validate"))).toHaveLength(1);
    expect(icloud.calls.every((c) => c.init?.credentials === "include")).toBe(true);
  });

  it("finds one made in Apple's own sheet too, newest first, and never another site's", async () => {
    const addresses = [
      { hme: "sheet@icloud.com", label: "my-site-com", isActive: true },
      { hme: "dashed@icloud.com", label: "my--site-com", isActive: true },
      { hme: "here@icloud.com", label: "both.test", isActive: true, createTimestamp: 2 },
      { hme: "there@icloud.com", label: "both-test", isActive: true, createTimestamp: 3 },
      { hme: "off@icloud.com", label: "both.test", isActive: false, createTimestamp: 4 },
    ];
    const list = () => ({ body: { success: true, result: { hmeEmails: addresses } } });
    const icloud = fakeICloud({ "/setup/ws/1/validate": signedIn, "/v2/hme/list": list });
    const hme = new HideMyEmail(icloud.fetchImpl);
    expect(await hme.addressesFor("my.site.com")).toEqual(["sheet@icloud.com"]);
    expect(await hme.addressesFor("my-site.com")).toEqual(["dashed@icloud.com"]);
    expect(await hme.addressesFor("both.test")).toEqual(["there@icloud.com", "here@icloud.com"]);
    expect(await hme.addressesFor("site.com")).toEqual([]);
  });

  // the same examples as the app's tests (HideMyEmailTests.swift): both must agree
  it.each([
    ["example.com", "example-com"],
    ["my.site.com", "my-site-com"],
    ["my-site.com", "my--site-com"],
    ["xn--bcher-kva.example", "xn----bcher--kva-example"],
    ["localhost", "localhost"],
  ])("knows what the sheet lists %s under", (hostname, label) => {
    expect(sheetLabel(hostname)).toBe(label);
  });

  it("generates, then reserves with the site as its label", async () => {
    const icloud = fakeICloud({
      "/setup/ws/1/validate": signedIn,
      "/v1/hme/generate": () => ({ body: { success: true, result: { hme: "fresh@icloud.com" } } }),
      "/v1/hme/reserve": () => ({ body: { success: true, result: { hme: { hme: "fresh@icloud.com" } } } }),
    });
    const hme = new HideMyEmail(icloud.fetchImpl);
    const address = await hme.generate();
    expect(await hme.reserve(address, "example.com")).toBe("fresh@icloud.com");
    const reserve = icloud.calls.find((c) => c.url.endsWith("/v1/hme/reserve"));
    expect(JSON.parse(String(reserve?.init?.body))).toEqual({
      hme: "fresh@icloud.com",
      label: "example.com",
      note: "Created by Better Passwords",
    });
  });

  it("says when the browser isn't signed in to iCloud", async () => {
    const icloud = fakeICloud({ "/setup/ws/1/validate": signedOut });
    await expect(new HideMyEmail(icloud.fetchImpl).generate()).rejects.toMatchObject({ code: "signed-out" });
  });

  it.each([
    ["iCloud is down", async () => new Response("<html>Bad Gateway</html>", { status: 502 })],
    ["the answer can't be read", async () => new Response("<html>Hotel Wi-Fi</html>", { status: 200 })],
    [
      "the computer is offline",
      async () => {
        throw new TypeError("Failed to fetch");
      },
    ],
  ])("doesn't ask to sign in again when %s", async (_, fetchImpl) => {
    await expect(new HideMyEmail(fetchImpl).generate()).rejects.toMatchObject({
      code: "failed",
      message: words("error_icloud_failed"),
    });
  });

  it("sets icloud.com's Origin again when iCloud didn't get it, instead of asking to sign in", async () => {
    let origin = false;
    const icloud = fakeICloud({
      "/setup/ws/1/validate": () => (origin ? signedIn() : wrongOrigin()),
      "/v1/hme/generate": generated,
    });
    const restore = async () => {
      origin = true;
    };
    expect(await new HideMyEmail(icloud.fetchImpl, restore).generate()).toBe("fresh@icloud.com");
    // it can't be set: not a sign-out either, and asked only once more
    const never = fakeICloud({ "/setup/ws/1/validate": wrongOrigin });
    await expect(new HideMyEmail(never.fetchImpl).generate()).rejects.toMatchObject({ code: "failed" });
    expect(never.calls).toHaveLength(2);
  });

  it("checks the sign-in for the popup without asking iCloud again for five minutes", async () => {
    const icloud = fakeICloud({ "/setup/ws/1/validate": signedIn });
    const hme = new HideMyEmail(icloud.fetchImpl);
    await hme.check();
    await hme.check();
    expect(icloud.calls).toHaveLength(1);
    const out = new HideMyEmail(fakeICloud({ "/setup/ws/1/validate": signedOut }).fetchImpl);
    await expect(out.check()).rejects.toMatchObject({ code: "signed-out" });
  });

  it("takes a sign-in still waiting for its two-factor code as signed out, not as having no iCloud+", async () => {
    const icloud = fakeICloud({
      "/setup/ws/1/validate": () => ({
        body: { hsaChallengeRequired: true, webservices: { contacts: { url: "x" } } },
      }),
    });
    await expect(new HideMyEmail(icloud.fetchImpl).generate()).rejects.toMatchObject({ code: "signed-out" });
  });

  it("tells when the account has no iCloud+", async () => {
    const noService = fakeICloud({
      "/setup/ws/1/validate": () => ({ body: { webservices: { contacts: { url: "x" } } } }),
    });
    await expect(new HideMyEmail(noService.fetchImpl).generate()).rejects.toMatchObject({ code: "no-icloud-plus" });
    const inactive = fakeICloud({
      "/setup/ws/1/validate": () => ({
        body: {
          webservices: { premiummailsettings: { url: "https://p1-maildomainws.icloud.com", status: "inactive" } },
        },
      }),
    });
    await expect(new HideMyEmail(inactive.fetchImpl).generate()).rejects.toMatchObject({ code: "no-icloud-plus" });
    const refused = fakeICloud({
      "/setup/ws/1/validate": signedIn,
      "/v1/hme/generate": () => ({
        body: { success: false, error: { errorMessage: "Upgrade to iCloud+ to use this." } },
      }),
    });
    await expect(new HideMyEmail(refused.fetchImpl).generate()).rejects.toMatchObject({ code: "no-icloud-plus" });
  });

  it("checks the sign-in again when the service refuses it, and carries on", async () => {
    let stale = false;
    const icloud = fakeICloud({
      "/setup/ws/1/validate": () => {
        stale = false;
        return signedIn();
      },
      "/v1/hme/generate": () => (stale ? { status: 421, body: {} } : generated()),
    });
    const hme = new HideMyEmail(icloud.fetchImpl);
    await hme.generate();
    stale = true;
    expect(await hme.generate()).toBe("fresh@icloud.com");
    expect(icloud.calls.filter((c) => c.url.endsWith("/validate"))).toHaveLength(2);
  });

  it("asks to sign in when that check says the session is over", async () => {
    let over = false;
    const icloud = fakeICloud({
      "/setup/ws/1/validate": () => (over ? signedOut() : signedIn()),
      "/v1/hme/generate": () => (over ? { status: 401, body: {} } : generated()),
    });
    const hme = new HideMyEmail(icloud.fetchImpl);
    await hme.generate();
    over = true;
    await expect(hme.generate()).rejects.toMatchObject({ code: "signed-out" });
  });

  it("doesn't ask someone signed in to sign in when only the service refuses", async () => {
    const icloud = fakeICloud({
      "/setup/ws/1/validate": signedIn,
      "/v1/hme/generate": () => ({ status: 401, body: {} }),
    });
    await expect(new HideMyEmail(icloud.fetchImpl).generate()).rejects.toMatchObject({ code: "failed" });
    expect(icloud.calls.filter((c) => c.url.endsWith("/generate"))).toHaveLength(2);
  });

  it.each<[string, () => { status?: number; body: unknown }, SignInFound[]]>([
    ["kept, with Keep me signed in", () => ({ body: { ...signedIn().body, isExtendedLogin: true } }), ["kept"]],
    [
      "one that ends with the browser",
      () => ({ body: { ...signedIn().body, isExtendedLogin: false } }),
      ["until-quit"],
    ],
    ["one iCloud says nothing more about", signedIn, ["until-quit"]],
    ["over", signedOut, ["ended"]],
    ["unknown, when iCloud fails", () => ({ status: 502, body: {} }), []],
  ])("tells what it found of the sign-in: %s", async (_, validate, expected) => {
    const found: SignInFound[] = [];
    const icloud = fakeICloud({ "/setup/ws/1/validate": validate, "/v1/hme/generate": generated });
    const hme = new HideMyEmail(icloud.fetchImpl, undefined, undefined, (signIn) => found.push(signIn));
    await hme.generate().catch(() => {});
    expect(found).toEqual(expected);
  });

  it("renews by checking again, even just after a check", async () => {
    const icloud = fakeICloud({ "/setup/ws/1/validate": signedIn, "/v1/hme/generate": generated });
    const hme = new HideMyEmail(icloud.fetchImpl);
    await hme.generate();
    await hme.renew();
    expect(icloud.calls.filter((c) => c.url.endsWith("/validate"))).toHaveLength(2);
  });

  it("passes on iCloud's own error message", async () => {
    const icloud = fakeICloud({
      "/setup/ws/1/validate": signedIn,
      "/v1/hme/generate": () => ({ body: { success: false, error: { errorMessage: "You've reached the limit." } } }),
    });
    await expect(new HideMyEmail(icloud.fetchImpl).generate()).rejects.toMatchObject({
      code: "failed",
      message: "You've reached the limit.",
    });
  });
});

describe("headerRule", () => {
  it("only touches our background's requests to iCloud", () => {
    expect(headerRule("ocongmkplhijgajnipnhhggfcjfdilgj").condition).toEqual({
      requestDomains: ["icloud.com"],
      // a website's service worker has no tab either: only requests we start qualify
      initiatorDomains: ["ocongmkplhijgajnipnhhggfcjfdilgj"],
      tabIds: [-1],
      resourceTypes: ["xmlhttprequest"],
    });
  });
});
