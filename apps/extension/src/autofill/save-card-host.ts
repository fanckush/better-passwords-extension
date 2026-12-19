// The save card's frame on the page: like the inline menu's (see menu-host.ts), a top-layer popover
// holding a closed shadow root with our extension iframe, in the top right corner. It asks whether
// to save a login, for password managers that don't ask themselves (see SaveCards). The passkey
// card (passkey.html, see PasskeyCards) is drawn the same way.
// While the page has a modal dialog open, everything outside it is inert, so the card goes inside
// that dialog (see top-layer.ts). It moves again when that changes: the dialog closes or leaves
// the page, or one opens.

import { SAVE_CARD_REFRESH } from "../messages.ts";
import { createFrame, HOST_STYLE } from "./menu-host.ts";
import { pageScheme } from "./page-scheme.ts";
import { showInTopLayer, topLayerSpotForPage } from "./top-layer.ts";

const WIDTH = 340;
const MARGIN = 12;
/** The tallest a card gets: one listing all accounts, which scrolls past four (see save/style.css). */
const MAX_HEIGHT = 460;
/** How often an open card checks whether the page's modal dialog changed. */
const HOLDER_CHECK_MS = 250;

export class SaveCardHost {
  readonly #host: HTMLElement;
  readonly #shadow: ShadowRoot;
  #nonce: string | undefined;
  #frame: HTMLIFrameElement | undefined;
  /** The page's modal dialog the card went into, if one was open. */
  #holder: Element | undefined;
  /** Checks whether the page's modal dialog changed, while the card is open. */
  #holderCheck: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly cardUrl: string,
    tag = "app-save-card",
  ) {
    this.#host = document.createElement(tag);
    this.#host.setAttribute("popover", "manual");
    this.#shadow = this.#host.attachShadow({ mode: "closed" });
  }

  isCurrent(nonce: unknown): boolean {
    return typeof nonce === "string" && nonce.length > 0 && nonce === this.#nonce;
  }

  /**
   * `nonce` comes from the background, which answers the card only with it. Already showing it:
   * nothing to do (the background shows a card again on each page it follows to, see SaveCards).
   */
  open(nonce: string): void {
    if (this.isCurrent(nonce) && this.#host.isConnected) return;
    this.#nonce = nonce;
    this.#place(nonce);
    clearInterval(this.#holderCheck);
    this.#holderCheck = setInterval(() => {
      const holder = topLayerSpotForPage()?.holder;
      if (holder !== this.#holder || !this.#host.isConnected) this.#place(nonce);
    }, HOLDER_CHECK_MS);
  }

  /**
   * Shows the card where it takes clicks, with a new frame (moving one would load it again anyway).
   * The card page asks for the same card again with its nonce.
   */
  #place(nonce: string): void {
    // hidden until the card reports its size, so an empty frame never shows
    this.#style(0);
    this.#shadow.replaceChildren();
    const spot = topLayerSpotForPage();
    // the dialog it's meant to be in, even where it couldn't go in (that won't change by itself)
    this.#holder = spot?.holder;
    showInTopLayer(this.#host, spot);
    const scheme = pageScheme(document.body ?? document.documentElement);
    const params = new URLSearchParams({ nonce, scheme });
    this.#frame = createFrame(`${this.cardUrl}#${params}`, scheme);
    this.#shadow.replaceChildren(this.#frame);
  }

  /**
   * What the card shows changed (an account unlocked, say): its page asks again. Only a nudge, so
   * the page could send one too, to no effect: the card page only trusts what the background says.
   */
  refresh(nonce: string): void {
    if (!this.isCurrent(nonce)) return;
    // no secret in it, so any origin may get it (an extension URL's origin isn't the same in every browser)
    this.#frame?.contentWindow?.postMessage(SAVE_CARD_REFRESH, "*");
  }

  resize(nonce: string, height: number): void {
    if (this.isCurrent(nonce)) this.#style(Math.min(Math.max(height, 40), MAX_HEIGHT));
  }

  close(nonce?: string): void {
    if (nonce !== undefined && !this.isCurrent(nonce)) return;
    this.#nonce = undefined;
    clearInterval(this.#holderCheck);
    this.#holderCheck = undefined;
    this.#holder = undefined;
    this.#shadow.replaceChildren();
    this.#frame = undefined;
    if (this.#host.matches(":popover-open")) this.#host.hidePopover();
    this.#host.remove();
  }

  #style(height: number) {
    const style: Record<string, string> = {
      ...HOST_STYLE,
      top: `${MARGIN}px`,
      right: `${MARGIN}px`,
      width: `${WIDTH}px`,
      "max-width": `calc(100vw - ${2 * MARGIN}px)`,
      height: `${height}px`,
      "max-height": `calc(100vh - ${2 * MARGIN}px)`,
      visibility: height > 0 ? "visible" : "hidden",
    };
    for (const [key, value] of Object.entries(style)) this.#host.style.setProperty(key, value, "important");
  }
}
