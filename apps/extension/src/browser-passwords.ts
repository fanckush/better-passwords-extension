// The browser's own password manager, turned off and on again for the user (issue #93): from the
// setup page's step and the popup's setting. It's the browser's own switch for saving passwords.
// Off, the browser no longer offers to save them. Firefox then fills none either. Chromium goes on
// listing the ones it saved before, so the content script keeps that list closed (see
// listsSavedPasswords in autofill/browser-lists.ts), and all but Brave go on filling them as a page
// loads, until they're deleted.
//
// It takes the optional "privacy" permission, asked for by the click that turns it off and given
// back with turning it on, so having the permission means it's off. Removing the extension gives the
// browser its own setting back.

import { send } from "./messages.ts";

const PERMISSION = { permissions: ["privacy" as const] };

const setting = () => browser.privacy?.services?.passwordSavingEnabled;

/** Whether the browser's password manager is off, as far as the browser lets us know (with the permission only). */
export async function browserPasswordsOff(): Promise<boolean> {
  if (!(await browser.permissions.contains(PERMISSION).catch(() => false))) return false;
  const { value } = (await setting()?.get({})) ?? {};
  return value === false;
}

/**
 * Turns it off. Call it first thing in a click, before anything is awaited: the browser asks for the
 * permission only then. "declined": the user said no; "refused": it's on and stays on (set by an
 * administrator, or by another extension), or the browser has no such switch for extensions.
 */
export async function turnOffBrowserPasswords(): Promise<"off" | "declined" | "refused"> {
  let allowed: boolean;
  try {
    allowed = await browser.permissions.request(PERMISSION);
  } catch {
    return "refused";
  }
  if (!allowed) return "declined";
  await applyBrowserPasswordsOff();
  if (await browserPasswordsOff().catch(() => false)) {
    await tellBackground();
    return "off";
  }
  await turnOnBrowserPasswords();
  return "refused";
}

/** Flips the switch, with the permission given. The background does too: the popup may close as the browser asks. */
export async function applyBrowserPasswordsOff(): Promise<void> {
  await setting()
    ?.set({ value: false })
    .catch(() => {});
}

/** Gives the browser its own setting back, and the permission with it. */
export async function turnOnBrowserPasswords(): Promise<void> {
  await setting()
    ?.clear({})
    .catch(() => {});
  await browser.permissions.remove(PERMISSION).catch(() => {});
  await tellBackground();
}

/** Open pages follow at once (see Settings.browserPasswordsOff). */
const tellBackground = () => send({ type: "browser-passwords-changed" }).catch(() => {});

/**
 * Where the browser lists the passwords it saved, with its own switch. Firefox opens none of its
 * settings for extensions. Edge has no chrome://password-manager; its chrome://settings address
 * leads to Edge's own page.
 */
export function savedPasswordsPage(userAgent: string): string | undefined {
  if (/\bFirefox\//.test(userAgent)) return undefined;
  return /\bEdg\//.test(userAgent) ? "chrome://settings/autofill/passwords" : "chrome://password-manager/passwords";
}

/** Whether the browser fills what it saved before as a page loads, turned off or not: Chromium does, except Brave. */
export function fillsWhenOff(userAgent: string, brands: readonly { brand: string }[] = []): boolean {
  return !/\bFirefox\//.test(userAgent) && !brands.some(({ brand }) => brand === "Brave");
}
