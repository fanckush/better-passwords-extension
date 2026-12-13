// The hint's bubble in Apple's sign-in form: our icon and a line, under what it's about. It only
// says something: it takes no clicks, and it goes where the form has nothing, or doesn't show. Like
// our other elements on pages, in the top layer, in a closed shadow root, styled inline.

import appIcon from "@/assets/icon.svg?raw";

export interface BubblePlace {
  /** What it's under, in the frame. */
  at: DOMRect;
  /** At that element's far end, for a field with something under its start; else at its start. */
  end: boolean;
  text: string;
}

const MAX_WIDTH = 270;
const ARROW = 7;

const STYLE = `
  :host { all: initial; }
  .bubble {
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 8px;
    width: max-content;
    max-width: ${MAX_WIDTH}px;
    padding: 8px 12px 8px 8px;
    border-radius: 10px;
    background: #fff;
    color: #1d1d1f;
    font: 13px/1.35 -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
    box-shadow: 0 0 0 1px rgb(0 0 0 / 10%), 0 6px 20px rgb(0 0 0 / 18%);
  }
  .bubble:dir(rtl) { padding: 8px 8px 8px 12px; }
  .arrow {
    position: absolute;
    top: -${ARROW - 1}px;
    width: ${ARROW * 2}px;
    height: ${ARROW}px;
    background: #fff;
    clip-path: polygon(50% 0, 100% 100%, 0 100%);
    filter: drop-shadow(0 -1px 0 rgb(0 0 0 / 12%));
  }
  svg { flex: none; width: 22px; height: 22px; }
`;

export class HintBubble {
  readonly #host = document.createElement("better-passwords-hint");
  readonly #text = document.createElement("span");
  readonly #arrow = document.createElement("div");

  constructor() {
    this.#host.setAttribute("popover", "manual");
    this.#host.setAttribute("role", "status");
    const shadow = this.#host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = STYLE;
    const bubble = document.createElement("div");
    bubble.className = "bubble";
    const svg = new DOMParser().parseFromString(appIcon, "image/svg+xml").documentElement;
    svg.setAttribute("aria-hidden", "true");
    this.#arrow.className = "arrow";
    // in the browser's language, which the form's may not be
    this.#text.dir = "auto";
    bubble.append(document.importNode(svg, true), this.#text);
    shadow.append(style, this.#arrow, bubble);
  }

  show({ at, end, text }: BubblePlace): void {
    if (this.#text.textContent !== text) this.#text.textContent = text;
    if (!this.#host.isConnected) document.documentElement.append(this.#host);
    if (!this.#host.matches(":popover-open")) this.#host.showPopover();
    const rtl = getComputedStyle(document.documentElement).direction === "rtl";
    this.#apply({ direction: rtl ? "rtl" : "ltr" });
    const { width, height } = this.#host.getBoundingClientRect();
    const top = at.bottom + ARROW + 4;
    const atLeft = end === rtl;
    const left = atLeft ? at.left - (end ? 0 : 4) : at.right - width + (end ? 0 : 4);
    if (top + height > window.innerHeight || left < 0 || left + width > window.innerWidth) {
      this.hide();
      return;
    }
    const pointAt = end ? width / 2 : at.left + at.width / 2 - left;
    this.#arrow.style.left = `${Math.round(pointAt - ARROW)}px`;
    this.#apply({ left: `${Math.round(left)}px`, top: `${Math.round(top)}px`, visibility: "visible" });
  }

  hide(): void {
    if (this.#host.matches(":popover-open")) this.#host.hidePopover();
    this.#host.remove();
  }

  #apply(extra: Record<string, string>): void {
    const style: Record<string, string> = {
      position: "fixed",
      inset: "auto",
      margin: "0",
      padding: "0",
      border: "0",
      background: "transparent",
      overflow: "visible",
      width: "max-content",
      height: "max-content",
      "pointer-events": "none",
      "color-scheme": "light",
      ...extra,
    };
    for (const [key, value] of Object.entries(style)) this.#host.style.setProperty(key, value, "important");
  }
}
