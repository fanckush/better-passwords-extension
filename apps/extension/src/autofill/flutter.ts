// Sign-ins drawn by Flutter (GEICO's). Flutter paints its fields on a canvas and keeps see-through
// <input>s over them, which break the usual rules twice:
//
// - All but the field in use are 0 by 0 pixels, which elsewhere means hidden.
// - When the field in use loses focus, Flutter puts its form away and stops listening: what's
//   filled after that is lost. A click in our menu takes the focus, so no choice there could fill.
//   Flutter mustn't hear of that until the menu is done (see HeldBlur).
//
// Other password managers' extensions can't fill these either: https://github.com/flutter/flutter/issues/174773

import type { InlineMenu } from "./inline-menu.ts";

const FLUTTER_FIELDS = "flt-text-editing-host";

/** Whether `el` is one of Flutter's own inputs. */
export function drawnByFlutter(el: Element): boolean {
  return el.closest(FLUTTER_FIELDS) !== null;
}

/**
 * A 0 by 0 field of the Flutter form in use: the user sees it, painted on the canvas. In a form put
 * away no field has a size, and nothing filled there would show. Any page can pose as Flutter, so
 * this is for logins and new passwords, which go to this site anyway: never for a card's details.
 * fillCredentials (fill.ts) has a copy of this, as it can't use anything outside itself.
 */
export function shownByFlutter(el: HTMLInputElement): boolean {
  if (!drawnByFlutter(el) || !el.form) return false;
  return [...el.form.elements].some((other) => {
    const { width, height } = other.getBoundingClientRect();
    return width >= 2 && height >= 2;
  });
}

type OnLeft = ((event: FocusEvent) => void) | undefined;

/** Our two scripts on a page share their `globalThis`, which the page's own don't see. */
const shared = globalThis as { betterPasswordsFocusLeft?: OnLeft };

/**
 * Hears focus leave before the page can. Called as the page starts: listeners on the window itself
 * run in the order they came, so Flutter's would be first if ours waited for the menu's script.
 */
export function hearFocusLeaveFirst(
  listen: (type: "blur" | "focusout", listener: (event: FocusEvent) => void) => void,
) {
  for (const type of ["blur", "focusout"] as const) listen(type, (event) => shared.betterPasswordsFocusLeft?.(event));
}

/** What hears it from then on. */
export function onFocusLeft(listener: OnLeft): void {
  shared.betterPasswordsFocusLeft = listener;
}

/** How long focus may take to arrive in the menu, whose frame is another process. */
const ARRIVES_MS = 200;

/**
 * Keeps from Flutter that its field lost focus to our menu, until the menu has closed: then it's
 * told, unless the user is back in the page's fields.
 */
export class HeldBlur {
  #held: HTMLInputElement | undefined;
  /** The window's own "blur" was held as well. */
  #windowToo = false;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly menu: Pick<InlineMenu, "anchor" | "element" | "isShowing">) {}

  /** For "blur" and "focusout", before Flutter hears them (see hearFocusLeaveFirst). */
  left(event: FocusEvent): void {
    const field = event.target;
    // the page's window loses focus too, to the menu's frame: Flutter would take that for the app left
    // (Firefox says where the focus is only after this)
    if (field === window && this.#held) {
      event.stopImmediatePropagation();
      this.#windowToo = true;
      return;
    }
    if (!event.isTrusted || !(field instanceof HTMLInputElement) || field !== this.menu.anchor) return;
    // focus going into a frame names nothing it goes to; the browser itself losing focus isn't ours to hold
    if (!this.menu.isShowing || event.relatedTarget || !document.hasFocus() || !drawnByFlutter(field)) return;
    event.stopImmediatePropagation();
    this.#held = field;
    this.#windowToo = false;
    // it went elsewhere than into our menu: Flutter hears it now
    this.#tellIn(ARRIVES_MS, () => document.activeElement !== this.menu.element);
  }

  /** The menu closed. The click that closed it may be moving the focus, so that goes first. */
  closed(): void {
    if (this.#held) this.#tellIn(0);
  }

  #tellIn(ms: number, still = () => true): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => still() && this.#tell(), ms);
  }

  #tell(): void {
    const field = this.#held;
    this.#held = undefined;
    const active = document.activeElement;
    if (!field?.isConnected || (active && drawnByFlutter(active))) return;
    field.dispatchEvent(new FocusEvent("blur"));
    field.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    // (not once the window has its focus back, as when the menu closed)
    if (this.#windowToo && !document.hasFocus()) window.dispatchEvent(new FocusEvent("blur"));
  }
}
