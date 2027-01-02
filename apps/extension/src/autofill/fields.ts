// Decides which inputs get the inline menu, and which kind. Conservative on purpose: a menu on a
// search box is noise, and suggesting saved logins on a sign-up form, or a new password on a login
// form, would be wrong. Any other email field (a newsletter, a contact form) gets email suggestions.
// A field asking for a sign-in's verification code gets the codes saved in Apple Passwords. A payment
// form's fields get the saved cards (see card-fields.ts).

import { askedPasswordFields, type FormWords, keepsBrowserOut, passwordFields } from "./autofill-blockers.ts";
import { isReadOnly, pageAutocomplete } from "./browser-lists.ts";
import { cardPart } from "./card-fields.ts";
import {
  EMAIL,
  MAYBE_CODE,
  NEWSLETTER,
  NOT_CODE,
  ONE_TIME_CODE,
  OPTIONAL,
  PASSWORD,
  PASSWORD_RESET,
  PERSON_NAME,
  SEARCH,
  SIGN_IN,
  SIGN_UP,
  USERNAME,
} from "./lexicon/index.ts";
import { componentOf, composedClosest, composedParent, deepQueryAll, formOf, namesOf } from "./shadow.ts";

/**
 * "login": fill a saved login. "new-password": suggest a strong password. "email": suggest an email.
 * "one-time-code": fill a verification code. "card": fill a payment card.
 */
export type FieldKind = "login" | "new-password" | "email" | "one-time-code" | "card";

// What the page's words say (labels, placeholders, buttons) comes from the lexicon, in every
// language it has. Its markup is trusted first, and needs no words.

/** A whole name or id for the account, not just an email (a forgot-password form's `name="username"`). */
const ACCOUNT_NAME = /^(user([_-]?(name|id))?|login([_-]?(name|id))?|identifier|sign[_-]?in)$/i;
/** Where a link to reset a forgotten password goes, whatever the page's language: "/forgot-password", "/findpwd". */
export const PASSWORD_RESET_URL =
  /forg[eo]t|reset|recover|lost.?pass|(find|get).?(pwd|pass)|(pwd|pass(word)?).?(find|back)/i;

/** A password typed a second time, by its name or id, which are English on most pages: "passwordConfirm". */
const REPEATED_PASSWORD = /confirm|repeat|re-?(type|enter)|again|verif/i;
/** The password the account has now: "current_password_confirm" is no new one. */
const CURRENT_PASSWORD = /current|old|existing/i;

/**
 * The field's labels, and a label for a wrapper around it that holds no other field (Supabase's
 * "Authentication code" names the div its input sits in).
 */
function labelsOf(el: HTMLInputElement): HTMLLabelElement[] {
  const labels = Array.from(el.labels ?? []);
  let scope = composedParent(el);
  for (let depth = 0; scope && depth < 3; depth++, scope = composedParent(scope)) {
    if (deepQueryAll(scope, "input, select, textarea").length > 1) break;
    if (scope.id) {
      const root = scope.getRootNode() as Document | ShadowRoot;
      labels.push(...root.querySelectorAll<HTMLLabelElement>(`label[for="${CSS.escape(scope.id)}"]`));
    }
  }
  return labels;
}

function textOf(el: HTMLInputElement): string {
  // the label too: some fields say what they are nowhere else (no name, a generated id)
  const labels = labelsOf(el).map((label) => label.textContent ?? "");
  const host = componentOf(el);
  const hostText = host
    ? ["name", "id", "label", "aria-label", "placeholder"].map((name) => host.getAttribute(name) ?? "")
    : [];
  return [el.name, el.id, el.getAttribute("aria-label") ?? "", el.placeholder, ...labels, ...hostText].join(" ");
}

/** Typed as an email, or asking for the email keyboard (a text field that takes an email). */
function asksForEmail(el: HTMLInputElement): boolean {
  return el.type === "email" || el.getAttribute("inputmode")?.toLowerCase() === "email";
}

/**
 * A search box that isn't typed as one: Outlook's says "Search for email, meetings, files and more",
 * which would otherwise pass for an email field.
 */
function isSearchBox(el: HTMLInputElement): boolean {
  if (/search/.test(autocompleteOf(el)) || el.getAttribute("role") === "searchbox") return true;
  return composedClosest(el, "search, [role=search]") !== null || SEARCH.test(textOf(el));
}

/** Inputs a code goes into: text-like, or typed as a number. */
function takesCode(el: HTMLInputElement): boolean {
  return ["text", "tel", "number", ""].includes(el.type);
}

/** Asks for a short number: what a code field does even when it isn't named for one. */
function asksForShortNumber(el: HTMLInputElement): boolean {
  const pattern = el.getAttribute("pattern") ?? "";
  return (
    el.getAttribute("inputmode")?.toLowerCase() === "numeric" ||
    el.type === "number" ||
    el.type === "tel" ||
    (el.maxLength >= 4 && el.maxLength <= 8) ||
    /^(\\d|\[0-9\])/.test(pattern)
  );
}

/** The page says it's asking for a code: its title or headings, as on a two-factor step. */
function pageAsksForCode(doc: Document): boolean {
  const headings = Array.from(doc.querySelectorAll("h1, h2, h3"), (h) => h.textContent ?? "");
  return ONE_TIME_CODE.test([doc.title, ...headings].join(" "));
}

/** On a payment form any short code is a card's (its CVC), never a sign-in's. */
function inPaymentForm(el: HTMLInputElement): boolean {
  const scope = formOf(el) ?? el.ownerDocument;
  return deepQueryAll<HTMLInputElement>(scope, "input").some((input) => /\bcc-/.test(autocompleteOf(input)));
}

/**
 * A box for one character of a code: `maxlength="1"`, or, as on Ticketcorner, no `maxlength` but
 * one character wide and allowing a single digit.
 */
function isOneCharBox(el: HTMLInputElement): boolean {
  if (el.maxLength === 1) return true;
  if (el.maxLength > 1) return false;
  return el.size === 1 && /^(\\d|\[0-9\])$/.test(el.getAttribute("pattern") ?? "");
}

/**
 * The boxes of a code split into one box per digit, in order, when `el` is one of them: 4 to 8
 * one-character inputs under its parent or a close ancestor. Otherwise just `el`.
 */
export function oneTimeCodeGroup(el: HTMLInputElement): HTMLInputElement[] {
  if (!isOneCharBox(el)) return [el];
  let scope = composedParent(el);
  for (let depth = 0; scope && depth < 3; depth++, scope = composedParent(scope)) {
    const boxes = deepQueryAll<HTMLInputElement>(scope, "input").filter(
      (input) => isOneCharBox(input) && takesCode(input) && !input.disabled && !input.readOnly,
    );
    if (boxes.length >= 4 && boxes.length <= 8) return boxes;
  }
  return [el];
}

/** A field for a sign-in's verification code (from an authenticator, as Apple Passwords is one). */
export function isOneTimeCodeField(el: HTMLInputElement): boolean {
  if (!takesCode(el)) return false;
  if (tokens(el).includes("one-time-code")) return true;
  if (/cc-|address|tel|postal|email|username|password/.test(autocompleteOf(el))) return false;
  if (NOT_CODE.test(textOf(el)) || isSearchBox(el) || inPaymentForm(el)) return false;
  if (oneTimeCodeGroup(el).length > 1) return true;
  const text = textOf(el);
  if (ONE_TIME_CODE.test(text)) return true;
  if (!asksForShortNumber(el)) return false;
  return MAYBE_CODE.test(text) || pageAsksForCode(el.ownerDocument);
}

function isTextLike(el: HTMLInputElement): boolean {
  return ["text", "email", "tel", ""].includes(el.type);
}

/** An email or username field. Not a password shown as text. */
function isAccountField(el: HTMLInputElement): boolean {
  if (!isTextLike(el)) return false;
  const text = textOf(el);
  return !PASSWORD.test(text) && (asksForEmail(el) || USERNAME.test(text));
}

/** What the form's submit button says, if it has one. */
function submitLabel(scope: HTMLFormElement | Document): string {
  const submit =
    scope instanceof HTMLFormElement
      ? deepQueryAll<HTMLElement>(scope, "button:not([type]), button[type=submit], input[type=submit]")[0]
      : undefined;
  return submit ? buttonLabel(submit) : "";
}

/**
 * Signs in by its own word: its submit button says so, or it links to resetting a forgotten
 * password. A "Sign in with Google" button next to a sign-up's "Create account" doesn't count.
 */
function saysItSignsIn(scope: HTMLFormElement | Document): boolean {
  return SIGN_IN.test(submitLabel(scope)) || offersPasswordReset(scope);
}

/**
 * Signs in for sure: its submit button says so, or a link in it goes to resetting a forgotten
 * password (a link: a reset form's own button may say "Reset password").
 */
function surelySignsIn(form: HTMLFormElement): boolean {
  return SIGN_IN.test(submitLabel(form)) || linksToPasswordReset(form);
}

/**
 * The sign-in `el` belongs to on a page that shows a sign-up or another sign-in too, with no form
 * of its own: tabs of one dialog (Sklum's), two columns, or one form around the whole page, as
 * ASP.NET's (Namecheap's, with a sign-in in its header too). It's the largest part of the page, or
 * of that form, around `el` with an account field and a password of its own, next to another such
 * part. Only when it says it signs in: undefined for the sign-up, and when the words don't tell.
 */
export function signInPart(el: HTMLInputElement): Element | undefined {
  const form = formOf(el);
  if (passwordFields(form ?? el.ownerDocument).length < 2) return undefined;
  let group: Element = el;
  let held = { accounts: 0, passwords: 0 };
  for (let scope = composedParent(el); scope; scope = composedParent(scope)) {
    const holds = {
      accounts: deepQueryAll<HTMLInputElement>(scope, "input").filter(isAccountField).length,
      passwords: passwordFields(scope).length,
    };
    const another = holds.accounts > held.accounts && holds.passwords > held.passwords;
    if (held.accounts > 0 && held.passwords > 0 && another) return groupSignsIn(group) ? group : undefined;
    // what's outside its form is never sent with it
    if (scope === form) return undefined;
    group = scope;
    held = holds;
  }
  return undefined;
}

/**
 * In a form around the whole page, but in none of the sign-ins it holds: a newsletter's email in
 * the footer (Namecheap's) isn't signed in with.
 */
function besideSignIns(el: HTMLInputElement): boolean {
  const form = formOf(el);
  return form !== null && !signInPart(el) && passwordFields(form).some((input) => signInPart(input) !== undefined);
}

/**
 * Says it signs in: by a link to reset a forgotten password, or by the first button with words
 * after its password (one before it may be "Sign in with Google", which sign-ups have too).
 */
function groupSignsIn(group: Element): boolean {
  if (linksToPasswordReset(group)) return true;
  const controls = deepQueryAll<HTMLElement>(group, "input, button, [role=button]");
  const password = controls.findIndex((el) => el instanceof HTMLInputElement && el.type === "password");
  const labels = controls
    .slice(password + 1)
    .filter((el) => !(el instanceof HTMLInputElement) || el.type === "submit")
    .map(buttonLabel);
  return SIGN_IN.test(labels.find((label) => label.trim() !== "") ?? "");
}

/** What `el` is judged with: its sign-in when that's only a part (see signInPart), its form, else the page. */
function scopeOf(el: HTMLInputElement): Element | Document {
  return signInPart(el) ?? formOf(el) ?? el.ownerDocument;
}

const FORM_WORDS: FormWords = { isAccountField, saysItSignsIn, surelySignsIn };

/**
 * The page's autocomplete for `el`, lowercased. Without a `new-password` a sign-in form puts there
 * only to keep the browser out (see autofill-blockers.ts).
 */
function autocompleteOf(el: HTMLInputElement): string {
  const value = pageAutocomplete(el).toLowerCase();
  if (!value.includes("new-password") || !keepsBrowserOut(el, FORM_WORDS)) return value;
  return value.replace(/\bnew-password\b/g, "").trim();
}

function tokens(el: HTMLInputElement): string[] {
  return autocompleteOf(el).split(/\s+/);
}

function ownText(form: HTMLFormElement): string {
  return [form.id, form.name, form.getAttribute("action") ?? "", form.className].join(" ");
}

/**
 * What a button says. A component's button shows the component's own text through a slot, which
 * isn't the button's: that text is the component's.
 */
function buttonLabel(button: HTMLElement): string {
  if (button instanceof HTMLInputElement) return button.value;
  const text = button.textContent?.trim() ?? "";
  const root = button.getRootNode();
  return text || !(root instanceof ShadowRoot) ? text : (root.host.textContent?.trim() ?? "");
}

function buttonText(form: HTMLFormElement): string {
  return deepQueryAll<HTMLElement>(form, "button, input[type=submit]").map(buttonLabel).join(" ");
}

/**
 * Named for signing in and for creating an account, with buttons that say neither: one form for
 * both, which can't tell (OpenAI's posts to "/log-in-or-create-account").
 */
function namedForBoth(form: HTMLFormElement): boolean {
  const own = ownText(form);
  const buttons = buttonText(form);
  return SIGN_IN.test(own) && SIGN_UP.test(own) && !SIGN_IN.test(buttons) && !SIGN_UP.test(buttons);
}

/** A form that creates an account, judged by its own attributes and its submit buttons. */
function looksLikeSignup(form: HTMLFormElement | null): boolean {
  if (!form || namedForBoth(form)) return false;
  const buttons = buttonText(form);
  return SIGN_UP.test(`${ownText(form)} ${buttons}`) && !SIGN_IN.test(buttons);
}

/** A form that signs in, judged the same way (a sign-in's first step, before the password). */
function looksLikeLogin(form: HTMLFormElement | null): boolean {
  if (!form || namedForBoth(form)) return false;
  return SIGN_IN.test(`${ownText(form)} ${buttonText(form)}`);
}

/**
 * The fields filled along with `el`: its form, or for fields outside any form the nearest element
 * around it holding another field (not the whole page: a profile's name fields are no sign-up).
 */
function fieldsAround(el: HTMLInputElement): HTMLInputElement[] {
  const form = formOf(el);
  if (form) return deepQueryAll<HTMLInputElement>(form, "input");
  for (let scope = composedParent(el); scope && scope !== el.ownerDocument.body; scope = composedParent(scope)) {
    const inputs = deepQueryAll<HTMLInputElement>(scope, "input").filter((input) => input.type !== "hidden");
    if (inputs.length > 1) return inputs;
  }
  return [el];
}

/** A field for the person's name: marked as one, or named or labelled for one. */
function isPersonNameField(el: HTMLInputElement): boolean {
  if (!isTextLike(el)) return false;
  if (tokens(el).some((token) => ["name", "given-name", "family-name"].includes(token))) return true;
  return /^(full[_-]?)?name$/i.test(el.name) || PERSON_NAME.test(textOf(el));
}

/**
 * A new password's confirmation that the page marks `current-password` by mistake (JYSK's sign-up):
 * right after the new password, and named for repeating it. The name has to say so, as some forms
 * do ask for the current password after a new one. Its label isn't enough: "Your password, to
 * confirm the change" is the current one.
 */
function isMismarkedConfirmation(el: HTMLInputElement): boolean {
  if (!tokens(el).includes("current-password")) return false;
  const names = namesOf(el);
  if (!REPEATED_PASSWORD.test(names) || CURRENT_PASSWORD.test(names)) return false;
  const all = passwordFields(formOf(el) ?? el.ownerDocument);
  const before = all[all.indexOf(el) - 1];
  return before !== undefined && tokens(before).includes("new-password");
}

/**
 * A sign-up's only password that the page marks `current-password` by mistake (ElevenLabs's). The
 * mark is trusted unless both the form's own name or address and its submit button say it signs
 * up, and nothing in it signs in. It asks for the account too: one that only asks for the password
 * (to register a security key) wants the current one.
 */
function isMismarkedSignupPassword(el: HTMLInputElement): boolean {
  if (!tokens(el).includes("current-password")) return false;
  const form = formOf(el);
  if (!form || passwordFields(form).length !== 1 || !looksLikeSignup(form)) return false;
  const own = ownText(form);
  if (!SIGN_UP.test(own) || SIGN_IN.test(own) || !SIGN_UP.test(submitLabel(form)) || saysItSignsIn(form)) return false;
  return deepQueryAll<HTMLInputElement>(form, "input").some(isAccountField);
}

/** A password field that should get a new password: sign-up, confirmation or change-password. */
export function isNewPasswordField(el: HTMLInputElement): boolean {
  if (el.type !== "password") return false;
  const autocomplete = tokens(el);
  if (autocomplete.includes("new-password")) return true;
  if (isMismarkedConfirmation(el) || isMismarkedSignupPassword(el)) return true;
  if (autocomplete.includes("current-password")) return false;
  const all = askedPasswordFields(scopeOf(el), formOf(el), FORM_WORDS);
  const marked = all.some((input) => tokens(input).includes("current-password"));
  // two password fields: password and confirmation; three: current, new and confirmation
  if (all.length === 2 && !marked) return true;
  if (all.length >= 3) return all.indexOf(el) > 0;
  // a sign-up's too: an optional password, or one asked for along with the person's name
  if (OPTIONAL.test(textOf(el)) || fieldsAround(el).some(isPersonNameField)) return true;
  return looksLikeSignup(formOf(el));
}

export function isPasswordField(el: HTMLInputElement): boolean {
  return el.type === "password" && !isNewPasswordField(el);
}

/**
 * The page (or form) links to resetting a forgotten password, as sign-in pages do: by where the
 * link goes, whatever language it's in, or by what it says.
 */
function offersPasswordReset(scope: ParentNode): boolean {
  return (
    linksToPasswordReset(scope) ||
    deepQueryAll<HTMLElement>(scope, "button").some((button) => PASSWORD_RESET.test(buttonLabel(button)))
  );
}

/** A link in `scope` goes to resetting a forgotten password, by where it goes or what it says. */
function linksToPasswordReset(scope: ParentNode): boolean {
  return deepQueryAll<HTMLAnchorElement>(scope, "a").some((link) => {
    // the link's path and query, not its host, which may say anything
    const url = `${link.pathname}${link.search}`;
    // in the page's language too: Sklum's only says "Click here!", and goes to "/passwort-vergessen"
    return PASSWORD_RESET_URL.test(url) || PASSWORD_RESET.test(`${url} ${link.textContent ?? ""}`);
  });
}

/**
 * A sign-in's password field, as far as anyone can tell, but nothing says it's one: no
 * `current-password`, no sign-in button, no forgotten-password link. Could be a sign-up's, so
 * with no saved logins for the site a strong password is suggested instead.
 */
export function isUnsurePasswordField(el: HTMLInputElement): boolean {
  if (!isPasswordField(el) || tokens(el).includes("current-password")) return false;
  return !looksLikeLogin(formOf(el)) && !signInPart(el) && !offersPasswordReset(el.ownerDocument);
}

/** A password field a new password may go into: a sign-up's, or one that might be. */
export function mayTakeNewPassword(el: HTMLInputElement): boolean {
  return isNewPasswordField(el) || isUnsurePasswordField(el);
}

function inSignupForm(el: HTMLInputElement): boolean {
  return passwordFields(scopeOf(el)).some(isNewPasswordField) || looksLikeSignup(formOf(el));
}

/**
 * An email field that may sign in, for all anyone can tell: outside any sign-up form or newsletter
 * (a sign-in by a code sent by email, or one page for signing in and up). The site's logins are
 * offered there, or unlocking for them.
 */
export function maySignIn(el: HTMLInputElement): boolean {
  if (inSignupForm(el) || besideSignIns(el)) return false;
  const form = formOf(el);
  const formText = form ? `${ownText(form)} ${buttonText(form)}` : "";
  return !NEWSLETTER.test(`${textOf(el)} ${formText}`);
}

function hasPasswordFieldNearby(el: HTMLInputElement): boolean {
  return passwordFields(scopeOf(el)).some((input) => isPasswordField(input));
}

function isEmailLike(el: HTMLInputElement): boolean {
  const autocomplete = tokens(el);
  return asksForEmail(el) || autocomplete.includes("email") || EMAIL.test(textOf(el));
}

/**
 * A username field: explicitly marked, username-like and next to a password field, or on its own
 * (a sign-in's first step, a forgot-password form) when it's named for the account or its form signs in.
 */
export function isUsernameField(el: HTMLInputElement): boolean {
  if (!isTextLike(el)) return false;
  const autocomplete = autocompleteOf(el);
  if (/one-time-code|new-password|cc-|address|search/.test(autocomplete)) return false;
  if (tokens(el).includes("username")) return true;
  if (!hasPasswordFieldNearby(el)) {
    // the whole name or id only: "user[first_name]" or a label saying "Username" is no account field
    const namedForAccount = namesOf(el)
      .split(" ")
      .some((name) => ACCOUNT_NAME.test(name));
    if (namedForAccount) return true;
    // not a newsletter's, whose button may say the same ("Anmelden" subscribes in German too)
    return isEmailLike(el) && looksLikeLogin(formOf(el)) && maySignIn(el);
  }
  return autocomplete.includes("email") || asksForEmail(el) || USERNAME.test(textOf(el));
}

export function fieldKind(target: EventTarget | null): FieldKind | undefined {
  if (!(target instanceof HTMLInputElement) || target.disabled || isReadOnly(target)) return undefined;
  // first: a card's security code may be a password field, and is never a sign-in's code
  if (cardPart(target)) return "card";
  if (target.type === "password") return isNewPasswordField(target) ? "new-password" : "login";
  if (isOneTimeCodeField(target)) return "one-time-code";
  if (!isTextLike(target)) return undefined;
  if (/one-time-code|cc-|address/.test(autocompleteOf(target)) || isSearchBox(target)) return undefined;
  // on a sign-up form, or beside a sign-in, the email field gets email suggestions instead of saved logins
  if (inSignupForm(target) || besideSignIns(target)) return isEmailLike(target) ? "email" : undefined;
  if (isUsernameField(target)) return "login";
  // any other email field (a newsletter, a contact form): the user's own emails, or Hide My Email
  return isEmailLike(target) ? "email" : undefined;
}

export function isLoginField(target: EventTarget | null): target is HTMLInputElement {
  return fieldKind(target) === "login";
}
