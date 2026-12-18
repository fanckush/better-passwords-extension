// Keeps the browser's own lists out of fields where the inline menu shows, so they don't cover it
// (Chromium): its passkey list on login fields (issue #29, "Passkeys" setting), and its address
// list on email fields (saved addresses' emails, Brave's "New Email Alias"; issue #36, "Addresses"
// setting). Both come back on request: the icon at the field's end, or the menu's "Use a Passkey".
//
// Passkeys: Chromium lists them (and "Use a passkey from another device") only on a field whose
// autocomplete attribute has the "webauthn" token. It reads that attribute from the page each time
// the user clicks the field (TriggeringField::show_webauthn_credentials). The passkeys themselves
// come from the site's own conditional request, which the browser keeps pending from page load.
// So we take only the token out, and keep the page's value to put it back: the site's request is
// untouched, and the browser's full list shows again as soon as the token is back.
//
// Addresses: no token turns that list on, but autocomplete="off" keeps it away from an email field
// that has it when the browser first reads the form, so it's set from the start of the page. Put
// back on a click, the page's value shows the list with that click. One way only: once the browser
// has seen the field as an email field, "off" no longer hides addresses there (only its email
// history) until the page loads again. From then on, the field is read-only for the moment of
// each click of ours, which the browser doesn't offer autofill for (skipBrowserListsThisClick).
// Checked in Chrome for Testing 156 and Brave 1.100.
//
// Firefox (issue #68) lists passkeys in its login manager's list, which it opens on a username field
// with the "webauthn" token (read on each focus), or on one it already took over for its own saved
// logins. Without the token, the field falls back to Firefox's form history, which also covers the
// menu. So in Firefox a field whose passkey list we hide gets "off", which hides both. Firefox's
// own saved logins still show where it has some: it ignores "off" for them. Once its list was shown
// on a field, Firefox keeps that field until the page loads again, "off" or not: like addresses in
// Chromium, the field is then read-only for the moment of each click of ours (a read-only field
// gets no list on focus either).
//
// Both content scripts read the same state from the page's DOM: the page's value is kept in
// ATTRIBUTE_ORIGINAL on each field we changed, and ATTRIBUTE_ADDRESSES marks those we set to "off".
// Our own field detection reads the page's value (pageAutocomplete), not ours.

import type { FieldKind } from "./fields.ts";
import { deepQueryAll, deepTarget, isFocused, shadowRootsIn } from "./shadow.ts";

export const ATTRIBUTE_ORIGINAL = "data-better-passwords-autocomplete";
/** On a field whose address list we hide: its autocomplete is "off" while hidden. */
const ATTRIBUTE_ADDRESSES = "data-better-passwords-addresses";
/** On a field that shows the browser's lists right now: it keeps the page's value until the user leaves it. */
const ATTRIBUTE_SHOWING = "data-better-passwords-lists-shown";
/**
 * On a field whose list the browser has shown: "off" no longer hides it there (addresses in
 * Chromium, passkeys in Firefox).
 */
const ATTRIBUTE_SEEN = "data-better-passwords-lists-seen";
/** On a field we made read-only for a click (see skipBrowserListsThisClick). */
const ATTRIBUTE_READ_ONLY = "data-better-passwords-read-only";

/** Which of the browser's lists to hide. */
export interface HiddenLists {
  passkeys: boolean;
  addresses: boolean;
}
const ALL: HiddenLists = { passkeys: true, addresses: true };

const isToken = (token: string) => token.toLowerCase() === "webauthn";
const hasToken = (value: string) => value.split(/\s+/).some(isToken);
const withoutToken = (value: string) =>
  value
    .split(/\s+/)
    .filter((token) => token !== "" && !isToken(token))
    .join(" ");

/** Where the browser lists addresses: an email field, by its type or the page's autocomplete. */
function asksForEmail(field: Element, value: string): boolean {
  if (!(field instanceof HTMLInputElement)) return false;
  const tokens = value.toLowerCase().split(/\s+/);
  if (tokens.includes("off")) return false;
  return field.type === "email" || tokens.includes("email");
}

/**
 * What we set while hiding: "off" for addresses (which hides passkeys too) and in Firefox, else the
 * value without the token.
 */
const hiddenValue = (field: Element, original: string) =>
  field.hasAttribute(ATTRIBUTE_ADDRESSES) || import.meta.env.FIREFOX ? "off" : withoutToken(original);

function setAutocomplete(field: Element, value: string) {
  if (value === "") field.removeAttribute("autocomplete");
  else field.setAttribute("autocomplete", value);
}

function forget(field: Element) {
  field.removeAttribute(ATTRIBUTE_ORIGINAL);
  field.removeAttribute(ATTRIBUTE_ADDRESSES);
}

/**
 * Hides `lists` on `field`, keeping the page's value. A field we already changed stays as it is,
 * unless the page set a value of its own since: then that one counts.
 */
export function hideBrowserLists(field: Element, lists: HiddenLists = ALL): void {
  if (!field.matches("input, textarea") || field.hasAttribute(ATTRIBUTE_SHOWING)) return;
  const value = field.getAttribute("autocomplete") ?? "";
  const original = field.getAttribute(ATTRIBUTE_ORIGINAL);
  if (original !== null) {
    if (value === hiddenValue(field, original)) return;
    forget(field);
  }
  const passkeys = lists.passkeys && hasToken(value);
  const addresses = lists.addresses && asksForEmail(field, value);
  if (!passkeys && !addresses) return;
  field.setAttribute(ATTRIBUTE_ORIGINAL, value);
  if (addresses) field.setAttribute(ATTRIBUTE_ADDRESSES, "");
  setAutocomplete(field, hiddenValue(field, value));
}

/** Whether the page asks the browser for its passkey list on `field` (and it's not hidden). */
export function asksForPasskeys(field: Element): boolean {
  return hasToken(field.getAttribute("autocomplete") ?? "");
}

/** Whether the browser's passkey list was hidden on `field`, so the menu can offer to show it. */
export function hasHiddenPasskeyList(field: Element): boolean {
  const original = field.getAttribute(ATTRIBUTE_ORIGINAL);
  return original !== null && hasToken(original);
}

/** Whether the browser's address list was hidden on `field`. */
export function hasHiddenAddressList(field: Element): boolean {
  return field.hasAttribute(ATTRIBUTE_ADDRESSES);
}

/**
 * The page's own autocomplete for `field`, which our field detection reads: what the page set
 * (not our "off"), without the "webauthn" token, as the detection always saw it.
 */
export function pageAutocomplete(field: HTMLInputElement): string {
  const original = field.getAttribute(ATTRIBUTE_ORIGINAL);
  return original === null ? field.autocomplete : withoutToken(original).toLowerCase();
}

/** Gives `field` its page's value back for good. */
export function restoreBrowserLists(field: Element): void {
  const original = field.getAttribute(ATTRIBUTE_ORIGINAL);
  if (original === null) return;
  forget(field);
  field.removeAttribute(ATTRIBUTE_SHOWING);
  setAutocomplete(field, original);
}

/** Hides again what was hidden on `field`, which kept its markers while the browser had its turn. */
function hideAgain(field: Element) {
  const original = field.getAttribute(ATTRIBUTE_ORIGINAL);
  if (original !== null) setAutocomplete(field, hiddenValue(field, original));
}

/**
 * Gives `field` its page's value back until the user has been in it once: the browser shows its
 * lists on their next click there. When they leave the field, they're hidden again and `done` runs.
 * Returns false if no list was hidden on `field`.
 */
export function showBrowserListsOnce(field: HTMLElement, done?: () => void): boolean {
  const original = field.getAttribute(ATTRIBUTE_ORIGINAL);
  if (original === null) return false;
  field.setAttribute(ATTRIBUTE_SHOWING, "");
  if (hasHiddenAddressList(field) || import.meta.env.FIREFOX) field.setAttribute(ATTRIBUTE_SEEN, "");
  setAutocomplete(field, original);
  // the field may still have the focus (keyboard), or get it with the user's next click
  const arm = () => {
    field.addEventListener(
      "focusout",
      () => {
        field.removeAttribute(ATTRIBUTE_SHOWING);
        hideAgain(field);
        done?.();
      },
      { once: true },
    );
  };
  if (isFocused(field)) arm();
  else field.addEventListener("focusin", arm, { once: true });
  return true;
}

/**
 * Ends showBrowserListsOnce early: our value is back before the browser sees this click. That
 * hides the passkey list again; the address list stays (see the top of this file).
 */
export function stopShowingBrowserLists(field: Element): void {
  if (!field.hasAttribute(ATTRIBUTE_SHOWING)) return;
  field.removeAttribute(ATTRIBUTE_SHOWING);
  hideAgain(field);
}

/** Whether `field` is read-only by the page's doing, not ours (see skipBrowserListsThisClick). */
export function isReadOnly(field: HTMLInputElement): boolean {
  return field.readOnly && !field.hasAttribute(ATTRIBUTE_READ_ONLY);
}

/**
 * Gives `field` focus without the browser's lists. Firefox opens its list as a field gets focus,
 * by script too, but not on a read-only one: the field is read-only for that moment (and our field
 * detection ignores it, see isReadOnly). Chromium opens none for a scripted focus.
 */
export function focusWithoutBrowserLists(field: HTMLElement, options?: FocusOptions): void {
  if (!import.meta.env.FIREFOX || !(field instanceof HTMLInputElement) || field.readOnly) {
    field.focus(options);
    return;
  }
  field.setAttribute(ATTRIBUTE_READ_ONLY, "");
  field.readOnly = true;
  try {
    field.focus(options);
  } finally {
    field.readOnly = false;
    field.removeAttribute(ATTRIBUTE_READ_ONLY);
  }
}

/** How long a click may take before the field is writable again in any case. */
const READ_ONLY_MAX_MS = 1000;

/**
 * Keeps the browser's list off this click on `field`, where "off" no longer does (the address list
 * in Chromium, the passkey list in Firefox): from the click's mousedown until just after it ends,
 * the field is read-only, and the browser offers no autofill for a read-only field. Our field
 * detection ignores it (isReadOnly). Does nothing on fields where the browser hasn't shown that
 * list, or where it isn't hidden.
 */
export function skipBrowserListsThisClick(field: HTMLInputElement): void {
  const hidden = hasHiddenAddressList(field) || (import.meta.env.FIREFOX && hasHiddenPasskeyList(field));
  if (field.hasAttribute(ATTRIBUTE_SEEN) && hidden) readOnlyThisClick(field);
}

/**
 * Keeps every list of the browser's off this click on `field`, its saved passwords too, which ignore
 * "off": read-only as above. Call it on the click's mousedown.
 */
export function readOnlyThisClick(field: HTMLInputElement): void {
  if (field.readOnly) return;
  field.setAttribute(ATTRIBUTE_READ_ONLY, "");
  field.readOnly = true;
  let done = false;
  const writable = () => {
    if (done) return;
    done = true;
    field.readOnly = false;
    field.removeAttribute(ATTRIBUTE_READ_ONLY);
  };
  // the browser decides as the click ends; a press released elsewhere has no click
  const view = field.ownerDocument.defaultView ?? window;
  view.addEventListener("click", () => setTimeout(writable), { once: true, capture: true });
  setTimeout(writable, READ_ONLY_MAX_MS);
}

/** How long after a typed character the browser may still open its list for it. */
const AFTER_TYPING_MS = 100;

/**
 * Keeps the browser's list off what was just typed into `field`: Chromium looks for matches right
 * after the input event, but not for a read-only field. Writable again before the next key does
 * anything (so no character is lost), and in any case after a moment. Call it on the input event,
 * not while an input method composes: a read-only field would end that.
 */
export function readOnlyAfterTyping(field: HTMLInputElement): void {
  if (field.readOnly) return;
  field.setAttribute(ATTRIBUTE_READ_ONLY, "");
  field.readOnly = true;
  const view = field.ownerDocument.defaultView ?? window;
  const on = new AbortController();
  const writable = () => {
    on.abort();
    clearTimeout(timer);
    field.readOnly = false;
    field.removeAttribute(ATTRIBUTE_READ_ONLY);
  };
  const timer = setTimeout(writable, AFTER_TYPING_MS);
  for (const type of ["keydown", "pointerdown", "focusout", "paste"]) {
    view.addEventListener(type, writable, { capture: true, signal: on.signal });
  }
}

/**
 * Whether a click on `field`, of this kind, opens the browser's list of passwords it saved (or of
 * those and nothing the user wants): for who turned its password manager off, which in Chromium
 * stops only the saving. Not where the browser's passkeys or addresses are to show on a click
 * (minimal mode, or their settings): those come in the same list.
 */
export function listsSavedPasswords(field: HTMLInputElement, kind: FieldKind | undefined): boolean {
  if (import.meta.env.FIREFOX || asksForPasskeys(field)) return false;
  if (kind === "email") return hasHiddenAddressList(field);
  return kind === "login" || kind === "new-password" || (kind === undefined && field.type === "password");
}

const FIELDS = "input, textarea";

/**
 * Hides the browser's lists on every field that has them, now and as the page adds or tags more
 * (sites like GitHub add the token from a script). `set` changes which lists, giving the others
 * back; `stop` stops and gives them all back.
 */
export function watchBrowserLists(
  lists: HiddenLists = ALL,
  doc: Document = document,
): { set(lists: HiddenLists): void; stop(): void } {
  let current = lists;
  const options: MutationObserverInit = {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["autocomplete", "type"],
  };
  // fields inside web components: each shadow root is watched too, as the page's changes never
  // show what happens inside one (see shadow.ts)
  const watched = new WeakSet<ShadowRoot>();
  const hideIn = (node: Node) => {
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;
    if (element.matches(FIELDS)) hideBrowserLists(element, current);
    for (const field of element.querySelectorAll(FIELDS)) hideBrowserLists(field, current);
    for (const root of shadowRootsIn(element)) {
      for (const field of root.querySelectorAll(FIELDS)) hideBrowserLists(field, current);
      if (watched.has(root)) continue;
      watched.add(root);
      observer.observe(root, options);
    }
  };
  // ponytail: watches the whole page for its lifetime; scope it to forms if this shows up in profiles
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes") hideBrowserLists(record.target as Element, current);
      else record.addedNodes.forEach(hideIn);
    }
  });
  observer.observe(doc, options);
  if (doc.documentElement) hideIn(doc.documentElement);
  // a component gets its shadow root as its script defines it, which changes nothing the observer
  // sees: the page is looked at again once its scripts have run, and a component's field as the
  // user gets to it (before the browser reads it on the click)
  const on = new AbortController();
  const again = () => {
    if (doc.documentElement) hideIn(doc.documentElement);
  };
  doc.addEventListener("DOMContentLoaded", again, { once: true, signal: on.signal });
  doc.defaultView?.addEventListener("load", again, { once: true, signal: on.signal });
  const reached = (event: Event) => {
    const root = (deepTarget(event) as Node | null)?.getRootNode();
    if (root instanceof ShadowRoot && !watched.has(root)) hideIn(root.host);
  };
  for (const type of ["pointerdown", "focusin"]) {
    doc.addEventListener(type, reached, { capture: true, passive: true, signal: on.signal });
  }
  const marked = () => deepQueryAll(doc, `[${ATTRIBUTE_ORIGINAL}]`);
  return {
    set(lists) {
      current = lists;
      // each field in one go, so the browser never reads it in between
      for (const field of marked()) {
        if (field.hasAttribute(ATTRIBUTE_SHOWING)) continue;
        restoreBrowserLists(field);
        hideBrowserLists(field, current);
      }
      if (doc.documentElement) hideIn(doc.documentElement);
    },
    stop() {
      observer.disconnect();
      on.abort();
      for (const field of marked()) restoreBrowserLists(field);
    },
  };
}
