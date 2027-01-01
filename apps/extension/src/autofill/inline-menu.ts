// The inline menu of one frame's fields: which field it's open on, its nonce, what its page has
// drawn. What fills and what the menu page is told is decided here, in the field's own frame.
//
// Where it's drawn depends on the frame. The page itself (the top frame) draws it in its own
// document (MenuHost). A frame inside the page can't: a popover can't draw past its iframe's
// edges, so a short sign-in frame (Schwab's is 65px tall) would cut the menu off. Its menu is drawn
// by the page's content script instead, over the iframe (HostedMenus, hosted-menus.ts), while this
// frame keeps the field, the nonce and the fill. Only where the field is crosses over, and what
// to draw; never what the menu shows. Should the page not draw it (no content script there yet),
// the frame draws it itself, as before.

import { type FieldBox, type MenuHostEvent, type MenuHostOp, send } from "../messages.ts";
import type { HiddenReason } from "../report/types.ts";
import { focusWithoutBrowserLists } from "./browser-lists.ts";
import { fieldParts } from "./field-frame.ts";
import type { FieldKind } from "./fields.ts";
import type { MenuHost, MenuSession } from "./menu-host.ts";
import { pageScheme, type Scheme } from "./page-scheme.ts";
import { topLayerSpotFor } from "./top-layer.ts";

/** "generated": the field holds a password we generated and filled in (and saved, unless "-unsaved"). */
export type MenuMode =
  | "logins"
  | "generate"
  | "generated"
  | "generated-unsaved"
  | "email"
  | "codes"
  | "cards"
  | "locked"
  | "setup";

/** How long a menu that refused a choice, as it had just moved, refuses the next: longer than a double click. */
const RETRY_MS = 500;

/** What a frame posts to the page to say which iframe it is (see HostedMenus). */
export const FRAME_TOKEN_KEY = "betterPasswordsMenuFrame";

/** A random token, as 32 hex digits. */
export function randomToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The box of `element`, as plain numbers. */
function boxOf(element: Element): FieldBox {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { left, top, width, height };
}

export class InlineMenu {
  #anchor: HTMLInputElement | undefined;
  /** What draws the anchor's field (see field-frame.ts): the menu goes under that box. */
  #anchorFrame: HTMLElement | undefined;
  #nonce: string | undefined;
  #src = "";
  #scheme: Scheme = "light";
  /** The menu page's last reported height; 0 while it has nothing to show. */
  #height = 0;
  /** Whether the menu page has drawn (reported its first size). */
  #rendered = false;
  /** Whether the menu sits above its field. */
  #above = false;
  /** What the menu page was last told of that (see onPlacement); it can't hear before it has drawn. */
  #toldAbove: boolean | undefined;
  /** Drawn here (by `host`), or by the page (see HostedMenus). */
  #drawnBy: "here" | "page" = "here";
  /** The menu `host` draws for us, while it's drawn here. */
  #session: MenuSession | undefined;
  /** The pending frame of the loop that tells the page where the field is (see #follow). */
  #followFrame: number | undefined;
  /** Where the page was last told the field is. */
  #sentField = "";
  /** When a choice was last refused because the menu had just moved (see choiceDoubt). */
  #refusedAt = Number.NEGATIVE_INFINITY;

  /**
   * `host` draws the menu in this document. `onPlacement` tells the menu page when it moves above
   * its field, or back under it. `inFrame`: this is a frame inside the page, whose menus the page draws.
   */
  constructor(
    private readonly menuUrl: string,
    private readonly host: MenuHost,
    private readonly onPlacement: (above: boolean) => void = () => {},
    private readonly inFrame = window !== window.top,
    /** An open menu closed, or makes way for another. */
    private readonly onClosed: () => void = () => {},
  ) {}

  get anchor(): HTMLInputElement | undefined {
    return this.#nonce ? this.#anchor : undefined;
  }

  /** The open menu's nonce, which the menu page checks on messages sent straight to it. */
  get nonce(): string | undefined {
    return this.#nonce;
  }

  /** Our element in this document; focus moving into it is focus moving into the menu. */
  get element(): HTMLElement {
    return this.host.element;
  }

  isCurrent(nonce: unknown): boolean {
    return typeof nonce === "string" && nonce.length > 0 && nonce === this.#nonce;
  }

  get isOpen(): boolean {
    return this.#nonce !== undefined;
  }

  /** Whether the menu sits above its field (then ↑ leads into it, not ↓). */
  get isAbove(): boolean {
    return this.#above;
  }

  /** Open, and its page has drawn (sent its first size): from then on it hears messages. */
  get hasRendered(): boolean {
    return this.isOpen && this.#rendered;
  }

  /** Open and drawn: not waiting for its first size, nor hidden for having nothing to show. */
  get isShowing(): boolean {
    return this.isOpen && this.#rendered && this.#height > 0;
  }

  /**
   * `nonce` comes from the background, which accepts requests from this menu only with it.
   * `orGenerate`: with no saved logins, suggest a strong password instead (a field that may be a sign-up's).
   * `weaker`: the password in "generated" modes is weaker than usual, held back by the site's rules.
   * `logins`: an email field that may sign in lists the site's saved logins too.
   * `passkeys`: the browser's passkey list is hidden on the field, so the menu offers to show it.
   * `quiet`: opened on focus alone (autofocus, Tab), not a click: with nothing saved for the site,
   * the menu stays hidden until the user clicks the field or presses ↓.
   * `browserFilled`: the browser's own password manager filled the form, so the menu offers to turn
   * it off (see browser-fill.ts).
   */
  open(
    anchor: HTMLInputElement,
    mode: MenuMode,
    kind: FieldKind,
    nonce: string,
    {
      orGenerate = false,
      weaker = false,
      logins = false,
      passkeys = false,
      quiet = false,
      browserFilled = false,
    }: {
      orGenerate?: boolean;
      weaker?: boolean;
      logins?: boolean;
      passkeys?: boolean;
      quiet?: boolean;
      browserFilled?: boolean;
    } = {},
  ): void {
    if (this.#drawnBy === "page") this.#tellPage({ op: "close" });
    this.#reset();
    this.#anchor = anchor;
    this.#anchorFrame = fieldParts(anchor).frame;
    this.#nonce = nonce;
    // The nonce ties requests to this menu; a copy of menu.html framed by the page itself has none.
    // "password": the menu is on a password field, e.g. the step after the username in a multi-step sign-in
    const field = anchor.type === "password" ? "password" : "username";
    // the menu matches the page under it, not the system (see page-scheme.ts)
    this.#scheme = pageScheme(anchor);
    const params = new URLSearchParams({ nonce, mode, kind, field, scheme: this.#scheme });
    if (orGenerate) params.set("orGenerate", "1");
    if (weaker) params.set("weaker", "1");
    if (logins) params.set("logins", "1");
    if (passkeys) params.set("passkeys", "1");
    if (quiet) params.set("quiet", "1");
    if (browserFilled) params.set("browserFilled", "1");
    this.#src = `${this.menuUrl}#${params}`;
    if (this.inFrame) this.#openInPage(nonce);
    else this.#openHere();
  }

  /** Has `host` draw the menu here, under the field. */
  #openHere(): void {
    const anchor = this.#anchor;
    if (!anchor) return;
    this.#drawnBy = "here";
    const session: MenuSession = {
      placed: (above) => {
        if (this.#session === session) this.#placed(above);
      },
      closed: () => {
        if (this.#session === session) this.#reset();
      },
    };
    this.#session = session;
    const anchorFrame = this.#anchorFrame;
    this.host.open(
      this.#src,
      this.#scheme,
      {
        box: () => {
          if (!anchor.isConnected) return undefined;
          return boxOf(anchorFrame?.isConnected ? anchorFrame : anchor);
        },
        spot: () => topLayerSpotFor(anchor),
      },
      session,
    );
    // a menu the page wouldn't draw has drawn already: its size stands
    if (this.#rendered) this.host.resize(this.#height);
  }

  /**
   * Asks the page to draw the menu over this frame. The token posted to it says which of its
   * iframes this is; the request, which says what to draw, goes through the background.
   */
  #openInPage(nonce: string): void {
    this.#drawnBy = "page";
    const token = randomToken();
    try {
      window.top?.postMessage({ [FRAME_TOKEN_KEY]: token }, "*");
    } catch {
      // no page to tell: it can't draw the menu either, which the answer below says
    }
    const { field, view } = this.#where();
    this.#sentField = JSON.stringify([field, view]);
    const op: MenuHostOp = { op: "open", src: this.#src, scheme: this.#scheme, token, field, view };
    const fallBack = () => {
      if (this.#nonce !== nonce || this.#drawnBy !== "page") return;
      this.#stopFollowing();
      this.#openHere();
    };
    send({ type: "menu-host", nonce, op }).then((shown) => {
      if (shown !== true) fallBack();
    }, fallBack);
    this.#follow();
  }

  /** The field's box, and the size of this frame's viewport. */
  #where(): { field: FieldBox; view: { width: number; height: number } } {
    const anchor = this.#anchor;
    const frame = this.#anchorFrame?.isConnected ? this.#anchorFrame : anchor;
    return {
      field: frame ? boxOf(frame) : { left: 0, top: 0, width: 0, height: 0 },
      view: { width: window.innerWidth, height: window.innerHeight },
    };
  }

  /** `field` is losing focus: if it's the menu's, whoever draws the menu keeps it in place (see MenuHost). */
  fieldLeft(field: EventTarget | null): void {
    if (!this.isOpen || field !== this.#anchor) return;
    if (this.#drawnBy === "page") this.#tellPage({ op: "field-left" });
    else if (this.#session && this.host.shows(this.#session)) this.host.fieldLeft();
  }

  /** Tells the page where the field is whenever it moves, as long as the page draws the menu. */
  #follow(): void {
    this.#stopFollowing();
    const tick = () => {
      this.#followFrame = undefined;
      if (!this.isOpen || this.#drawnBy !== "page") return;
      this.position();
      if (this.isOpen) this.#followFrame = requestAnimationFrame(tick);
    };
    this.#followFrame = requestAnimationFrame(tick);
  }

  #stopFollowing(): void {
    if (this.#followFrame !== undefined) cancelAnimationFrame(this.#followFrame);
    this.#followFrame = undefined;
  }

  /** Sends the page `op` about the open menu, when the page draws it. */
  #ask(op: MenuHostOp): Promise<boolean | HiddenReason | null> {
    const nonce = this.#nonce;
    if (!nonce || this.#drawnBy !== "page") return Promise.resolve(null);
    return send({ type: "menu-host", nonce, op }).catch(() => null);
  }

  #tellPage(op: MenuHostOp): void {
    void this.#ask(op);
  }

  /** The menu moved above its field, or back under it. */
  #placed(above: boolean): void {
    this.#above = above;
    this.#tellPlacement();
  }

  /** Tells the menu page where it sits, once it has drawn and can hear it. */
  #tellPlacement(): void {
    if (!this.#rendered || this.#above === (this.#toldAbove ?? false)) return;
    this.#toldAbove = this.#above;
    this.onPlacement(this.#above);
  }

  /** What the page did with the menu it draws for this frame. */
  hostEvent(nonce: string, event: MenuHostEvent): void {
    if (!this.isCurrent(nonce) || this.#drawnBy !== "page") return;
    if (event.event === "placed") this.#placed(event.above);
    else this.#reset();
  }

  /**
   * Whether a choice made in the menu may be acted on: it is genuinely visible now and has been
   * for a while, so the user saw what they clicked (see VisibilityWatch). Asked of whoever draws it.
   */
  async isTrustworthy(): Promise<boolean> {
    return (await this.doubt()) === undefined;
  }

  /** Why a choice made in the menu may not be acted on, for a report of the page; undefined if it may. */
  async doubt(): Promise<HiddenReason | undefined> {
    if (!this.isOpen) return "menu-gone";
    if (this.#drawnBy === "page") {
      const answer = await this.#ask({ op: "trustworthy" });
      // (only its plain yes counts)
      if (answer === true) return undefined;
      return typeof answer === "string" ? answer : "menu-gone";
    }
    if (this.#session === undefined || !this.host.shows(this.#session)) return "menu-gone";
    return this.host.doubt();
  }

  /**
   * The same, of a choice just made. One refused only because the menu had just moved leaves it open
   * to choose again, but not at once: a page that moves the menu under the pointer and asks for a
   * double click would have its second click count.
   */
  async choiceDoubt(): Promise<HiddenReason | undefined> {
    const refusedAt = this.#refusedAt;
    const why = (await this.doubt()) ?? (performance.now() - refusedAt < RETRY_MS ? "too-soon" : undefined);
    if (why === "too-soon") this.#refusedAt = performance.now();
    return why;
  }

  /** A height of 0 hides the menu, keeping it open so it can show again. `busy`: see MenuHost.resize. */
  resize(height: number, busy = false): void {
    if (!this.isOpen) return;
    this.#rendered = true;
    this.#height = height;
    if (this.#drawnBy === "page") this.#tellPage({ op: "size", height, busy });
    else if (this.#session && this.host.shows(this.#session)) this.host.resize(height, busy);
    this.#tellPlacement();
  }

  /** Places the menu on its field again (after a scroll or resize). */
  position(): void {
    if (!this.isOpen) return;
    if (this.#drawnBy === "here") {
      if (this.#session && this.host.shows(this.#session)) this.host.position();
      return;
    }
    if (!this.#anchor?.isConnected) {
      this.close();
      return;
    }
    const { field, view } = this.#where();
    const where = JSON.stringify([field, view]);
    if (where === this.#sentField) return;
    this.#sentField = where;
    this.#tellPage({ op: "field", field, view });
  }

  /** Moves focus into the menu, now or once it shows. */
  focusMenu(): void {
    if (this.#drawnBy === "page") this.#tellPage({ op: "focus" });
    else if (this.#session && this.host.shows(this.#session)) this.host.focus();
  }

  /**
   * Moves focus from the menu back to its field. Drawn by the page, the menu's frame isn't inside
   * this one, and a frame may not take focus from another without the user's click: the page
   * gives it back to this frame first.
   */
  async focusField(): Promise<void> {
    const anchor = this.anchor;
    if (this.#drawnBy === "page") await this.#ask({ op: "return-focus" });
    if (anchor) focusWithoutBrowserLists(anchor);
  }

  /**
   * Focus left this frame. A menu drawn here closes if focus went to the page around the frame (a
   * frame on another host of the site can't tell, so it stays). Drawn by the page, the page knows
   * where focus went, once it has settled.
   */
  frameBlurred(): void {
    if (!this.isOpen) return;
    if (this.#drawnBy === "page") {
      setTimeout(() => this.#tellPage({ op: "frame-blur" }));
      return;
    }
    if (document.activeElement !== this.host.element && focusInPage()) this.close();
  }

  close(): void {
    if (this.#drawnBy === "page") this.#tellPage({ op: "close" });
    else if (this.#session) this.host.close(this.#session);
    this.#reset();
  }

  /** Forgets the menu (whoever draws it has closed it, or is about to). */
  #reset(): void {
    if (this.isOpen) this.onClosed();
    this.#stopFollowing();
    this.#session = undefined;
    this.#nonce = undefined;
    this.#anchor = undefined;
    this.#anchorFrame = undefined;
    this.#height = 0;
    this.#rendered = false;
    this.#above = false;
    this.#toldAbove = undefined;
    this.#drawnBy = "here";
    this.#sentField = "";
    this.#refusedAt = Number.NEGATIVE_INFINITY;
  }
}

/** Whether focus is somewhere in the page; a frame on another host of the site can't say. */
function focusInPage(): boolean {
  try {
    return window.top?.document.hasFocus() ?? false;
  } catch {
    return false;
  }
}
