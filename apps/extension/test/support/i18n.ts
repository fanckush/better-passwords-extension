// The browser's i18n API, as unit tests see it: the English messages (public/_locales/en), filled in
// as browsers do. Loaded before every test file (vitest.config.ts), so code that says something
// reads the same English the extension shows.

import en from "../../public/_locales/en/messages.json";

type Message = { message: string; placeholders?: Record<string, { content: string }> };
const messages: Record<string, Message> = en;

/** chrome.i18n.getMessage: named placeholders to their content, then $1–$9 to the values given. */
export function getMessage(name: string, substitutions?: string | string[]): string {
  const entry = messages[name];
  if (!entry) return "";
  const values = substitutions === undefined ? [] : Array.isArray(substitutions) ? substitutions : [substitutions];
  return entry.message
    .replace(/\$\$|\$([a-z0-9_@]+)\$/gi, (whole, placeholder?: string) =>
      placeholder === undefined ? whole : (entry.placeholders?.[placeholder.toLowerCase()]?.content ?? ""),
    )
    .replace(/\$\$|\$(\d)/g, (_, n?: string) => (n === undefined ? "$" : (values[Number(n) - 1] ?? "")));
}

const i18n = { getMessage, getUILanguage: () => "en" };
const existing = (globalThis as { browser?: Record<string, unknown> }).browser;
(globalThis as { browser?: unknown }).browser = { ...existing, i18n };
