// A password field with an eye to show what's typed in it, and hide it again.

import "./reveal.css";
import { t } from "../i18n.ts";
import { h } from "./h.ts";
import { EYE, icon, svgMarkup } from "./icons.ts";

let masks = 0;

/** The eye, crossed out: the password shows, and this hides it. */
function eyeOff(): SVGSVGElement {
  // the line cuts a gap through the eye, so it reads apart from it
  const id = `reveal-gap-${++masks}`;
  return svgMarkup(
    "0 0 24 24",
    `<mask id="${id}"><rect width="24" height="24" fill="#fff"/><path d="M3.5 3.5 20.5 20.5" stroke="#000" stroke-width="4.5"/></mask>` +
      `<path d="${EYE}" fill="currentColor" fill-rule="evenodd" mask="url(#${id})"/>` +
      `<path d="M3.5 3.5 20.5 20.5" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/>`,
  );
}

/** Wraps a password `input` with a button that shows and hides it. Returns the wrapper, to put where the input was. */
export function revealable(input: HTMLInputElement): HTMLElement {
  input.classList.add("reveal-input");
  const toggle = h("button", { class: "reveal-toggle", type: "button" });
  const render = () => {
    const shown = input.type === "text";
    toggle.ariaLabel = shown ? t("hide_password") : t("show_password");
    toggle.title = toggle.ariaLabel;
    toggle.ariaPressed = String(shown);
    toggle.replaceChildren(shown ? eyeOff() : icon(EYE));
  };
  // a click leaves the typing where it was: focus and caret stay in the field
  toggle.addEventListener("mousedown", (event) => {
    if (document.activeElement === input) event.preventDefault();
  });
  toggle.addEventListener("click", () => {
    const { selectionStart, selectionEnd } = input;
    input.type = input.type === "password" ? "text" : "password";
    if (document.activeElement === input) input.setSelectionRange(selectionStart, selectionEnd);
    render();
  });
  render();
  return h("span", { class: "reveal" }, input, toggle);
}
