// Who may ask the background what: each boundary by name, then every request against every kind
// of caller, and how a message's sender becomes a caller.

import { describe, expect, it } from "vitest";
import { ACCESS, type Caller, callerOf, type Extension, mayAsk, type Sender } from "../../src/background/access.ts";
import type { Request } from "../../src/messages.ts";

const ID = "ext-id";
const BASE = "chrome-extension://ext-id/";
const NONCE = "issued-to-tab-1";

const POPUP: Caller = { kind: "page" };
/** One of our pages opened in a tab (the setup page), or a page framing our pages. */
const IN_TAB: Caller = { kind: "page", tabId: 1, frameId: 0 };
const MENU: Caller = { kind: "page", tabId: 1, frameId: 3, menu: true };
const CONTENT: Caller = { kind: "content-script", tabId: 1, frameId: 0, url: "https://example.com/" };

const CALLERS = { popup: POPUP, "page in a tab": IN_TAB, menu: MENU, "content script": CONTENT };
const allowed = (type: Request["type"]) =>
  Object.entries(CALLERS)
    .filter(([, caller]) => mayAsk(caller, type))
    .map(([name]) => name);

describe("what each caller may ask", () => {
  it("a master password, an account's sign-in, or every saved login never go to the inline menu", () => {
    for (const type of [
      "unlock-with-password",
      "bitwarden-sign-in",
      "sign-in-credential",
      "sign-in-code",
      "search-logins",
      "fill-found",
      "remove-account",
      "add-account",
    ] as const) {
      expect([type, allowed(type)]).toEqual([type, ["popup", "page in a tab"]]);
    }
  });

  it("a code's digits, a found login's password and the passwords not saved yet are the popup's alone", () => {
    for (const type of [
      "copy-one-time-code",
      "found-password",
      "enter-shown-code",
      "unconfirmed-passwords",
      "save-unconfirmed-password",
    ] as const) {
      expect([type, allowed(type)]).toEqual([type, ["popup"]]);
    }
  });

  it("a bank's logins for a service's frame, and filling one there, are never the inline menu's", () => {
    for (const type of ["bank-connections", "fill-bank-connection"] as const) {
      expect([type, allowed(type)]).toEqual([type, ["popup", "page in a tab"]]);
    }
  });

  it("reporting a page is the user's to do, in our own pages, never the inline menu's", () => {
    for (const type of ["report-page", "report-preview", "report-news", "dismiss-fixed-report"] as const) {
      expect(allowed(type)).toEqual(["popup", "page in a tab"]);
    }
  });

  it("whether you're signed out of iCloud is for our own pages, never the inline menu", () => {
    expect(allowed("icloud-signed-out")).toEqual(["popup", "page in a tab"]);
  });

  it("what a page sends (forms, field questions) comes from our content script only", () => {
    for (const type of ["login-sent", "card-sent", "generated-form-gone", "autofill-status", "menu-host"] as const) {
      expect([type, allowed(type)]).toEqual([type, ["content script"]]);
    }
  });

  it("a content script asks for nothing else: not a fill, not the logins, not a code", () => {
    const others = Object.keys(ACCESS).filter((type) => ACCESS[type as Request["type"]] !== "content-script");
    expect(others.filter((type) => mayAsk(CONTENT, type as Request["type"]))).toEqual([]);
  });

  it("the menu asks what it shows and fills, for its own tab", () => {
    for (const type of [
      "list-logins",
      "fill-from-menu",
      "generate-passwords",
      "filled-password",
      "copied",
      "email-suggestions",
      "verify-code",
    ] as const) {
      expect(mayAsk(MENU, type)).toBe(true);
    }
  });

  it("Apple's sign-in form asks its one question, which nobody else does", () => {
    const form: Caller = { kind: "icloud-sign-in", tabId: 1 };
    expect(Object.keys(ACCESS).filter((type) => mayAsk(form, type as Request["type"]))).toEqual([
      "icloud-sign-in-hint",
    ]);
    expect(allowed("icloud-sign-in-hint")).toEqual([]);
  });

  it("refuses what it doesn't know", () => {
    expect(mayAsk(POPUP, "drop-everything" as Request["type"])).toBe(false);
  });
});

describe("a message's sender", () => {
  const extension: Extension = {
    id: ID,
    base: BASE,
    isMenuNonce: (tabId, nonce) => tabId === 1 && nonce === NONCE,
  };
  const from = (sender: Sender, type = "list-logins", menuNonce?: string) =>
    callerOf({ id: ID, ...sender }, { type, ...(menuNonce ? { menuNonce } : {}) }, extension);
  const page = (url: string) => ({ id: 1, url });

  it("is nobody from another extension", () => {
    expect(callerOf({ id: "other", url: `${BASE}popup.html` }, { type: "get-status" }, extension)).toBeUndefined();
  });

  it("is the popup outside any tab, or one of our pages in a tab", () => {
    expect(from({ url: `${BASE}popup.html` })).toEqual({ caller: { kind: "page" } });
    expect(from({ url: `${BASE}setup.html`, tab: page(`${BASE}setup.html`), frameId: 0 })).toEqual({
      caller: { kind: "page", tabId: 1, frameId: 0 },
    });
  });

  it("is the menu only with a nonce issued to its tab: a page can frame a copy of menu.html", () => {
    const menu = { url: `${BASE}menu.html`, tab: page("https://example.com/"), frameId: 3 };
    expect(from(menu, "list-logins", NONCE)).toEqual({ caller: { kind: "page", tabId: 1, frameId: 3, menu: true } });
    expect(from(menu)).toEqual({ refused: "menu-not-ours" });
    expect(from(menu, "list-logins", "made-up")).toEqual({ refused: "menu-not-ours" });
    expect(from({ ...menu, tab: { id: 2, url: "https://evil.example/" } }, "list-logins", NONCE)).toEqual({
      refused: "menu-not-ours",
    });
    expect(from({ url: `${BASE}menu.html` }, "list-logins", NONCE)).toEqual({ refused: "menu-not-ours" });
  });

  describe("Apple's sign-in form", () => {
    const FORM = "https://idmsa.apple.com/appleauth/auth/authorize/signin?frame_id=1";
    const form = (url: string, top: string, { frameId = 2, type = "icloud-sign-in-hint" } = {}) =>
      from({ url, frameId, tab: page(top) }, type);

    it("is heard inside icloud.com, asking its question", () => {
      expect(form(FORM, "https://www.icloud.com/")).toEqual({ caller: { kind: "icloud-sign-in", tabId: 1 } });
    });

    it("is not heard anywhere else, nor asking anything else", () => {
      expect(form(FORM, "https://evil.example/")).toBeUndefined();
      expect(form(FORM, "https://www.icloud.com.evil.example/")).toBeUndefined();
      expect(form(FORM, "http://www.icloud.com/")).toBeUndefined();
      expect(form(FORM, FORM, { frameId: 0 })).toBeUndefined();
      expect(form("https://idmsa.apple.com.evil.example/", "https://www.icloud.com/")).toBeUndefined();
      expect(form("https://www.icloud.com/", "https://www.icloud.com/")).toBeUndefined();
      for (const type of ["autofill-status", "login-sent", "fill", "email-suggestions"]) {
        expect([type, form(FORM, "https://www.icloud.com/", { type })]).toEqual([type, undefined]);
      }
    });
  });

  describe("a content script", () => {
    const script = (url: string, frameId: number, top = "https://example.com/login") =>
      from({ url, frameId, tab: page(top) }, "autofill-status");

    it("is heard in the page, and in the page's own iframes", () => {
      expect(script("https://example.com/login", 0)).toEqual({
        caller: { kind: "content-script", tabId: 1, frameId: 0, url: "https://example.com/login" },
      });
      expect(script("https://example.com/frame", 4)).toMatchObject({ caller: { frameId: 4 } });
    });

    it("is heard in a sign-in frame on another host of the page's site", () => {
      expect(script("https://sws-gateway-nr.schwab.com/login", 2, "https://client.schwab.com/")).toMatchObject({
        caller: { kind: "content-script" },
      });
    });

    it("is not heard in a frame of another site, nor another tenant of a shared domain", () => {
      expect(script("https://evil.example/login", 2)).toBeUndefined();
      expect(script("https://sws-gateway-nr.schwab.com/login", 2, "https://evil.example/")).toBeUndefined();
      expect(script("https://mallory.github.io/login", 2, "https://alice.github.io/")).toBeUndefined();
      // not over plain HTTP
      expect(script("http://login.example.com/", 2)).toBeUndefined();
    });

    it("is not heard asking what only our pages may", () => {
      expect(
        from({ url: "https://example.com/", frameId: 0, tab: page("https://example.com/") }, "fill"),
      ).toBeUndefined();
      expect(
        from({ url: "https://example.com/", frameId: 0, tab: page("https://example.com/") }, "copy-one-time-code"),
      ).toBeUndefined();
    });

    it("is nobody without a tab or a frame", () => {
      expect(from({ url: "https://example.com/" }, "autofill-status")).toBeUndefined();
      expect(
        from({ url: "https://example.com/", tab: page("https://example.com/") }, "autofill-status"),
      ).toBeUndefined();
    });
  });
});
