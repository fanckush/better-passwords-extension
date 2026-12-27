// Runs one of the extension's pages (the popup, the setup page, the inline menu) in happy-dom, as
// it is, against a fake background: what the page asks goes to `background`, what it would open
// is recorded. Pages talk to the background only through messages, so this is what they see.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { vi } from "vitest";
import type { AccountView } from "../../src/accounts/types.ts";
import { appleView, bitwardenView } from "./views.ts";

export { appleView, bitwardenView } from "./views.ts";

import { DEFAULT_SETTINGS, type Request, type Settings, type Status } from "../../src/messages.ts";
import { asksFor, opensNow } from "../../src/user-check.ts";
import { getMessage } from "./messages.ts";

export const EXTENSION = "chrome-extension://test-extension";

/**
 * The browser's session storage: kept while the popup closes and opens again, until closePage()
 * (as is the pages' localStorage, which happy-dom keeps for the window).
 */
const session = new Map<string, unknown>();

/** What the fake background answers a request with; a thrown error is the page's error. */
export type Answer = (request: Request & { menuNonce?: string }) => unknown;

export interface OpenedPage {
  /** Every request the page sent, in order. */
  requests: (Request & { menuNonce?: string })[];
  /** Tabs the page opened. */
  opened: string[];
  /** Messages for the page, as the background broadcasts them (accounts changed, say). */
  tell(message: unknown): void;
  /** Whether the page closed its window. */
  closed(): boolean;
}

export const PAIRING_CODE = "246810";

/** The browser's own password manager, as the pages' browser has it: back to this after each test. */
const BROWSER_MANAGER = {
  /** Whether it offers to save passwords. */
  on: true,
  /** Whether we have the "privacy" permission, and what the user answers when asked for it. */
  permission: false,
  allow: true,
  /** An administrator's, or another extension's: our change does nothing. */
  locked: false,
};
export const browserManager = { ...BROWSER_MANAGER };

/**
 * A background with Apple Passwords, which unlocks with the code it shows: what the popup and the
 * menu ask most. `status` adds to what get-status says; `more` answers anything else first.
 */
export function appleBackground(
  options: {
    state?: AccountView["state"];
    status?: Partial<Status>;
    settings?: Partial<Settings>;
    more?: Answer;
    /** The companion app enters the code after Touch ID (cancelled in macOS's dialog: `cancelTouchId`). */
    touchId?: boolean;
    cancelTouchId?: boolean;
  } = {},
) {
  const world = {
    state: options.state ?? "locked",
    codesShown: 0,
    settings: { ...DEFAULT_SETTINGS, ...options.settings } as Settings,
  };
  const answer: Answer = (request) => {
    const more = options.more?.(request);
    if (more !== undefined) return more;
    const touchId = options.touchId && world.state !== "unlocked";
    const view = appleView(
      world.state,
      touchId ? { unlock: { kind: "pairing-code", digits: 6, touchId: true, by: "touch-id" } } : {},
    );
    const status = () => ({
      accounts: [view],
      companion: options.touchId ? "ready" : "not-installed",
      ...(options.touchId ? { userCheck: "touch-id" as const } : {}),
      ...options.status,
    });
    switch (request.type) {
      case "get-status":
        return status();
      case "request-code":
        if (world.state === "unlocked") return status();
        if (request.fresh || world.state !== "unlocking") world.codesShown++;
        world.state = "unlocking";
        return status();
      case "list-accounts":
        return status().accounts;
      case "verify-code":
        if (request.code !== PAIRING_CODE) throw new Error(getMessage("error_incorrect_code"));
        world.state = "unlocked";
        return status();
      case "lock":
        world.state = "locked";
        return status();
      case "unlock-with-touch-id":
        if (options.cancelTouchId) throw new Error("Touch ID was cancelled.");
        world.state = "unlocked";
        return status();
      case "open-unlock":
        return null;
      case "get-settings":
        return world.settings;
      case "set-settings":
        Object.assign(world.settings, request.settings);
        return world.settings;
      case "popup-intent":
        return { hideMyEmailConsent: false };
      case "list-logins":
        return { logins: [] };
      case "list-one-time-codes":
        return { codes: [] };
      case "list-cards":
      case "unconfirmed-passwords":
      case "bank-connections":
        return [];
      default:
        return null;
    }
  };
  return { world, answer };
}

export const MASTER_PASSWORD = "correct horse";

/**
 * A background with Apple Passwords and a Bitwarden account (both locked by default), which unlocks
 * with MASTER_PASSWORD, or Touch ID once on. `keys`: what the companion app says it can do for it.
 */
export function bitwardenBackground(
  options: {
    apple?: AccountView["state"];
    /** "none": no Bitwarden account yet (signing in adds one). */
    bitwarden?: AccountView["state"] | "none";
    keys?: Status["companionUnlockKeys"];
    /** How the Mac checks it's the user, as the app says; left out: it doesn't. */
    check?: Status["userCheck"];
    /** Unlocking with the Mac's password is on. */
    macPassword?: boolean;
    /** Bitwarden asks for a two-step code at sign-in. */
    twoStep?: boolean;
    /** Answers anything first (undefined: the usual answer). */
    more?: Answer;
    touchId?: boolean;
    /** Touch ID cancelled in macOS's dialog. */
    cancelTouchId?: boolean;
    settings?: Partial<Settings>;
  } = {},
) {
  const world = {
    apple: options.apple ?? "locked",
    bitwarden: (options.bitwarden ?? "locked") as AccountView["state"] | "none",
    keys: options.keys ?? ("not-installed" as Status["companionUnlockKeys"]),
    check: options.check ?? (options.keys === "ready" ? ("touch-id" as const) : undefined),
    macPassword: options.macPassword ?? false,
    touchId: options.touchId ?? false,
    settings: { ...DEFAULT_SETTINGS, ...options.settings } as Settings,
  };
  const opens = () => world.touchId && opensNow(world.check, world.macPassword);
  const by = () => {
    const asked = asksFor(world.check);
    return asked ? { by: asked } : {};
  };
  const accountSettings = () => ({
    lockOnScreenLock: true,
    touchId: world.touchId,
    macPassword: world.touchId && world.macPassword,
    lockAfterMinutes: 0,
    passkeys: true,
  });
  const status = (): Status => ({
    accounts: [
      appleView(world.apple),
      ...(world.bitwarden === "none"
        ? []
        : [
            bitwardenView(world.bitwarden, {
              unlock: {
                kind: "password",
                ...(opens() && world.bitwarden === "locked" ? { touchId: true, ...by() } : {}),
              },
              settings: accountSettings(),
            }),
          ]),
    ],
    companion: "not-installed",
    ...(world.keys ? { companionUnlockKeys: world.keys } : {}),
    ...(world.check ? { userCheck: world.check } : {}),
  });
  const cancelled = () => Object.assign(new Error("Touch ID was cancelled."), { code: "cancelled" });
  const answer: Answer = (request) => {
    const more = options.more?.(request);
    if (more !== undefined) return more;
    switch (request.type) {
      case "get-status":
        return status();
      case "bitwarden-sign-in":
        if (request.password !== MASTER_PASSWORD) throw new Error(getMessage("error_wrong_master_password"));
        if (options.twoStep && !request.twoFactor) return { status: "two-factor", providers: [0] };
        world.bitwarden = "unlocked";
        return { status: "signed-in", account: "bitwarden-1" };
      case "bitwarden-server":
        return null;
      case "remove-account":
        if (request.account === "bitwarden-1") world.bitwarden = "none";
        return status();
      case "add-account":
        return status();
      case "check-unlock-keys":
        return { keys: world.keys, ...(world.check ? { check: world.check } : {}) };
      case "sign-in-logins":
        return { logins: [] };
      case "list-accounts":
        return status().accounts;
      case "unlock-with-password":
        if (request.password !== MASTER_PASSWORD) throw new Error(getMessage("error_wrong_master_password"));
        world.bitwarden = "unlocked";
        if (request.turnOnTouchId) {
          world.touchId = true;
          world.macPassword = request.macPassword ?? false;
        }
        return status();
      case "unlock-with-touch-id":
        if (options.cancelTouchId) throw cancelled();
        if (request.account === "bitwarden-1") world.bitwarden = "unlocked";
        else world.apple = "unlocked";
        return status();
      case "set-account-settings":
        if (request.settings.touchId !== undefined) {
          if (options.cancelTouchId) throw cancelled();
          world.touchId = request.settings.touchId;
          world.macPassword = false;
        }
        if (request.settings.macPassword !== undefined) {
          if (options.cancelTouchId) throw cancelled();
          world.macPassword = request.settings.macPassword;
          world.touchId = world.macPassword || world.check === "touch-id";
        }
        return accountSettings();
      case "lock":
        if (request.account === undefined || request.account === "bitwarden-1") world.bitwarden = "locked";
        if (request.account === undefined || request.account === "apple") world.apple = "locked";
        return status();
      case "request-code":
        if (world.apple !== "unlocked") world.apple = "unlocking";
        return status();
      case "get-settings":
        return world.settings;
      case "set-settings":
        Object.assign(world.settings, request.settings);
        return world.settings;
      case "popup-intent":
        return { hideMyEmailConsent: false };
      case "list-logins":
        return { logins: [] };
      case "list-one-time-codes":
        return { codes: [] };
      case "unconfirmed-passwords":
      case "list-cards":
      case "bank-connections":
        return [];
      default:
        return null;
    }
  };
  return { world, answer };
}

/**
 * Opens `entrypoints/<name>/index.html` at `search`, in a tab on `tabUrl` (the popup's active tab,
 * or the page the menu is on), and waits for its first draw.
 */
export async function openPage(
  name: "popup" | "options" | "setup" | "menu" | "save" | "companion",
  answer: Answer,
  {
    search = "",
    tabUrl = "https://example.com/login",
    tabVisibility = "visible",
    wait = 1_500,
  }: {
    search?: string;
    tabUrl?: string;
    /** What the tab's page says of itself: hidden behind a tab the browser shows otherwise (Ardia's WebKit). */
    tabVisibility?: DocumentVisibilityState;
    /** How long the page runs before this returns. */
    wait?: number;
  } = {},
): Promise<OpenedPage> {
  vi.resetModules();
  // pages wait for focus, poll, debounce: time passes only as settle() says
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  document.hasFocus = () => true;
  const html = readFileSync(resolve(import.meta.dirname, `../../entrypoints/${name}/index.html`), "utf8");
  const body = /<body[^>]*>([\s\S]*)<\/body>/.exec(html)?.[1] ?? "";
  document.head.innerHTML = "";
  document.body.innerHTML = body.replace(/<script[\s\S]*?<\/script>/g, "");
  history.replaceState(null, "", `/${name}.html${search}`);

  const requests: OpenedPage["requests"] = [];
  const opened: string[] = [];
  const listeners: ((message: unknown, sender: { id: string }) => unknown)[] = [];
  let closed = false;
  const port = () => ({
    name: "",
    onDisconnect: { addListener() {} },
    onMessage: { addListener() {} },
    postMessage() {},
    disconnect() {},
  });
  (globalThis as { browser?: unknown }).browser = {
    i18n: { getMessage, getUILanguage: () => "en" },
    runtime: {
      id: "test-extension",
      getURL: (path: string) => `${EXTENSION}${path.startsWith("/") ? "" : "/"}${path}`,
      getManifest: () => ({ version: "1.0.0", name: "Better Passwords" }),
      getPlatformInfo: async () => ({ os: "mac", arch: "arm" }),
      sendMessage: async (request: Request & { menuNonce?: string }) => {
        requests.push(request);
        try {
          return { ok: true, value: await answer(request) };
        } catch (error) {
          return { ok: false, error: (error as Error).message, code: (error as { code?: string }).code };
        }
      },
      connect: port,
      openOptionsPage: async () => void opened.push(`${EXTENSION}/options.html`),
      onMessage: { addListener: (listener: (typeof listeners)[number]) => listeners.push(listener) },
    },
    tabs: {
      query: async () => [{ id: 1, url: tabUrl, active: true }],
      get: async (id: number) => ({ id, url: tabUrl }),
      getCurrent: async () => ({ id: 7, url: `${EXTENSION}/${name}.html` }),
      // a picture of the tab: none here, which is what a page the browser won't show gives
      captureVisibleTab: async () => {
        throw new Error("no picture");
      },
      remove: async () => {
        closed = true;
      },
      create: async ({ url }: { url: string }) => {
        opened.push(url);
        return { id: 9 };
      },
    },
    scripting: { executeScript: async () => [{ frameId: 0, result: tabVisibility }] },
    windows: { create: async () => ({}) },
    storage: {
      onChanged: { addListener() {} },
      session: {
        get: async (key: string) => (session.has(key) ? { [key]: session.get(key) } : {}),
        set: async (items: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(items)) session.set(key, value);
        },
        remove: async (key: string) => void session.delete(key),
      },
    },
    permissions: {
      contains: async ({ permissions }: { permissions?: string[] }) =>
        !permissions?.includes("privacy") || browserManager.permission,
      request: async ({ permissions }: { permissions?: string[] }) => {
        if (!permissions?.includes("privacy")) return true;
        browserManager.permission ||= browserManager.allow;
        return browserManager.permission;
      },
      remove: async ({ permissions }: { permissions?: string[] }) => {
        if (permissions?.includes("privacy")) browserManager.permission = false;
        return true;
      },
    },
    privacy: {
      services: {
        passwordSavingEnabled: {
          get: async () => ({ value: browserManager.on }),
          set: async ({ value }: { value: boolean }) => {
            if (!browserManager.locked) browserManager.on = value;
          },
          clear: async () => {
            browserManager.on = true;
          },
        },
      },
    },
  };
  window.close = () => {
    closed = true;
  };
  await import(`../../entrypoints/${name}/main.ts`);
  await settle(wait);
  return {
    requests,
    opened,
    tell: (message) => {
      for (const listener of listeners) listener(message, { id: "test-extension" });
    },
    closed: () => closed,
  };
}

/** Lets `ms` pass for the page, and its pending work (its requests, their answers, its draws) finish. */
export async function settle(ms = 1_500) {
  await vi.advanceTimersByTimeAsync(ms);
}

/** Back to real time, after each test that opened a page. */
export function closePage() {
  vi.useRealTimers();
  session.clear();
  localStorage.clear();
  Object.assign(browserManager, BROWSER_MANAGER);
}

/** The page's visible text, squeezed: what a person reads. */
export const text = () => (document.body.textContent ?? "").replace(/\s+/g, " ");

/** The button (or link, or role=button) whose text or label is `name`. */
export function button(name: string): HTMLElement {
  const all = [...document.querySelectorAll<HTMLElement>("button, a, [role=button], [role=menuitem], [role=option]")];
  const found = all.find((el) => labelOf(el) === name || (el.textContent ?? "").replace(/\s+/g, " ").trim() === name);
  if (!found) throw new Error(`no button "${name}" in: ${text()}`);
  return found;
}

/** An element's accessible name as the page set it (attribute, or ariaLabel property). */
const labelOf = (el: Element) =>
  el.getAttribute("aria-label") ?? (el as HTMLElement & { ariaLabel?: string }).ariaLabel;

/** The field labelled `label`. */
export function field(label: string): HTMLInputElement {
  const found = [...document.querySelectorAll<HTMLInputElement>("input, textarea")].find(
    (el) =>
      labelOf(el) === label ||
      el.placeholder === label ||
      // a label may carry a detail line after the name
      [...(el.labels ?? [])].some((l) => (l.textContent ?? "").replace(/\s+/g, " ").trim().startsWith(label)),
  );
  if (!found) throw new Error(`no field "${label}" in: ${text()}`);
  return found;
}

/** Types `value` into the field labelled `label`. */
export function typeInto(field: HTMLInputElement, value: string) {
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * A click as a person makes it. The inline menu acts only on trusted clicks (its clickjacking guard,
 * which happy-dom's own visibility can't take part in), so this one says it is.
 */
export function choose(element: Element) {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "isTrusted", { value: true });
  element.dispatchEvent(event);
}

/** The menu's row (an option) whose text includes `name`. */
export function option(name: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>("[role=option]")].find((el) =>
    (el.textContent ?? "").includes(name),
  );
  if (!found) throw new Error(`no row "${name}" in: ${text()}`);
  return found;
}

/** What the menu's own page sends it, as our content script does (by way of the background). */
export function menuMessage(page: OpenedPage, message: Record<string, unknown>, nonce = MENU_NONCE) {
  page.tell({ ...message, nonce });
}

export const MENU_NONCE = "menu-nonce";

/** The menu's address, for a field of `kind` (see InlineMenu's URL). */
export const menuHash = (params: Record<string, string> = {}) =>
  `#${new URLSearchParams({ nonce: MENU_NONCE, kind: "login", field: "username", scheme: "light", ...params })}`;

/**
 * Whether the menu last asked to be shown: it asks for no room at all while hidden. (How much room
 * it asks for otherwise takes layout, which happy-dom doesn't do.)
 */
export function menuShown(page: OpenedPage): boolean {
  const sizes = page.requests.filter((r) => r.type === "menu-resize") as { height: number }[];
  return sizes.length > 0 && sizes.at(-1)?.height !== 0;
}
