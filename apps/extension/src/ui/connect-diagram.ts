// How Better Passwords reaches Apple Passwords, as a short story for the setup step before the Mac
// app or the command: the browser and Passwords can't reach each other at first (a dot stops at a
// gap in the line). Then the app (or the command) drops a small file into the gap, which becomes the
// missing piece of the line, and the line lights up from it. The app adds that one piece and touches
// neither side; from then on the dot goes all the way without it.

import "./connect-diagram.css";
import type { Platform } from "../platform.ts";
import { h } from "./h.ts";

const SVG_NS = "http://www.w3.org/2000/svg";

/** An SVG from fixed markup of this file's own (never page or user content). */
function glyph(markup: string): SVGSVGElement {
  const el = document.createElementNS(SVG_NS, "svg");
  el.setAttribute("viewBox", "0 0 24 24");
  el.setAttribute("aria-hidden", "true");
  el.innerHTML = markup;
  return el;
}

/** A browser: a globe. */
const GLOBE =
  '<g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">' +
  '<circle cx="12" cy="12" r="8.25"/><ellipse cx="12" cy="12" rx="3.6" ry="8.25"/>' +
  '<path d="M4.2 9.25h15.6M4.2 14.75h15.6"/></g>';

/** Where the dot first stops: not connected. */
const CROSS = '<path d="M8.5 8.5l7 7M15.5 8.5l-7 7" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>';

/** The file the app drops into the gap: a page with a folded corner. */
const FILE =
  '<path d="M7 3.25h6.4L18 7.85V19.5a1.25 1.25 0 0 1-1.25 1.25h-9.5A1.25 1.25 0 0 1 6 19.5v-15A1.25 1.25 0 0 1 7.25 3.25Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>' +
  '<path d="M13.25 3.5v4.6h4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>';

/** A command line, for Windows' setup command. */
const PROMPT =
  '<path d="M6.5 8.5 10 12l-3.5 3.5M12 15.5h5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>';

export function connectDiagram(os: Platform): HTMLElement {
  const helper =
    os === "windows"
      ? h("span", { class: "connect-helper-tile connect-prompt" }, glyph(PROMPT))
      : h("img", { class: "connect-helper-tile", src: "/icon/96.png", alt: "" });

  return h(
    "div",
    { class: "connect", attrs: { "aria-hidden": "true" } },
    h(
      "div",
      { class: "connect-stage" },
      h("span", { class: "connect-wire connect-wire-broken" }),
      h("span", { class: "connect-wire connect-wire-live connect-wire-left" }),
      h("span", { class: "connect-wire connect-wire-live connect-wire-right" }),
      h("span", { class: "connect-piece" }),
      h("span", { class: "connect-dot connect-dot-fail" }),
      h("span", { class: "connect-cross" }, glyph(CROSS)),
      h("span", { class: "connect-dot connect-dot-live" }),
      h("span", { class: "connect-node connect-browser" }, glyph(GLOBE)),
      h("img", { class: "connect-node connect-passwords", src: "/passwords.png", alt: "" }),
      h("span", { class: "connect-file" }, glyph(FILE)),
      h(
        "span",
        { class: "connect-helper" },
        helper,
        h("span", { class: "connect-helper-label", textContent: os === "windows" ? "Setup command" : "Mac app" }),
      ),
    ),
    h(
      "div",
      { class: "connect-labels" },
      h("span", { textContent: "Your browser" }),
      h("span", { textContent: "Passwords" }),
    ),
  );
}
