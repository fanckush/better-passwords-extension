// The popup's pages (docs/popup.md): home, and the ones opened over it (settings, an account, a
// report), each sliding in from the side its row points to, and back out. The popup's own size never
// changes: the browser's window follows the page's, which jumps.

import { t } from "../i18n.ts";
import { h } from "./h.ts";
import { CHEVRON_BACK, icon } from "./icons.ts";

/** How long a page takes to slide in or out (as in pages.css). */
const SLIDE_MS = 340;

export const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The browser gives the popup less room than it asks for when its window is low on the screen: the
 * frame gets as short as that, so the bar stays in sight. Once, and only when the size has settled:
 * the popup's window follows the page's size, so a frame that follows it back could only shrink.
 */
export function fitFrame(): void {
  let timer: ReturnType<typeof setTimeout>;
  const settled = () => {
    const root = document.documentElement;
    // under 200px, it's a window that isn't laid out yet
    if (innerHeight < 200 || innerHeight > root.offsetHeight - 4) return;
    root.style.setProperty("--popup-height", `${innerHeight}px`);
    removeEventListener("resize", changed);
  };
  const changed = () => {
    clearTimeout(timer);
    timer = setTimeout(settled, 120);
  };
  addEventListener("resize", changed);
  changed();
}

export interface Page {
  /** Whatever opened it carries this in `data-opens`: focused again once back. */
  id: string;
  /** Its heading, next to Back. A page without one draws its own, and its own way back. */
  title?: string;
  /** The heading is for screen readers: the content starts with what it is (an account). */
  titled?: boolean;
  /** Its content, after `error` if something went wrong. Undefined: it has nothing to show any more. */
  draw(error?: string): Promise<Node[] | undefined> | Node[] | undefined;
  /** Holds something typed or chosen: never drawn again while it's open. */
  keep?: boolean;
}

/** A button back to the page under this one. */
export function backButton(back: () => void): HTMLButtonElement {
  const button = h("button", { class: "page-back", type: "button", ariaLabel: t("back") }, icon(CHEVRON_BACK));
  button.addEventListener("click", back);
  return button;
}

export class Pages {
  /** Home: always there, under the others. */
  readonly home = h("div", { class: "page" });
  #open: { page: Page; element: HTMLElement; scroll: HTMLElement }[] = [];
  /** Counts openings: one overtaken by another (a second click while it loads) opens nothing. */
  #turn = 0;

  /** `uncovered`: home is on screen again. */
  constructor(
    private readonly app: HTMLElement,
    private readonly uncovered: () => void,
  ) {
    app.append(this.home);
  }

  /** Whether a page is open over home. */
  get covered(): boolean {
    return this.#open.length > 0;
  }

  /** Opens `page` over the one on screen, once it's drawn: it slides in complete. */
  async open(page: Page, { slide = true } = {}): Promise<void> {
    const mine = ++this.#turn;
    const content = await page.draw();
    if (!content || mine !== this.#turn) return;
    const scroll = h("div", { class: "scroll" }, ...content);
    const element = h("section", { class: "page ahead", ...(page.title ? { ariaLabel: page.title } : {}) });
    if (page.title) {
      element.append(
        h(
          "header",
          { class: "page-head sub" },
          backButton(() => this.back()),
          h("h1", { class: page.titled ? "visually-hidden" : "", textContent: page.title }),
        ),
      );
    }
    element.append(scroll);
    const under = this.#top;
    this.#open.push({ page, element, scroll });
    this.app.append(element);
    // laid out at the side first, for the slide to start from there
    if (slide) void element.offsetWidth;
    under.classList.add("behind");
    under.inert = true;
    element.classList.remove("ahead");
    if (page.title) element.querySelector<HTMLElement>(".page-back")?.focus({ preventScroll: true });
  }

  /** Back to the page under the one on screen. */
  back(): void {
    this.#turn++;
    const left = this.#open.pop();
    if (!left) return;
    left.element.inert = true;
    left.element.classList.add("ahead");
    if (reducedMotion()) left.element.remove();
    else setTimeout(() => left.element.remove(), SLIDE_MS);
    const now = this.#top;
    now.classList.remove("behind");
    now.inert = false;
    now.querySelector<HTMLElement>(`[data-opens="${CSS.escape(left.page.id)}"]`)?.focus({ preventScroll: true });
    if (this.covered) void this.redraw();
    else this.uncovered();
  }

  /** Straight back to home, whatever is open. */
  close(): void {
    // the ones in between go at once: only the page on screen slides out
    for (const { element } of this.#open.splice(0, this.#open.length - 1)) element.remove();
    this.back();
  }

  /** Draws the page on screen again, in place, with what's true now. */
  async redraw(error?: string): Promise<void> {
    const top = this.#open.at(-1);
    if (!top || (top.page.keep && error === undefined)) return;
    const content = await top.page.draw(error);
    if (this.#open.at(-1) !== top) return;
    if (!content) return this.back();
    const at = top.scroll.scrollTop;
    const focused = top.scroll.contains(document.activeElement) ? focusKey(document.activeElement) : undefined;
    top.scroll.replaceChildren(...content);
    top.scroll.scrollTop = at;
    if (focused) top.scroll.querySelector<HTMLElement>(focused)?.focus({ preventScroll: true });
  }

  get #top(): HTMLElement {
    return this.#open.at(-1)?.element ?? this.home;
  }
}

/** Finds the focused control again after a redraw. */
export function focusKey(element: Element | null): string | undefined {
  const { opens, control } = (element as HTMLElement | null)?.dataset ?? {};
  if (opens) return `[data-opens="${CSS.escape(opens)}"]`;
  return control ? `[data-control="${CSS.escape(control)}"]` : undefined;
}
