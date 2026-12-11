// A card typed into a payment form, read as the form is sent, to offer saving it (see
// offerCardSave). Only a number that can be a card's counts (see isCardNumber), so a gift card or
// an order number in a card-looking field isn't offered.

import type { Card, CardExpiry } from "../accounts/types.ts";
import { isCardNumber } from "../cards/number.ts";
import { type CardControl, cardFields, cardPart, monthNames } from "./card-fields.ts";
import { deepQueryAll } from "./shadow.ts";
import { isGone } from "./submission.ts";

/** A month and a year as typed (a two-digit year is this century's), if they make an expiry. */
function expiry(month: number, year: number, yearDigits: number): CardExpiry | undefined {
  const full = yearDigits <= 2 ? 2000 + year : year;
  if (!(month >= 1 && month <= 12) || !(full >= 2000 && full <= 2099)) return undefined;
  return { month, year: full };
}

/** "08/29", "08 / 2029", "0829", "8-29". */
export function parseExpiry(text: string): CardExpiry | undefined {
  const parts =
    text.trim().match(/^(\d{1,2})\s*[/\-. ]\s*(\d{2}|\d{4})$/) ?? text.trim().match(/^(\d{2})(\d{2}|\d{4})$/);
  if (!parts) return undefined;
  const [, month = "", year = ""] = parts;
  return expiry(Number(month), Number(year), year.length);
}

/** The month (1–12) or year a month or year field holds: a number, or for a select a month name. */
function datePart(el: CardControl, part: "exp-month" | "exp-year"): { value: number; digits: number } | undefined {
  const option = el instanceof HTMLSelectElement ? el.options[el.selectedIndex] : undefined;
  if (option && !option.value.trim()) return undefined;
  for (const text of option ? [option.value, option.text] : [el.value]) {
    const digits = text.trim().match(/^\d{1,4}$/)?.[0];
    if (digits) return { value: Number(digits), digits: digits.length };
  }
  if (part !== "exp-month" || !option) return undefined;
  const text = option.text.trim().toLowerCase();
  for (let month = 1; month <= 12; month++) {
    if (monthNames(el.ownerDocument, month).some((name) => text.startsWith(name))) return { value: month, digits: 2 };
  }
  return undefined;
}

/** The card typed into the card form of `number` (a card number field), if its number is a card's. */
export function readCard(number: CardControl): Card | undefined {
  const digits = number.value.replace(/[\s-]/g, "");
  if (!isCardNumber(digits)) return undefined;
  const card: Card = { holder: "", number: digits, code: "" };
  let given = "";
  let family = "";
  let month: { value: number; digits: number } | undefined;
  let year: { value: number; digits: number } | undefined;
  for (const { field, part } of cardFields(number)) {
    if (field !== number && field instanceof HTMLInputElement && isGone(field)) continue;
    const value = field.value.trim();
    if (part === "holder" && value) card.holder ||= value;
    else if (part === "given-name") given ||= value;
    else if (part === "family-name") family ||= value;
    else if (part === "code" && /^\d{3,4}$/.test(value)) card.code ||= value;
    else if (part === "expiry" && !card.expiry) {
      const date = parseExpiry(value);
      if (date) card.expiry = date;
    } else if (part === "exp-month") month ??= datePart(field, part);
    else if (part === "exp-year") year ??= datePart(field, part);
  }
  if (!card.holder) card.holder = [given, family].filter(Boolean).join(" ");
  if (!card.expiry && month && year) {
    const date = expiry(month.value, year.value, year.digits);
    if (date) card.expiry = date;
  }
  return card;
}

/** Whether `el` holds a filled-in card number: what a click on Pay outside any form sends. */
export const holdsCard = (el: Element): boolean => sentCardNumber(el) !== undefined;

/** The card number field of what's sent (a form, or the box around a formless card form). */
export function sentCardNumber(scope: ParentNode): HTMLInputElement | undefined {
  return deepQueryAll<HTMLInputElement>(scope, "input").find(
    (el) => el.value !== "" && cardPart(el) === "number" && !isGone(el),
  );
}
