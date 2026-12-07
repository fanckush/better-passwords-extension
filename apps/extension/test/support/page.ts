// Runs one of the extension's pages (the popup, the setup page, the inline menu) in happy-dom, as
// it is, against a fake background: what the page asks goes to `background`, what it would open
// is recorded. Pages talk to the background only through messages, so this is what they see.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { vi } from "vitest";
import type { AccountView } from "../../src/accounts/types.ts";
import { DEFAULT_SETTINGS, type Request, type Settings, type Status } from "../../src/messages.ts";
import { getMessage } from "./messages.ts";

export const EXTENSION = "chrome-extension://test-extension";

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

/** An Apple Passwords account as the background shows it. */
export function appleView(state: AccountView["state"], extra: Partial<AccountView> = {}): AccountView {
  return {
    id: "apple",
    provider: "apple",
    label: "Apple Passwords",
    state,
    unlock: { kind: "pairing-code", digits: 6 },
    capabilities: {
      oneTimeCodes: true,
      cards: false,
      savePasswords: true,
      saveCards: false,
      openApp: true,
      asksBeforeSaving: true,
      searchLogins: "site",
    },
    settings: { lockOnScreenLock: true, touchId: true, lockAfterMinutes: 0 },
    ...extra,
  };
}

/** A Bitwarden account as the background shows it. */
export function bitwardenView(state: AccountView["state"], extra: Partial<AccountView> = {}): AccountView {
  return {
    id: "bitwarden-1",
    provider: "bitwarden",
    label: "Bitwarden",
    detail: "alice@example.com",
    state,
    unlock: { kind: "password" },
    capabilities: {
      oneTimeCodes: true,
      cards: true,
      savePasswords: true,
      saveCards: true,
      openApp: true,
      asksBeforeSaving: false,
      searchLogins: "text",
    },
    settings: { lockOnScreenLock: true, touchId: false, lockAfterMinutes: 0 },
    ...extra,
  };
}

export const PAIRING_CODE = "246810";

/**
 * A background with Apple Passwords, which unlocks with the code it shows: what the popup and the
 * menu ask most. `status` adds to what get-status says; `more` answers anything else first.
 */
export function appleBackground(
  options: { state?: AccountView["state"]; status?: Partial<Status>; settings?: Partial<Settings>; more?: Answer } = {},
) {
  const world = {
    state: options.state ?? "locked",
    codesShown: 0,
    settings: { ...DEFAULT_SETTINGS, ...options.settings } as Settings,
  };
  const answer: Answer = (request) => {
    const more = options.more?.(request);
    if (more !== undefined) return more;
    const status = () => ({ accounts: [appleView(world.state)], companion: "not-installed", ...options.status });
    switch (request.type) {
      case "get-status":
        return status();
      case "request-code":
        if (world.state === "unlocked") return status();
        if (request.fresh || world.state !== "unlocking") world.codesShown++;
        world.state = "unlocking";
        return status();
      case "verify-code":
        if (request.code !== PAIRING_CODE) throw new Error(getMessage("error_incorrect_code"));
        world.state = "unlocked";
        return status();
      case "lock":
        world.state = "locked";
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
      case "list-cards":
      case "unconfirmed-passwords":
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
  name: "popup" | "setup" | "menu" | "save" | "companion",
  answer: Answer,
  { search = "", tabUrl = "https://example.com/login" }: { search?: string; tabUrl?: string } = {},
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
  const session = new Map<string, unknown>();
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
      onMessage: { addListener: (listener: (typeof listeners)[number]) => listeners.push(listener) },
    },
    tabs: {
      query: async () => [{ id: 1, url: tabUrl, active: true }],
      get: async (id: number) => ({ id, url: tabUrl }),
      create: async ({ url }: { url: string }) => {
        opened.push(url);
        return { id: 9 };
      },
    },
    windows: { create: async () => ({}) },
    storage: {
      session: {
        get: async (key: string) => (session.has(key) ? { [key]: session.get(key) } : {}),
        set: async (items: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(items)) session.set(key, value);
        },
        remove: async (key: string) => void session.delete(key),
      },
    },
    permissions: { contains: async () => true, request: async () => true },
  };
  window.close = () => {
    closed = true;
  };
  await import(`../../entrypoints/${name}/main.ts`);
  await settle();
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
