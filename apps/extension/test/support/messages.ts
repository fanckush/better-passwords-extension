// The English messages (public/_locales/en), filled in as browsers fill them. Unit tests get them
// through the browser's i18n API (i18n.ts); e2e tests find what the extension shows by them, so a
// change of wording changes no test.

import en from "../../public/_locales/en/messages.json" with { type: "json" };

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

/** A message as the extension shows it, its placeholders filled in by name. */
export function words(key: keyof typeof en, values: Record<string, string | number> = {}): string {
  const ordered = Object.keys(values)
    .sort()
    .map((name) => String(values[name]));
  const text = getMessage(key, ordered);
  if (!text) throw new Error(`no message ${key}`);
  return text;
}
