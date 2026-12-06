// What this package's errors say to people, in English. An app shows them in its users' language
// by passing setWords a function that gives each one in it; any it doesn't give stay in English.

export const WORDS = {
  "not-a-server-address": "That isn't a server address.",
  "no-server": "No Bitwarden server answered at that address.",
  "unsupported-key-settings": "This account's key settings aren't supported.",
  "no-master-password": "This account signs in without a master password, which isn't supported yet.",
  "argon2-unavailable": "This account uses Argon2id, which isn't available here.",
  "wrong-code": "That code didn't work. Try again.",
  "wrong-password": "Wrong email or master password.",
  "sign-in-refused": "Bitwarden didn't accept the sign-in.",
  "signed-out": "Signed out of Bitwarden. Sign in again.",
  "sign-in-again": "Bitwarden needs you to sign in again.",
  "no-tokens": "Bitwarden's answer had no tokens.",
  "rate-limited": "Too many tries. Wait a minute, then try again.",
  "server-status": "Bitwarden answered {status}.",
  "server-problem": "Bitwarden had a problem ({status}). Try again later.",
  "unreachable-cloud": "Couldn't reach Bitwarden. Check your connection.",
  "unreachable-server": "Couldn't reach your server. Check its address and your connection.",
} as const;

export type WordsId = keyof typeof WORDS;
/** The words for `id` in the app's language, with `values` in place of their {names}; undefined: English. */
export type Translate = (id: WordsId, values: Record<string, string>) => string | undefined;

let translate: Translate | undefined;

/** Puts this package's errors in the app's language from now on (undefined: back to English). */
export function setWords(fn: Translate | undefined): void {
  translate = fn;
}

/** What `id` says, in the app's language if it gave one. */
export function words(id: WordsId, values: Record<string, string | number> = {}): string {
  const text = Object.fromEntries(Object.entries(values).map(([name, value]) => [name, String(value)]));
  return translate?.(id, text) || WORDS[id].replace(/\{(\w+)\}/g, (_, name: string) => text[name] ?? "");
}
