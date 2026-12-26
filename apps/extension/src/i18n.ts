// The extension's own words, in the browser's language: public/_locales/<language>/messages.json,
// read with the browser's i18n API, which works in every part of the extension (the worker, pages,
// content scripts and the framed menu) without loading anything. English is the default and has
// every message; a message missing from another language falls back to it. Words read on pages are
// elsewhere (src/autofill/lexicon/).
//
// A message's placeholders are named ($SITE$ in the text, `{ site }` here). The browser fills them
// by position, so each one's `content` is its place in alphabetical order: "$1" for the first name.
// Counted messages ("3 other accounts") come in plural forms, named key_one, key_other and, for the
// languages that have them, key_zero, key_two, key_few and key_many (Intl.PluralRules' names).

import type en from "../public/_locales/en/messages.json";

type Messages = typeof en;
type Form = "zero" | "one" | "two" | "few" | "many" | "other";

/** The counted messages, by their name without the form. */
export type PluralKey = keyof Messages extends infer K ? (K extends `${infer Base}_other` ? Base : never) : never;
/** Every other message. */
export type MessageKey = Exclude<keyof Messages, `${PluralKey}_${Form}`>;

type Value = string | number;
type Placeholders<K extends keyof Messages> = Messages[K] extends { placeholders: infer P } ? keyof P : never;
type Subs<K extends keyof Messages> = [Placeholders<K>] extends [never]
  ? []
  : [values: { [Name in Placeholders<K>]: Value }];
/** A counted message's placeholders besides $COUNT$. */
type OtherSubs<K extends PluralKey> = [Exclude<Placeholders<`${K}_other`>, "count">] extends [never]
  ? []
  : [values: { [Name in Exclude<Placeholders<`${K}_other`>, "count">]: Value }];

function message(key: string, values: Record<string, Value> | undefined): string {
  const ordered = values
    ? Object.keys(values)
        .sort()
        .map((name) => String(values[name]))
    : undefined;
  // (the browser's types know only the English messages' names, not counted ones put together)
  return (browser.i18n.getMessage as (name: string, substitutions?: string[]) => string)(key, ordered);
}

/** A message, with its placeholders filled in. */
export function t<K extends MessageKey>(key: K, ...[values]: Subs<K>): string {
  return message(key, values);
}

/** The language the messages are in, as a language tag ("en", "pt-BR"). */
export function language(): string {
  return t("locale").replace("_", "-");
}

let rules: Intl.PluralRules | undefined;

/** A counted message, in the form `count` takes in the messages' language; `count` is its $COUNT$. */
export function tn<K extends PluralKey>(key: K, count: number, ...[values]: OtherSubs<K>): string {
  rules ??= new Intl.PluralRules(language());
  const all = { ...values, count };
  return message(`${key}_${rules.select(count)}`, all) || message(`${key}_other`, all);
}

/**
 * A message with elements among its words (a link in a sentence): the words as text, each element
 * where its placeholder is. For children of `h()`.
 */
export function tNodes<K extends MessageKey>(
  key: K,
  values: Subs<K> extends [infer V] ? { [Name in keyof V]: Value | Node } : never,
): (string | Node)[] {
  const nodes: Node[] = [];
  const marked = Object.fromEntries(
    Object.entries(values as Record<string, Value | Node>).map(([name, value]) => {
      if (typeof value !== "object") return [name, value];
      nodes.push(value);
      return [name, `\u{E000}${nodes.length - 1}\u{E000}`];
    }),
  );
  return message(key, marked)
    .split(/\u{E000}(\d+)\u{E000}/u)
    .map((part, i) => (i % 2 === 1 ? (nodes[Number(part)] as Node) : part))
    .filter((part) => part !== "");
}

/** The languages we have that are written right to left. */
const RTL = new Set(["ar", "fa", "he"]);

/** Marks an extension page as being in the messages' language, and lays it out in its direction. */
export function localizePage(): void {
  const root = document.documentElement;
  root.lang = language();
  root.dir = RTL.has(root.lang) ? "rtl" : "ltr";
}
