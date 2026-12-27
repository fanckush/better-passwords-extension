import type { Card } from "./accounts/types.ts";
import { pageAutocomplete } from "./autofill/browser-lists.ts";
import { cardFields, cardPart, dateOption, datePartText, expiryText } from "./autofill/card-fields.ts";
import {
  isNewPasswordField,
  isOneTimeCodeField,
  mayTakeNewPassword,
  oneTimeCodeGroup,
  signInPart,
} from "./autofill/fields.ts";
import { shownByFlutter } from "./autofill/flutter.ts";
import { deepQueryAll, formOf, isFocused, namesOf } from "./autofill/shadow.ts";
import type { FieldRules } from "./passwords/generate.ts";

// fillCredentials runs inside the page: injected by scripting.executeScript (popup) or called by the
// autofill content script (inline menu), so it must not reference anything outside its own body.
// It refuses to fill if the page navigated to another origin since the user chose the login, and
// only touches visible fields. The functions after it are used by the content script only.

/** "needs-password": asked to fill without the password, but the form has a password field. */
export type FillResult = "filled" | "origin-mismatch" | "no-fields" | "needs-password";

/**
 * Fills a login. Without the password (null), it fills a username-only step of a multi-step sign-in,
 * so the password (and its Touch ID) waits for the step that asks for it; on a form with a password
 * field it changes nothing and says so.
 */
export function fillCredentials(
  expectedOrigin: string,
  username: string,
  password: string | null,
  /** The field the inline menu was opened on; otherwise the focused field is used. */
  anchor?: HTMLInputElement | null,
  /** Fields narrower or lower than this, in pixels, count as hidden. Lower only for a trusted frame. */
  smallestSide = 2,
): FillResult {
  if (window.location.origin !== expectedOrigin) return "origin-mismatch";

  const hasSize = (el: Element) => {
    const rect = el.getBoundingClientRect();
    return rect.width >= smallestSide && rect.height >= smallestSide;
  };
  // shownByFlutter (autofill/flutter.ts), inlined for the same reason as below
  const shownByFlutter = (el: HTMLInputElement) =>
    el.closest("flt-text-editing-host") !== null && el.form !== null && [...el.form.elements].some(hasSize);

  const isVisible = (el: HTMLInputElement) => {
    if (el.disabled || el.readOnly || el.type === "hidden") return false;
    if (!hasSize(el) && !shownByFlutter(el)) return false;
    const style = window.getComputedStyle(el);
    const opacity = Number.parseFloat(style.opacity);
    return style.visibility !== "hidden" && style.display !== "none" && !(opacity <= 0.05);
  };

  const setValue = (el: HTMLInputElement, value: string) => {
    // the native setter keeps frameworks such as React in sync with the DOM value
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    // composed, as typing's: it leaves a component's shadow root for the page's listeners
    el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  // fields inside web components (see autofill/shadow.ts), inlined for the same reason as below:
  // every input in the order they show, the focused element, and the form a field is sent with
  const allInputs = (scope: ParentNode): HTMLInputElement[] => {
    const found: HTMLInputElement[] = [];
    for (const el of scope.querySelectorAll("*")) {
      if (el instanceof HTMLInputElement) found.push(el);
      if (el.shadowRoot) found.push(...allInputs(el.shadowRoot));
    }
    return found;
  };
  const focusedElement = () => {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active;
  };
  const formOf = (el: HTMLInputElement) => {
    if (el.form) return el.form;
    for (let root = el.getRootNode(); root instanceof ShadowRoot; root = root.host.getRootNode()) {
      const form = root.host.closest("form");
      if (form) return form;
    }
    return null;
  };

  // pageAutocomplete (browser-lists.ts), inlined: the popup injects this function on its own, where
  // an imported helper doesn't exist and would throw a ReferenceError (the fill then does nothing)
  const autocompleteOf = (el: HTMLInputElement) => {
    const original = el.getAttribute("data-better-passwords-autocomplete");
    if (original === null) return el.autocomplete;
    return original
      .split(/\s+/)
      .filter((token) => token !== "" && token.toLowerCase() !== "webauthn")
      .join(" ")
      .toLowerCase();
  };

  const inputs = allInputs(document).filter(isVisible);
  const isUsernameField = (el: HTMLInputElement) => {
    if (!["text", "email", "tel", ""].includes(el.type)) return false;
    const autocomplete = autocompleteOf(el);
    if (/one-time-code|current-password/.test(autocomplete)) return false;
    // new-password on a text field is a password shown as text, unless it's named for an email or
    // username: sites mark a whole sign-in form so to keep the browser's lists away (Raisin's)
    return (
      !autocomplete.includes("new-password") ||
      (!/pass/i.test(`${el.name} ${el.id}`) &&
        (el.type === "email" || /e-?mail|user|login/i.test(`${el.name} ${el.id}`)))
    );
  };

  const focused = focusedElement();
  const active = anchor ?? (focused instanceof HTMLInputElement ? focused : undefined);
  // a field inside a form only pairs with fields of that same form
  const activeForm = active && formOf(active);
  const passwords = inputs.filter((el) => el.type === "password" && (!activeForm || formOf(el) === activeForm));
  const passwordField =
    (active?.type === "password" && isVisible(active) ? active : undefined) ??
    // the one after it first: without forms, one before it may be a sign-up's
    passwords.find((el) => active && inputs.indexOf(el) > inputs.indexOf(active)) ??
    passwords[0];

  // the username field belongs to the same form as the password field, before it
  const form = (passwordField && formOf(passwordField)) ?? activeForm;
  const candidates = inputs.filter((el) => (!form || formOf(el) === form) && isUsernameField(el));
  const before = passwordField
    ? candidates.filter((el) => inputs.indexOf(el) < inputs.indexOf(passwordField))
    : candidates;
  const usernameField =
    (active && isUsernameField(active) && isVisible(active) ? active : undefined) ??
    before.find((el) => autocompleteOf(el) === "username") ??
    before.at(-1) ??
    candidates[0];

  if (!passwordField && !usernameField) return "no-fields";
  if (passwordField && password === null) return "needs-password";
  if (usernameField && username) setValue(usernameField, username);
  if (passwordField && password !== null) setValue(passwordField, password);
  // leave the filled fields unfocused: the login is ready, and there's nothing left to type
  const stillFocused = focusedElement();
  if (stillFocused instanceof HTMLElement && (stillFocused === passwordField || stillFocused === usernameField)) {
    stillFocused.blur();
  }
  return "filled";
}

/**
 * Fills a new password into the field the menu was opened on and the form's other new-password
 * fields (the confirmation). Called by the content script only after Apple Passwords saved it.
 */
export function fillNewPassword(expectedOrigin: string, password: string, anchor: HTMLInputElement): FillResult {
  if (window.location.origin !== expectedOrigin) return "origin-mismatch";
  if (!anchor.isConnected || !mayTakeNewPassword(anchor)) return "no-fields";
  for (const el of newPasswordTargets(anchor)) setInputValue(el, password);
  anchor.focus();
  return "filled";
}

/** The fields a new password goes into: the one the menu is on, and the others of its form (a confirmation). */
export function newPasswordTargets(anchor: HTMLInputElement): HTMLInputElement[] {
  const scope = formOf(anchor) ?? document;
  return deepQueryAll<HTMLInputElement>(scope, "input").filter(
    (el) => el === anchor || (isNewPasswordField(el) && (isFillable(el) || shownByFlutter(el))),
  );
}

/**
 * The limits a new password must meet in every field it goes into, whichever the menu is on:
 * sites often state them on the first field only. The strictest length wins, and the password
 * must meet each field's `passwordrules` (see parseRules).
 */
export function newPasswordRules(anchor: HTMLInputElement): FieldRules {
  const fields = newPasswordTargets(anchor);
  const minLengths = fields.map((el) => el.minLength).filter((n) => n > 0);
  const maxLengths = fields.map((el) => el.maxLength).filter((n) => n > 0);
  const passwordRules = [...new Set(fields.map((el) => el.getAttribute("passwordrules")?.trim() ?? ""))].filter(
    Boolean,
  );
  return {
    ...(minLengths.length ? { minLength: Math.max(...minLengths) } : {}),
    ...(maxLengths.length ? { maxLength: Math.min(...maxLengths) } : {}),
    ...(passwordRules.length ? { passwordRules } : {}),
  };
}

/** Fills an email address into the field the menu was opened on (email fields). */
export function fillEmail(expectedOrigin: string, email: string, field: HTMLInputElement): FillResult {
  if (window.location.origin !== expectedOrigin) return "origin-mismatch";
  if (!field.isConnected || !isFillable(field)) return "no-fields";
  setInputValue(field, email);
  return "filled";
}

/**
 * Fills a verification code into the field the menu was opened on, or across its boxes when the
 * code is split into one box per character. Focus stays in the code field, so Enter submits, but
 * nothing is ever submitted for the user.
 */
export function fillOneTimeCode(expectedOrigin: string, code: string, anchor: HTMLInputElement): FillResult {
  if (window.location.origin !== expectedOrigin) return "origin-mismatch";
  if (!anchor.isConnected || !isFillable(anchor) || !isOneTimeCodeField(anchor)) return "no-fields";
  const boxes = oneTimeCodeGroup(anchor).filter(isFillable);
  if (boxes.length > 1) {
    // widgets move focus from box to box themselves; focusing each first keeps them in step
    boxes.forEach((box, i) => {
      box.focus();
      setInputValue(box, "");
      typeInto(box, code[i] ?? "");
    });
    return "filled";
  }
  anchor.focus();
  setInputValue(anchor, code);
  // a framework that keeps its own state may undo a set value (or strip it): type it instead
  if (anchor.value !== code) {
    setInputValue(anchor, "");
    typeInto(anchor, code);
  }
  return "filled";
}

/**
 * Fills a card into the payment form of the field the menu was opened on: every part of it the
 * form asks for, the date written as each field takes it. Nothing is submitted. Focus goes to the
 * security code when the card has none saved, as that's left to type; else the form is left as is.
 */
export function fillCard(expectedOrigin: string, card: Card, anchor: HTMLInputElement): FillResult {
  if (window.location.origin !== expectedOrigin) return "origin-mismatch";
  if (!anchor.isConnected || !isFillable(anchor) || !cardPart(anchor)) return "no-fields";
  const [given = "", ...rest] = card.holder.trim().split(/\s+/);
  // the last word is the family name; the rest, the given names
  const family = rest.pop() ?? "";
  const names = { holder: card.holder.trim(), "given-name": [given, ...rest].join(" "), "family-name": family };
  let filled = false;
  let codeField: HTMLInputElement | undefined;
  for (const { field, part } of cardFields(anchor)) {
    if (field instanceof HTMLSelectElement) {
      if (part !== "exp-month" && part !== "exp-year") continue;
      const option = card.expiry && dateOption(field, part, card.expiry);
      if (!option || !isFillable(field)) continue;
      field.value = option.value;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.dispatchEvent(new Event("change", { bubbles: true }));
      filled = true;
      continue;
    }
    if (!isFillable(field)) continue;
    let value: string;
    if (part === "number") value = card.number.replace(/\D/g, "");
    else if (part === "code") {
      codeField = field;
      value = card.code;
    } else if (part === "expiry") value = card.expiry ? expiryText(field, card.expiry) : "";
    else if (part === "exp-month" || part === "exp-year")
      value = card.expiry ? datePartText(field, part, card.expiry) : "";
    else value = names[part];
    if (!value) continue;
    setInputValue(field, value);
    // a field that formats what's typed (spaces in the number, a slash in the date) may throw a set
    // value away: type it instead
    if (field.value.replace(/\W/g, "") === "") {
      setInputValue(field, "");
      typeInto(field, value);
    }
    filled = true;
  }
  if (!filled) return "no-fields";
  if (codeField && !card.code) codeField.focus();
  else if (isFocused(anchor)) anchor.blur();
  return "filled";
}

/** Types `text` key by key, with the events a page's own keyboard handling listens for. */
function typeInto(el: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  for (const key of text) {
    const init = { key, bubbles: true, cancelable: true, composed: true };
    if (!el.dispatchEvent(new KeyboardEvent("keydown", init))) continue;
    el.dispatchEvent(new KeyboardEvent("keypress", init));
    const insert = { inputType: "insertText", data: key, bubbles: true, cancelable: true, composed: true };
    if (el.dispatchEvent(new InputEvent("beforeinput", insert))) {
      const next = el.value + key;
      if (setter) setter.call(el, next);
      else el.value = next;
      el.dispatchEvent(new InputEvent("input", { ...insert, cancelable: false }));
    }
    el.dispatchEvent(new KeyboardEvent("keyup", init));
  }
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

/** The username or email typed into the same form as `anchor`, if any. */
export function usernameNear(anchor: HTMLInputElement): string {
  const fields = usernameFieldsNear(anchor).filter((el) => el.value.trim() !== "");
  const best = fields.sort((a, b) => usernameScore(b) - usernameScore(a))[0];
  return best?.value.trim() ?? "";
}

/** Whether `anchor`'s form asks for a username or email, typed or not (a password reset doesn't). */
export function asksForUsername(anchor: HTMLInputElement): boolean {
  return usernameFieldsNear(anchor).length > 0;
}

function usernameFieldsNear(anchor: HTMLInputElement): HTMLInputElement[] {
  const scope = signInPart(anchor) ?? formOf(anchor) ?? document;
  return deepQueryAll<HTMLInputElement>(scope, "input").filter(
    (el) => ["text", "email", "tel", ""].includes(el.type) && isFillable(el) && usernameScore(el) > 0,
  );
}

function usernameScore(el: HTMLInputElement): number {
  const autocomplete = pageAutocomplete(el).toLowerCase();
  if (/\busername\b/.test(autocomplete)) return 3;
  if (/\bemail\b/.test(autocomplete) || el.type === "email") return 2;
  if (/user|login|e-?mail|account/i.test(namesOf(el))) return 1;
  return 0;
}

function isFillable(el: HTMLInputElement | HTMLSelectElement): boolean {
  if (el.disabled || (el instanceof HTMLInputElement && el.readOnly) || el.type === "hidden") return false;
  const rect = el.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return false;
  const style = window.getComputedStyle(el);
  return style.visibility !== "hidden" && style.display !== "none" && !(Number.parseFloat(style.opacity) <= 0.05);
}

function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  // composed, as typing's: it leaves a component's shadow root for the page's listeners
  el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}
