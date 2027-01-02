// Tricks sites play to keep the browser's own password manager out of their sign-in forms, and how
// field detection (fields.ts) sees past them. Aimed at the browser, they hit us too: we read the
// same hints. Each rule is as narrow as the form that showed it to us, and takes what the form's
// words say from fields.ts, so a sign-up or a new-password form is never mistaken for a sign-in.

import { pageAutocomplete } from "./browser-lists.ts";
import { deepQueryAll, formOf } from "./shadow.ts";

/** What fields.ts reads from a form's words, for the rules here. */
export interface FormWords {
  /** An email or username field, not a password shown as text. */
  isAccountField(el: HTMLInputElement): boolean;
  /** Says it signs in: its submit button does, or it offers to reset a forgotten password. */
  saysItSignsIn(scope: HTMLFormElement | Document): boolean;
  /** Says so more surely: by its submit button, or a link (not a button) to reset a forgotten password. */
  surelySignsIn(form: HTMLFormElement): boolean;
}

/** Hidden by its own markup or style: decided without layout, which unit tests don't have. */
function isHidden(el: HTMLElement): boolean {
  const style = el.ownerDocument.defaultView?.getComputedStyle(el);
  return el.hasAttribute("hidden") || style?.display === "none" || style?.visibility === "hidden";
}

/** A field the user types in: shown and editable. */
function isTypedIn(el: HTMLInputElement): boolean {
  return !isHidden(el) && !el.readOnly && !el.disabled;
}

/**
 * A password field put there for the browser to fill in place of the real one: hidden, with no
 * name or id for the form to send it by. 126 and 163 Mail's sits right before the real one
 * (`<input type="password" style="display:none;width:0;height:0;">`); counted, it would make the
 * real one look like a sign-up's password with its confirmation.
 */
export function isDecoyPasswordField(el: HTMLInputElement): boolean {
  return el.type === "password" && !el.name && !el.id && isHidden(el);
}

/** The password fields in `scope` that count: all but decoys. */
export function passwordFields(scope: ParentNode): HTMLInputElement[] {
  return deepQueryAll<HTMLInputElement>(scope, "input").filter(
    (input) => input.type === "password" && !isDecoyPasswordField(input),
  );
}

/**
 * The passwords a form asks for now. A surely signing-in form that shows a password asks for no
 * hidden one: VFS Global's keeps a second one there, named, which would make the real one look
 * like a sign-up's password with its confirmation. Elsewhere a hidden one counts, as a sign-up's
 * confirmation may show up later.
 */
export function askedPasswordFields(
  scope: ParentNode,
  form: HTMLFormElement | null,
  words: FormWords,
): HTMLInputElement[] {
  const all = passwordFields(scope);
  if (!form || !words.surelySignsIn(form)) return all;
  const shown = all.filter((input) => !isHidden(input));
  return shown.length > 0 ? shown : all;
}

function marksNewPassword(el: HTMLInputElement): boolean {
  return pageAutocomplete(el).toLowerCase().split(/\s+/).includes("new-password");
}

/**
 * Whether `new-password` on `el` is there only to keep the browser out of a sign-in form: browsers
 * don't fill a saved password into such a field, while they ignore `off` on sign-in forms.
 * - Raisin's: its email or username field is marked so too, and the form says it signs in.
 * - 126 and 163 Mail's: `el` is its only password field, next to an email or username field the
 *   user types in, and the form surely signs in. A reset form's one new password, next to the
 *   account's email, has a "Reset password" button but no link to resetting one.
 */
export function keepsBrowserOut(el: HTMLInputElement, words: FormWords): boolean {
  const form = formOf(el);
  const scope = form ?? el.ownerDocument;
  const accounts = deepQueryAll<HTMLInputElement>(scope, "input").filter(words.isAccountField);
  if (accounts.some(marksNewPassword) && words.saysItSignsIn(scope)) return true;
  if (!form) return false;
  const passwords = passwordFields(form);
  return passwords.length === 1 && passwords[0] === el && accounts.some(isTypedIn) && words.surelySignsIn(form);
}
