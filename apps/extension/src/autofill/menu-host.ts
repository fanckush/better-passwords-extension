// The inline menu's frame on the page: a top-layer popover holding a closed shadow root with our
// extension iframe. The page can see that the element exists, but can't see into the iframe
// (cross-origin) or the shadow root (closed), and can't style it (inline !important styles).
// It goes at the end of <html>, or inside the page's modal dialog or popover holding the field
// (see top-layer.ts).
//
// MenuHost only draws the menu: where it goes, how tall it is, whether it's genuinely visible. What
// it's for (its field, its nonce, what fills) is InlineMenu's (inline-menu.ts). One host per
// document, in the top frame drawing menus for fields of frames inside the page as well (an iframe
// can't draw past its own edges; see HostedMenus).

import type { HiddenReason } from "../report/types.ts";
import type { Scheme } from "./page-scheme.ts";
import { onTopLayerChange, showInTopLayer, type TopLayerSpot } from "./top-layer.ts";
import { menuHiddenBy, TopLayerBelow, VisibilityWatch } from "./visibility.ts";

const WIDTH = 300;
const GAP = 4;
const MAX_HEIGHT = 320;
/** The least it shrinks to where there's little room: about a login. */
const MIN_HEIGHT = 48;
/** How long the menu must have been visible, without a break, before it may fill anything. */
const STEADY_MS = 300;
/** How long the menu stays where it is once its field loses focus: a click in it, from press to choice. */
const HOLD_MS = 500;

export const HOST_STYLE: Record<string, string> = {
  all: "initial",
  position: "fixed",
  inset: "auto",
  margin: "0",
  padding: "0",
  border: "0",
  background: "transparent",
  overflow: "hidden",
  display: "block",
  opacity: "1",
  "z-index": "2147483647",
  "color-scheme": "light dark",
  // the shadow sits outside the iframe, which would clip it; the radius matches the menu panel
  "border-radius": "10px",
  "box-shadow": "0 8px 28px light-dark(rgb(0 0 0 / 0.18), rgb(0 0 0 / 0.5)), 0 1px 4px rgb(0 0 0 / 0.12)",
};

export function createFrame(src: string, scheme: Scheme): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  frame.setAttribute("title", "Better Passwords");
  frame.setAttribute("allow", "");
  // Pages with an embedder policy (Cross-Origin-Embedder-Policy) block a frame that doesn't say other
  // sites may embed it. Chrome says so for extension pages, but not at the per-session URL ours has
  // (use_dynamic_url), so the menu never loaded there. Without the site's cookies and storage, which
  // our pages don't use, a frame needn't say it.
  frame.setAttribute("credentialless", "");
  for (const [key, value] of Object.entries({
    border: "0",
    width: "100%",
    height: "100%",
    display: "block",
    "color-scheme": scheme,
  })) {
    frame.style.setProperty(key, value, "important");
  }
  frame.src = src;
  return frame;
}

/** The box of the field a menu goes under, in the host's viewport. */
export interface AnchorBox {
  left: number;
  top: number;
  width: number;
  height: number;
  /** Out of sight (scrolled out of its iframe): the menu hides until it's back. */
  hidden?: boolean;
}

/** The height there is for a menu from `edge` (its side at the field) to the window's edge. */
function roomAt({ edge, above }: { edge: number; above: boolean }): number {
  return (above ? edge : window.innerHeight - edge) - GAP;
}

/** What a menu is drawn for. */
export interface MenuAnchor {
  /** Where its field is now; undefined once the field is gone, which closes the menu. */
  box(): AnchorBox | undefined;
  /** The page's modal dialog or popover around the field, which the menu goes into (see top-layer.ts). */
  spot(): TopLayerSpot | undefined;
}

/** Hears what happens to one menu the host shows. */
export interface MenuSession {
  /** It moved above its field (then ↑ leads into it, not ↓), or back under it. */
  placed(above: boolean): void;
  /** The host closed it by itself: its field went, the dialog around it closed, or another menu took its place. */
  closed(): void;
}

export class MenuHost {
  readonly #host: HTMLElement;
  readonly #shadow: ShadowRoot;
  #frame: HTMLIFrameElement | undefined;
  #anchor: MenuAnchor | undefined;
  #session: MenuSession | undefined;
  #height = 48;
  /** Hidden until the menu page reports its size, so an empty frame never shows. */
  #sized = false;
  /** Hidden while the menu has nothing to show (no login starts with what was typed). */
  #empty = false;
  /** What was chosen in the menu is being carried out: it stays where it is (see #held). */
  #busy = false;
  /** Hidden while its field is out of sight. */
  #anchorHidden = false;
  /** Focus asked for while hidden: a hidden frame can't take it, so it's given once the menu shows. */
  #focusWhenShown = false;
  /** Whether the menu sits above its field. */
  #above = false;
  /** Where the menu was last placed, and for what height, which it keeps while it's held (see #held). */
  #spot: { left: number; width: number; edge: number; above: boolean; wanted: number } | undefined;
  /** Until when the menu stays where it is, as its field just lost focus (see #held). */
  #holdUntil = 0;
  /** Whether the menu has been back on its field since it was last held for that. */
  #caughtUp = true;
  /** The page's top-layer elements below the menu (see TopLayerBelow). */
  readonly #below = new TopLayerBelow();
  /** Stops watching the page's modal dialog or popover the menu is in, if it's in one. */
  #stopHolderWatch: (() => void) | undefined;
  readonly #watch = new VisibilityWatch(
    // hidden by us (nothing to show yet, its field out of sight), it has yet to appear
    () => (this.#showing ? menuHiddenBy(this.#host, window, this.ours(), this.#below) : "too-soon"),
    undefined,
    undefined,
    // where it is, to the pixel: a menu that moves (one following a jumping field) waits again. Its
    // edge at the field, as its rows are laid out from there: one above its field that grows upwards
    // (a note under the chosen row) hasn't moved
    () => {
      const { left, top, bottom } = this.#host.getBoundingClientRect();
      return `${Math.round(left)},${this.#above ? `above ${Math.round(bottom)}` : Math.round(top)}`;
    },
  );
  /** The pending frame of the loop that keeps the menu on its field (see #follow). */
  #followFrame: number | undefined;
  /** Where the field and viewport were when the menu was last placed. */
  #placedFor = "";
  /** The page's scheme, which the menu's shadow follows too. */
  #scheme: Scheme | undefined;

  /** `ours`: our other top-layer elements, which the visibility check doesn't take for the page's. */
  constructor(private readonly ours: () => readonly Element[] = () => []) {
    this.#host = document.createElement("app-autofill-menu");
    this.#host.setAttribute("popover", "manual");
    this.#shadow = this.#host.attachShadow({ mode: "closed" });
    this.#applyStyle();
  }

  get element(): HTMLElement {
    return this.#host;
  }

  get isOpen(): boolean {
    return this.#session !== undefined;
  }

  /** Whether `session` is the menu shown now. */
  shows(session: MenuSession): boolean {
    return this.#session === session;
  }

  /** On screen: sized, not hidden for having nothing to show, its field in sight. */
  get #showing(): boolean {
    return this.isOpen && this.#sized && !this.#empty && !this.#anchorHidden;
  }

  /**
   * Shows the menu page at `src` under `anchor`'s field, in place of any menu shown before (whose
   * session hears it closed). It stays hidden until its first size.
   */
  open(src: string, scheme: Scheme, anchor: MenuAnchor, session: MenuSession): void {
    const previous = this.#end();
    this.#anchor = anchor;
    this.#session = session;
    this.#scheme = scheme;
    // A new iframe every time: changing only the URL fragment of an existing one would not reload
    // the menu page, which would keep the previous menu's nonce and size.
    this.#frame = createFrame(src, scheme);
    // empty while it moves: a frame taken off the page and put back would load again
    this.#shadow.replaceChildren();
    // re-entering the top layer puts us above anything the page opened before
    const holder = showInTopLayer(this.#host, anchor.spot());
    this.#below.record(document, [this.#host, ...this.ours()]);
    // the dialog or popover holding the field closed: so does the menu (it's no longer drawn)
    this.#stopHolderWatch = holder ? onTopLayerChange(holder, () => this.#lose(session)) : undefined;
    this.#shadow.replaceChildren(this.#frame);
    if (previous && previous !== session) previous.closed();
    this.position();
    this.#watch.start();
    this.#follow();
  }

  /**
   * Re-places the menu whenever its field moves without a scroll or resize: a dialog sliding or
   * fading in, an error message pushing the form down, a step of the form animating away, the
   * iframe holding the field moving with the page.
   */
  #follow(): void {
    if (this.#followFrame !== undefined) cancelAnimationFrame(this.#followFrame);
    const tick = () => {
      if (!this.isOpen) {
        this.#followFrame = undefined;
        return;
      }
      if (this.#placement() !== this.#placedFor) this.position();
      if (!this.#held()) this.#caughtUp = true;
      this.#followFrame = requestAnimationFrame(tick);
    };
    this.#followFrame = requestAnimationFrame(tick);
  }

  #placement(box = this.#anchor?.box()): string {
    return box
      ? `${box.left},${box.top},${box.width},${box.height},${box.hidden},${window.innerWidth},${window.innerHeight}`
      : "";
  }

  /**
   * Whether a choice made in the menu may be acted on: it is genuinely visible now and has been
   * for a while, so the user saw what they clicked (see VisibilityWatch).
   */
  isTrustworthy(): boolean {
    return this.doubt() === undefined;
  }

  /** Why a choice made in the menu may not be acted on (see isTrustworthy), for a report; undefined if it may. */
  doubt(): HiddenReason | undefined {
    return this.#watch.doubt(STEADY_MS);
  }

  /**
   * The menu page's height. 0 hides the menu, keeping it open so it can show again. `busy`: it's
   * carrying out a choice, so it stays where it is until it's done (see #held).
   */
  resize(height: number, busy = false): void {
    if (!this.isOpen) return;
    this.#sized = true;
    this.#busy = busy;
    this.#empty = height === 0;
    if (!this.#empty) this.#height = Math.max(24, Math.min(MAX_HEIGHT, Math.ceil(height)));
    this.position();
  }

  /**
   * Places the menu under the field, or above it when there is more room there. A menu too tall for
   * either side is cut down to the room there is, and its list scrolls: past the window's edge its
   * last items would be out of reach, and a menu partly out of sight fills nothing (see
   * isMenuGenuinelyVisible).
   */
  position(): void {
    const session = this.#session;
    if (!session) return;
    const box = this.#anchor?.box();
    if (!box) {
      this.#lose(session);
      return;
    }
    this.#anchorHidden = box.hidden ?? false;
    // Held, it stays where it is. Its field's place isn't noted, so it catches up afterwards. One
    // that grew past the room there (the logins, after unlocking in it) is placed anew, but not while
    // it carries out a choice: that would move it just as the choice is checked.
    const wanted = this.#height;
    const spot = this.#held() ? this.#spot : undefined;
    const kept = spot && (this.#busy || spot.wanted === wanted || wanted <= roomAt(spot)) ? spot : undefined;
    if (!kept) this.#placedFor = this.#placement(box);
    const width = kept?.width ?? Math.min(Math.max(box.width, WIDTH), window.innerWidth - 2 * GAP);
    const left = kept?.left ?? Math.min(Math.max(GAP, box.left), window.innerWidth - width - GAP);
    const under = { edge: box.top + box.height + GAP, above: false };
    const over = { edge: box.top - GAP, above: true };
    const { edge, above: isAbove } = kept ?? (wanted > roomAt(under) && roomAt(over) > roomAt(under) ? over : under);
    const height = Math.min(wanted, Math.max(MIN_HEIGHT, roomAt({ edge, above: isAbove })));
    // above its field, it keeps its bottom edge there as its height changes
    const top = isAbove ? edge - height : edge;
    // (busy, it may be cut short here: the next height, once it's done, places it anew)
    this.#spot = { left, width, edge, above: isAbove, wanted: kept && this.#busy ? kept.wanted : wanted };
    this.#applyStyle({
      left: `${left}px`,
      top: `${top}px`,
      width: `${width}px`,
      height: `${height}px`,
      visibility: this.#showing ? "visible" : "hidden",
    });
    if (isAbove !== this.#above) {
      this.#above = isAbove;
      session.placed(isAbove);
    }
    if (this.#focusWhenShown && this.#showing) this.focus();
  }

  /**
   * Whether the menu stays where it is: the user is in it, its field just lost focus, maybe to a
   * click in it, or a choice made in it is being carried out (a password can take a while). Pages
   * answer that by moving or resizing the field (an error pushes it down, Google's sign-in grows a
   * pixel), and some take the focus back at once. A menu following its field would move just as the
   * choice is checked, and one that just moved isn't trusted yet (see VisibilityWatch). Nor can a
   * page move the menu under the pointer meanwhile.
   */
  #held(): boolean {
    return this.#busy || this.#host.ownerDocument.activeElement === this.#host || performance.now() < this.#holdUntil;
  }

  /**
   * The menu's field is losing focus: the menu stays where it is for a moment (see #held), which is
   * where the user saw it. It isn't placed again first: the field has lost its :focus style by now,
   * and one that's taller with it has moved the menu's place already.
   */
  fieldLeft(): void {
    // a page can make its field lose focus over and over: the menu catches up in between
    if (performance.now() < this.#holdUntil || !this.#caughtUp) return;
    this.#caughtUp = false;
    this.#holdUntil = performance.now() + HOLD_MS;
  }

  /** Moves focus into the menu, now or once it shows. */
  focus(): void {
    this.#focusWhenShown = !this.#showing;
    if (!this.#focusWhenShown) this.#frame?.focus();
  }

  /** Closes the menu `session` is for, if it's still the one shown (the session isn't told). */
  close(session: MenuSession): void {
    if (this.#session === session) this.#end();
  }

  /** Closes `session`'s menu by itself, and tells the session. */
  #lose(session: MenuSession): void {
    if (this.#session !== session) return;
    this.#end();
    session.closed();
  }

  /** Takes the menu off the page; returns the session it was for. */
  #end(): MenuSession | undefined {
    const session = this.#session;
    this.#watch.stop();
    this.#below.clear();
    this.#stopHolderWatch?.();
    this.#stopHolderWatch = undefined;
    if (this.#followFrame !== undefined) cancelAnimationFrame(this.#followFrame);
    this.#followFrame = undefined;
    this.#session = undefined;
    this.#anchor = undefined;
    this.#height = 48;
    this.#sized = false;
    this.#empty = false;
    this.#busy = false;
    this.#anchorHidden = false;
    this.#focusWhenShown = false;
    this.#above = false;
    this.#spot = undefined;
    this.#holdUntil = 0;
    this.#caughtUp = true;
    if (this.#host.matches(":popover-open")) this.#host.hidePopover();
    this.#frame = undefined;
    this.#shadow.replaceChildren();
    this.#host.remove();
    return session;
  }

  #applyStyle(extra: Record<string, string> = {}): void {
    const scheme = this.#scheme ? { "color-scheme": this.#scheme } : {};
    for (const [key, value] of Object.entries({ ...HOST_STYLE, ...scheme, ...extra })) {
      this.#host.style.setProperty(key, value, "important");
    }
  }
}
