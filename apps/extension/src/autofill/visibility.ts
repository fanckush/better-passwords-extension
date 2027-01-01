// Clickjacking guard for the inline menu. A hostile page can't read or click inside our iframe, but
// it can try to hide it (transparency, filters, overlays) while tricking the user into clicking it.
// Before filling, the content script checks that the menu is really there and really visible.

import type { HiddenReason } from "../report/types.ts";

const MIN_OPACITY = 0.99;

/**
 * Properties that hide an element's content while it still takes clicks. Masks matter most: they
 * hide the menu completely, and Chromium's IntersectionObserver v2 doesn't treat them as hiding it
 * (DOM-based extension clickjacking, Tóth 2025, with mask instead of opacity).
 */
const HIDING_IMAGES = ["mask-image", "-webkit-mask-image", "-webkit-mask-box-image-source", "mask-border-source"];

function styleHidesContent(style: CSSStyleDeclaration): boolean {
  const opacity = Number.parseFloat(style.opacity);
  const set = (property: string) => !["", "none"].includes(style.getPropertyValue(property));
  return (
    style.display === "none" ||
    style.visibility === "hidden" ||
    style.visibility === "collapse" ||
    style.getPropertyValue("content-visibility") === "hidden" ||
    opacity < MIN_OPACITY ||
    (style.filter !== "" && style.filter !== "none") ||
    (style.clipPath !== "" && style.clipPath !== "none") ||
    (style.mixBlendMode !== "" && style.mixBlendMode !== "normal") ||
    HIDING_IMAGES.some(set)
  );
}

/** What puts an element in the top layer, where it may cover the menu. */
const TOP_LAYER = ":popover-open, :modal, :fullscreen";

/**
 * The page's top-layer elements that are below the menu: those open when it last entered the top
 * layer (it goes in above them), and that haven't left the top layer since. To get above the menu,
 * one would have to leave and come back, and then it's no longer below.
 *
 * A sign-in in a modal dialog needs this: the menu goes inside the dialog (see top-layer.ts), and
 * the dialog stays open under it the whole time. So do pages that keep an empty popover open.
 */
export class TopLayerBelow {
  readonly #below = new Set<Element>();
  #stop: AbortController | undefined;

  /** Right after the menu entered the top layer: what's open now, other than `ours`, is below it. */
  record(doc: Document, ours: readonly Element[]): void {
    this.clear();
    for (const el of doc.querySelectorAll(TOP_LAYER)) if (!ours.includes(el)) this.#below.add(el);
    if (this.#below.size === 0) return;
    this.#stop = new AbortController();
    // beforetoggle comes synchronously as an element leaves, and as it comes back (after being
    // taken off the page and put back, which sends nothing); a dialog in older browsers sends only
    // close, and fullscreen only fullscreenchange
    const left = (event: Event) => {
      if (event.target instanceof Element) this.#below.delete(event.target);
    };
    const options = { capture: true, signal: this.#stop.signal };
    const view = doc.defaultView;
    for (const type of ["beforetoggle", "close"]) view?.addEventListener(type, left, options);
    doc.addEventListener("fullscreenchange", left, options);
  }

  /** Whether `el` is one of the page's elements below the menu. */
  has(el: Element): boolean {
    if (!this.#below.has(el)) return false;
    // one that left without our hearing of it (taken off the page, say) is no longer below
    if (el.isConnected && el.matches(TOP_LAYER)) return true;
    this.#below.delete(el);
    return false;
  }

  clear(): void {
    this.#stop?.abort();
    this.#stop = undefined;
    this.#below.clear();
  }
}

/**
 * What hides `host`, or undefined if it's open, fully opaque all the way up, and topmost across its
 * whole area. The reason is for a report of the page (docs/reports.md), never for the page. `ours`: other top-layer elements of ours (the passkey icon in a field), which don't count as the page's.
 * `below`: the page's top-layer elements known to be below the menu, which can't cover it.
 */
export function menuHiddenBy(
  host: HTMLElement,
  view: Window = window,
  ours: readonly Element[] = [],
  below?: TopLayerBelow,
): HiddenReason | undefined {
  if (!host.isConnected || !host.matches(":popover-open")) return "menu-gone";

  for (let el: Element | null = host; el; el = el.parentElement) {
    if (styleHidesContent(view.getComputedStyle(el))) return "style";
  }

  const rect = host.getBoundingClientRect();
  if (rect.width < 20 || rect.height < 20) return "size";
  if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= view.innerWidth || rect.top >= view.innerHeight) {
    return "off-screen";
  }

  // The menu lives in the top layer, so normal page content can't cover it. Anything else the page
  // put in the top layer after us could, so refuse while any other popover, modal or fullscreen
  // element is open (a fullscreen element with pointer-events: none would cover it unseen), unless
  // it's known to be below the menu.
  const others = view.document.querySelectorAll(TOP_LAYER);
  if (Array.from(others).some((el) => el !== host && !ours.includes(el) && !below?.has(el))) {
    return "top-layer";
  }

  // Hit-test the corners and centre. This catches covering elements that take clicks; overlays
  // with pointer-events: none are invisible to hit-testing, which is why the menu page also tracks
  // its own visibility with IntersectionObserver v2 where the browser supports it.
  const inset = 6;
  const points: [number, number][] = [
    [rect.left + rect.width / 2, rect.top + rect.height / 2],
    [rect.left + inset, rect.top + inset],
    [rect.right - inset, rect.top + inset],
    [rect.left + inset, rect.bottom - inset],
    [rect.right - inset, rect.bottom - inset],
  ];
  return points.every(([x, y]) => view.document.elementsFromPoint(x, y)[0] === host) ? undefined : "covered";
}

/** True if nothing hides `host` (see menuHiddenBy). */
export function isMenuGenuinelyVisible(...menu: Parameters<typeof menuHiddenBy>): boolean {
  return menuHiddenBy(...menu) === undefined;
}

/**
 * Remembers since when the menu has been genuinely visible, checking every frame while it's open.
 * A page can't see a click inside our frame, but it notices one right after (focus moves to the
 * frame) and could make a hidden menu visible again before the fill is checked. Requiring the
 * menu to have stayed visible for a while beforehand defeats that: a menu hidden until the click
 * never qualifies. Chromium's IntersectionObserver v2 does the same inside the menu page; this
 * covers browsers without it (Firefox).
 *
 * A move starts the wait again too: a page can move the field around so that the menu, which
 * follows it, jumps under the pointer and catches a click meant for something else (mouse-following).
 */
export class VisibilityWatch {
  #visibleSince: number | undefined;
  /** What last hid it, and when. */
  #hidden: { by: HiddenReason; at: number } | undefined;
  #where: string | undefined;
  #running = false;

  constructor(
    private readonly hiddenBy: () => HiddenReason | undefined,
    private readonly now: () => number = () => performance.now(),
    private readonly nextFrame: (callback: () => void) => void = (callback) => requestAnimationFrame(callback),
    /** Where the menu is on screen, in any form that changes when it moves. */
    private readonly where: () => string = () => "",
  ) {}

  start(): void {
    this.#visibleSince = undefined;
    this.#hidden = undefined;
    this.#where = undefined;
    if (this.#running) return;
    this.#running = true;
    const tick = () => {
      if (!this.#running) return;
      this.#sample();
      this.nextFrame(tick);
    };
    this.nextFrame(tick);
  }

  stop(): void {
    this.#running = false;
    this.#visibleSince = undefined;
  }

  /** Visible now, and without a break for at least the last `ms`. */
  steadilyVisible(ms: number): boolean {
    return this.doubt(ms) === undefined;
  }

  /**
   * Why the menu isn't steadily visible (see above); undefined if it is. One hidden a moment ago says
   * what hid it: "too-soon" is only for one that just appeared or moved.
   */
  doubt(ms: number): HiddenReason | undefined {
    if (!this.#running) return "menu-gone";
    this.#sample();
    const now = this.now();
    if (this.#visibleSince !== undefined && now - this.#visibleSince >= ms) return undefined;
    return this.#hidden && now - this.#hidden.at < ms ? this.#hidden.by : "too-soon";
  }

  #sample(): void {
    const where = this.where();
    const moved = this.#where !== undefined && where !== this.#where;
    this.#where = where;
    const by = this.hiddenBy();
    if (by) {
      this.#hidden = { by, at: this.now() };
      this.#visibleSince = undefined;
    } else if (moved) this.#visibleSince = this.now();
    else this.#visibleSince ??= this.now();
  }
}
