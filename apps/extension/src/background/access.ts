// Who may ask the background what. Every request names who may send it (ACCESS): a new request
// can't be added without saying. A message's sender is sorted into a caller first (callerOf): our
// content script in a page's frame, or one of our own pages, the inline menu included only with a
// nonce we issued to its tab (menu.html is web-accessible, so a page can frame a copy of it).

import type { Request } from "../messages.ts";
import { isSameSiteFrame } from "../same-site-frame.ts";
import { sameFillableOrigin } from "../url-policy.ts";

/**
 * Who sent a request. Extension pages may ask what their access allows; when they live inside a
 * tab (the inline menu iframe), every tab-scoped request is bound to that tab, whatever `tabId`
 * they pass.
 */
export type Caller =
  // `menu`: the inline menu, a frame on a web page, where a master password is never typed
  | { kind: "page"; tabId?: number; frameId?: number; menu?: true }
  | { kind: "content-script"; tabId: number; frameId: number; url: string }
  // Apple's sign-in form on icloud.com (see icloud-sign-in.content.ts): another site's frame, which
  // may ask its one question and nothing else
  | { kind: "icloud-sign-in"; tabId: number };

/**
 * - "content-script": our content script, in a page or a frame it may fill (see callerOf)
 * - "icloud-sign-in": our content script in Apple's sign-in form, inside icloud.com only
 * - "popup": the toolbar popup only, never a page in a tab: what no page should ever see
 *   (a code's digits, a found login's password, the passwords not saved yet)
 * - "ours": our own pages, but not the inline menu, which sits on a website: master passwords,
 *   accounts, searching every login
 * - "pages": any of our pages, the inline menu included
 */
export type Access = "content-script" | "icloud-sign-in" | "popup" | "ours" | "pages";

export const ACCESS: { readonly [T in Request["type"]]: Access } = {
  // what a page's content script tells, and asks for its fields
  "autofill-status": "content-script",
  "menu-icons": "content-script",
  "generated-username": "content-script",
  "generated-form-gone": "content-script",
  "login-sent": "content-script",
  "login-edited": "content-script",
  "login-form-gone": "content-script",
  "card-sent": "content-script",
  "card-form-gone": "content-script",
  "passkey-request": "content-script",
  "passkey-done": "content-script",
  "menu-host": "content-script",
  "menu-host-event": "content-script",
  // for a report of the page: a few fixed words
  "menu-not-opened": "content-script",
  "fill-settled": "content-script",

  "icloud-sign-in-hint": "icloud-sign-in",

  "found-password": "popup",
  "copy-one-time-code": "popup",
  // asks for Windows Hello
  "enter-shown-code": "popup",
  // the menu reads only the page it's on, when its field asks
  "find-code-setups": "popup",
  "give-code-setup": "popup",
  "unconfirmed-passwords": "popup",
  "save-unconfirmed-password": "popup",
  // the popup (or its small window) asking for the master password before a passkey is used
  "confirm-user": "popup",
  "confirm-user-cancel": "popup",
  // only the browser's own UI may lower a page's security; the menu, on that page, may only stop it
  "insecure-page": "popup",
  "allow-insecure-host": "popup",

  "unlock-with-password": "ours",
  "bitwarden-sign-in": "ours",
  "bitwarden-server": "ours",
  "bitwarden-send-email-code": "ours",
  "sign-in-logins": "ours",
  "sign-in-credential": "ours",
  "sign-in-codes": "ours",
  "sign-in-code": "ours",
  "remove-account": "ours",
  "link-strongbox": "ours",
  "strongbox-setup": "ours",
  "open-strongbox": "ours",
  "add-strongbox-databases": "ours",
  "order-accounts": "ours",
  "add-account": "ours",
  "search-logins": "ours",
  "fill-found": "ours",
  // a bank's logins, offered for a service's frame on the page (docs/bank-connections.md)
  "bank-connections": "ours",
  // what it sends is for the user to decide, never a page
  "report-page": "ours",
  "report-preview": "ours",
  "report-news": "ours",
  "dismiss-fixed-report": "ours",
  "dismiss-report-answer": "ours",
  "fill-bank-connection": "ours",
  // the popup's Hide My Email setting
  "icloud-signed-out": "ours",

  "get-status": "pages",
  "request-code": "pages",
  "verify-code": "pages",
  "unlock-with-touch-id": "pages",
  // only shows the app's window: the user unlocks there, never on the page
  "unlock-in-app": "pages",
  lock: "pages",
  "list-accounts": "pages",
  "open-unlock": "pages",
  // only opens the popup's report screen: the user sends from there
  "open-report": "pages",
  "menu-click-ignored": "pages",
  "check-unlock-keys": "pages",
  "retry-connection": "pages",
  "install-update": "pages",
  "get-settings": "pages",
  "set-settings": "pages",
  "set-account-settings": "pages",
  "popup-intent": "pages",
  "list-logins": "pages",
  fill: "pages",
  "stop-insecure-host": "pages",
  "fill-from-menu": "pages",
  "list-one-time-codes": "pages",
  "fill-one-time-code": "pages",
  "fill-one-time-code-from-menu": "pages",
  "add-code": "pages",
  "add-code-in-app": "pages",
  "fill-added-code": "pages",
  // the page showed the key itself
  "copy-setup-key": "pages",
  "list-cards": "pages",
  "fill-card-from-menu": "pages",
  "generate-passwords": "pages",
  "use-generated-password": "pages",
  // the page it's filled into has it already
  "filled-password": "pages",
  // only starts the clock that clears the clipboard
  copied: "pages",
  "email-suggestions": "pages",
  "enable-hide-my-email": "pages",
  "dismiss-hide-my-email-hint": "pages",
  "generate-hide-my-email": "pages",
  "use-hide-my-email": "pages",
  "create-hide-my-email": "pages",
  "fill-email": "pages",
  "dismiss-companion-emails-hint": "pages",
  "menu-resize": "pages",
  "menu-close": "pages",
  "menu-focus-field": "pages",
  "menu-show-passkeys": "pages",
  "save-card": "pages",
  "save-card-answer": "pages",
  "save-card-resize": "pages",
  "passkey-card": "pages",
  "passkey-card-answer": "pages",
  "passkey-card-resize": "pages",
  "use-passkey-from-menu": "pages",
  "open-passwords-app": "pages",
  "open-icloud": "pages",
  "open-icloud-plus": "pages",
  "open-companion-page": "pages",
  "open-browser-passwords": "pages",
  "browser-passwords-changed": "pages",
  "open-companion-app": "pages",
  "open-setup-page": "pages",
  "setup-seen": "pages",
};

/** Whether `caller` may send a request of this type. */
export function mayAsk(caller: Caller, type: Request["type"]): boolean {
  switch (ACCESS[type] as Access | undefined) {
    case "content-script":
      return caller.kind === "content-script";
    case "icloud-sign-in":
      return caller.kind === "icloud-sign-in";
    case "popup":
      return caller.kind === "page" && caller.tabId === undefined;
    case "ours":
      return caller.kind === "page" && !caller.menu;
    case "pages":
      return caller.kind === "page";
    default:
      return false;
  }
}

/** Apple's sign-in form, and the only site it may be in for "icloud-sign-in". */
const APPLE_SIGN_IN = "https://idmsa.apple.com";
const ICLOUD = "https://www.icloud.com";

const originOf = (url: string | undefined) => (url && URL.canParse(url) ? new URL(url).origin : undefined);

/** What the browser says about a message's sender. */
export interface Sender {
  id?: string | undefined;
  url?: string | undefined;
  tab?: { id?: number | undefined; url?: string | undefined } | undefined;
  frameId?: number | undefined;
}

export interface Extension {
  id: string;
  /** Its pages' address, ending in "/". */
  base: string;
  /** Whether `nonce` is one issued to a menu in tab `tabId`. */
  isMenuNonce(tabId: number, nonce: unknown): boolean;
}

/**
 * Who sent `request`: a caller, a copy of the menu we didn't open (refused, saying so), or
 * nothing to answer (another extension, a frame of another site, a request it can't send).
 */
export function callerOf(
  sender: Sender,
  request: { type: string; menuNonce?: unknown },
  extension: Extension,
): { caller: Caller } | { refused: "menu-not-ours" } | undefined {
  if (sender.id !== extension.id) return undefined;
  const tabId = sender.tab?.id;
  if (sender.url?.startsWith(extension.base)) {
    const isMenu = new URL(sender.url).pathname === "/menu.html";
    if (isMenu && (tabId === undefined || !extension.isMenuNonce(tabId, request.menuNonce))) {
      return { refused: "menu-not-ours" };
    }
    if (tabId === undefined) return { caller: { kind: "page" } };
    return {
      caller: {
        kind: "page",
        tabId,
        ...(sender.frameId === undefined ? {} : { frameId: sender.frameId }),
        ...(isMenu ? { menu: true as const } : {}),
      },
    };
  }
  const { frameId, url } = sender;
  if (tabId === undefined || frameId === undefined || !url) return undefined;
  const access = ACCESS[request.type as Request["type"]];
  if (access === "icloud-sign-in") {
    const inICloud = originOf(url) === APPLE_SIGN_IN && originOf(sender.tab?.url) === ICLOUD && frameId !== 0;
    return inICloud ? { caller: { kind: "icloud-sign-in", tabId } } : undefined;
  }
  if (access !== "content-script") return undefined;
  // the page, one of its own iframes (which also checks every frame around it), or a sign-in
  // frame of the page's site right inside it
  const fillable = frameId === 0 || sameFillableOrigin(url, sender.tab?.url) || isSameSiteFrame(url, sender.tab?.url);
  return fillable ? { caller: { kind: "content-script", tabId, frameId, url } } : undefined;
}
