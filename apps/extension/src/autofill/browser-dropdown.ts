// The browser's own dropdown on a field: its passkey list, or its saved passwords. It opens for a
// real click in the field, and it closes when the field loses focus. A page has no other way to
// close it (it's the browser's, and a scripted Escape is ignored).
//
// Minimal mode needs it closed: a click in the field opens it, and a click on our icon after that
// opens our menu under it. Our icon's press keeps focus in the field (see autofill.content.ts), so
// the browser's list would stay open over our menu. Closing it means taking focus off the field and
// giving it straight back without the list (see focusWithoutBrowserLists).

import { focusWithoutBrowserLists } from "./browser-lists.ts";
import { isFocused } from "./shadow.ts";
//
// The page sees that blur and focus, and some pages check a field when it loses focus ("required").
// So only where the list may be open: the field was clicked since it got focus, and still has it.

export class BrowserDropdown {
  /** The field last clicked while it had focus, or to give it focus: its dropdown may be open. */
  #clicked: HTMLInputElement | undefined;

  /** A press of the mouse on `target`; only a real (trusted) left press opens the browser's list. */
  pressed(target: EventTarget | null, { trusted, button }: { trusted: boolean; button: number }): void {
    if (trusted && button === 0 && target instanceof HTMLInputElement) this.#clicked = target;
  }

  /** `target` lost focus: the browser closed its list there. */
  left(target: EventTarget | null): void {
    if (target === this.#clicked) this.#clicked = undefined;
  }

  /** Closes the browser's list on `field` if it may be open there. Whether it did anything. */
  close(field: HTMLInputElement): boolean {
    if (field !== this.#clicked || !isFocused(field)) return false;
    field.blur();
    focusWithoutBrowserLists(field, { preventScroll: true });
    return true;
  }
}
