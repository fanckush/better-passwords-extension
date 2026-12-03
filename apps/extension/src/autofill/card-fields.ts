// Which fields of a payment form are which part of a card, and how each part is written into them.
// Sites mark them with `autocomplete` (cc-number, cc-exp…) more often than not; otherwise their
// names and labels say. Conservative like the rest of the detection: a field only counts as a
// card's when its form (or the box around it) also asks for a card number, so a "Name" or "Month"
// field elsewhere is never taken for one.

import type { CardExpiry } from "../accounts/types.ts";
import { pageAutocomplete } from "./browser-lists.ts";

export type CardPart =
  | "number"
  | "holder"
  | "given-name"
  | "family-name"
  | "expiry"
  | "exp-month"
  | "exp-year"
  | "code";

export type CardControl = HTMLInputElement | HTMLSelectElement;

const AUTOCOMPLETE: Record<string, CardPart> = {
  "cc-number": "number",
  "cc-name": "holder",
  "cc-given-name": "given-name",
  "cc-family-name": "family-name",
  "cc-exp": "expiry",
  "cc-exp-month": "exp-month",
  "cc-exp-year": "exp-year",
  "cc-csc": "code",
};

const NUMBER =
  /card.?(number|no(?![a-z])|num)|cc.?(number|num)|kartennummer|num[eé]ro.{0,6}carte|n[uú]mero.{0,6}tarjeta/i;
const CODE =
  /(?<![a-z])(cvc|cvv|csc|cvn|cvc2|cvv2)(?![a-z])|security.?code|card.?(verification|code)|sicherheitscode|pr[uü]fnummer|cryptogramme/i;
const EXPIRY =
  /expir|exp.?date|(?<![a-z])exp(?![a-z])|valid.?(thru|until|through)|ablauf|g[uü]ltig|mm.?\/.?(yy|jj|aa)/i;
const MONTH = /month|(?<![a-z])mm(?![a-z])|monat|mois|(?<![a-z])mes(?![a-z])/i;
const YEAR = /year|(?<![a-z])(yy|yyyy|jj|jjjj|a[ñn]o)(?![a-z])|jahr|ann[ée]e/i;
const HOLDER = /card.?holder|holder.?name|name.?on.?(the.?)?card|cc.?name|karteninhaber|titulaire|titular/i;
/** Dates that aren't a card's. */
const NOT_CARD = /birth|geburt|naissance|nacimiento|dob(?![a-z])/i;

/** Inputs a card's text goes into; a security code is sometimes typed as a password. */
const TEXT_TYPES = ["text", "tel", "number", "password", ""];

function labelText(el: CardControl): string {
  return Array.from(el.labels ?? [], (label) => label.textContent ?? "").join(" ");
}

/** What the field is called: its name, id, label and placeholder. */
function textOf(el: CardControl): string {
  const placeholder = el instanceof HTMLInputElement ? el.placeholder : "";
  return [el.name, el.id, el.getAttribute("aria-label") ?? "", placeholder, labelText(el)].join(" ");
}

function autocompleteOf(el: CardControl): string {
  return (
    el instanceof HTMLInputElement ? pageAutocomplete(el) : (el.getAttribute("autocomplete") ?? "")
  ).toLowerCase();
}

/** The part the page marked the field as, with `autocomplete`. */
function markedPart(el: CardControl): CardPart | undefined {
  for (const token of autocompleteOf(el).split(/\s+/)) {
    const part = AUTOCOMPLETE[token];
    if (part) return part;
  }
  return undefined;
}

/** A select's options are months (1–12) or years (four digits). */
function selectKind(el: HTMLSelectElement): "month" | "year" | undefined {
  const values = Array.from(el.options, (option) => option.value.trim()).filter(Boolean);
  if (values.some((value) => /^(19|20)\d\d$/.test(value))) return "year";
  if (values.length >= 12 && values.length <= 13 && values.every((value) => /^\d{1,2}$/.test(value))) return "month";
  return undefined;
}

/** The part the field is for by its own markup alone, card number or not. */
function ownPart(el: CardControl): CardPart | undefined {
  if (el.disabled) return undefined;
  if (el instanceof HTMLInputElement && !TEXT_TYPES.includes(el.type)) return undefined;
  const marked = markedPart(el);
  if (marked) return marked;
  const text = textOf(el);
  if (NOT_CARD.test(text)) return undefined;
  if (el instanceof HTMLSelectElement) {
    const kind = selectKind(el);
    if (kind === "month" && !YEAR.test(text)) return "exp-month";
    if (kind === "year" && !MONTH.test(text)) return "exp-year";
    return undefined;
  }
  if (CODE.test(text)) return "code";
  if (NUMBER.test(text)) return "number";
  if (HOLDER.test(text)) return "holder";
  const month = MONTH.test(text);
  const year = YEAR.test(text);
  if (month && !year) return "exp-month";
  if (year && !month) return "exp-year";
  if (EXPIRY.test(text)) return "expiry";
  return undefined;
}

function controls(scope: ParentNode): CardControl[] {
  return Array.from(scope.querySelectorAll<CardControl>("input, select"));
}

/** How far up from a field outside any form its card number may be. */
const SCOPE_DEPTH = 8;

/**
 * The controls filled along with `el`: its form's, or for a field outside any form, those of the
 * largest box around it with one card number field, up to where another card's would come in.
 * Empty when there's no card number.
 */
function scopeOf(el: CardControl): CardControl[] {
  if (el.form) {
    const all = controls(el.form);
    return all.some((control) => ownPart(control) === "number") ? all : [];
  }
  let best: CardControl[] = [];
  let found = 0;
  let scope = el.parentElement;
  for (let depth = 0; scope && depth < SCOPE_DEPTH; depth++, scope = scope.parentElement) {
    const all = controls(scope);
    const parts = all.map(ownPart);
    const numbers = parts.filter((part) => part === "number").length;
    if (numbers > 1) break;
    const count = parts.filter(Boolean).length;
    if (numbers === 1 && count > found) {
      best = all;
      found = count;
    }
    if (scope === el.ownerDocument.body) break;
  }
  return best;
}

/**
 * The part of a card `el` takes, if it's a card form's: marked so with `autocomplete`, or its own
 * name says it's a card number, or it's beside one.
 */
export function cardPart(el: CardControl): CardPart | undefined {
  const part = ownPart(el);
  if (!part) return undefined;
  if (part === "number" || markedPart(el)) return part;
  return scopeOf(el).length > 0 ? part : undefined;
}

/** The fields of `anchor`'s card form, each with the part it takes, `anchor`'s included. */
export function cardFields(anchor: CardControl): { field: CardControl; part: CardPart }[] {
  const scope = scopeOf(anchor);
  const fields = scope.includes(anchor) ? scope : [anchor, ...scope];
  return fields.flatMap((field) => {
    const part = field === anchor ? cardPart(field) : ownPart(field);
    return part ? [{ field, part }] : [];
  });
}

/** What the field says about how a date is written ("MM / YY"), lowercased. */
function hintOf(el: CardControl): string {
  const placeholder = el instanceof HTMLInputElement ? el.placeholder : "";
  return `${placeholder} ${el.getAttribute("aria-label") ?? ""} ${labelText(el)}`.toLowerCase();
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * An expiry date as the field takes it: as its placeholder or label writes it ("MM / YY", "MM/YYYY",
 * "MMYY"), else by how long it may be, else "MM/YY".
 */
export function expiryText(el: HTMLInputElement, { month, year }: CardExpiry): string {
  const short = String(year % 100).padStart(2, "0");
  const shown = hintOf(el).match(/mm?(\s*[/\-.]?\s*)(yyyy|jjjj|aaaa|yy|jj|aa)(?![a-z])/);
  if (shown) {
    const [, separator = "/", yearHint = "yy"] = shown;
    return `${pad(month)}${separator}${yearHint.length === 4 ? year : short}`;
  }
  switch (el.maxLength) {
    case 4:
      return `${pad(month)}${short}`;
    case 6:
      return `${pad(month)}${year}`;
    case 7:
      return `${pad(month)}/${year}`;
    default:
      return `${pad(month)}/${short}`;
  }
}

/** A month or a year, as the input takes it (by its hint, else its length). */
export function datePartText(
  el: HTMLInputElement,
  part: "exp-month" | "exp-year",
  { month, year }: CardExpiry,
): string {
  const hint = hintOf(el);
  if (part === "exp-month") return el.maxLength === 1 || /(?<![a-z])m(?![a-z])/.test(hint) ? String(month) : pad(month);
  if (/yyyy|jjjj|aaaa/.test(hint)) return String(year);
  if (el.maxLength === 2 || /(?<![a-z])(yy|jj|aa)(?![a-z])/.test(hint)) return pad(year % 100);
  return String(year);
}

/** The month names `doc` might use, long and short, lowercased: its own language's and English. */
export function monthNames(doc: Document, month: number): string[] {
  const date = new Date(Date.UTC(2000, month - 1, 15));
  const languages = [...new Set([doc.documentElement.lang || "en", "en"])];
  return languages.flatMap((language) => {
    try {
      return (["long", "short"] as const).map((style) =>
        new Intl.DateTimeFormat(language, { month: style, timeZone: "UTC" }).format(date).toLowerCase(),
      );
    } catch {
      return [];
    }
  });
}

/** The option of a month or year select that stands for the card's, if any. */
export function dateOption(
  el: HTMLSelectElement,
  part: "exp-month" | "exp-year",
  { month, year }: CardExpiry,
): HTMLOptionElement | undefined {
  const options = Array.from(el.options).filter((option) => !option.disabled);
  const numberOf = (text: string) => Number.parseInt(text.trim(), 10);
  if (part === "exp-year") {
    return options.find((o) => [numberOf(o.value), numberOf(o.text)].some((n) => n === year || n === year % 100));
  }
  const byNumber = options.find((o) => numberOf(o.value) === month || numberOf(o.text) === month);
  if (byNumber) return byNumber;
  const names = monthNames(el.ownerDocument, month);
  return options.find((o) => names.some((name) => o.text.trim().toLowerCase().startsWith(name)));
}
