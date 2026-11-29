// How suggestions appear: on their own when a field is clicked (the default), or only from the icon
// in a field (minimal mode). Chosen on the setup page once the first password manager is ready (two
// cards, each playing a small demo of the mode) and changed later in the popup (a two-way switch).

import "./modes.css";
import { h } from "./h.ts";
import { CHECK, icon } from "./icons.ts";

type Mode = "automatic" | "minimal";

const MODES: { id: Mode; name: string; detail: string }[] = [
  { id: "automatic", name: "Automatic", detail: "Suggestions open when you click a field" },
  { id: "minimal", name: "Minimal", detail: "Click the icon in a field to see suggestions" },
];

type ModeOptions = { minimal: boolean; choose: (minimal: boolean) => void };

const SVG_NS = "http://www.w3.org/2000/svg";

/** An SVG from fixed markup of this file's own (never page or user content). */
function svg(viewBox: string, markup: string): SVGSVGElement {
  const el = document.createElementNS(SVG_NS, "svg");
  el.setAttribute("viewBox", viewBox);
  el.setAttribute("aria-hidden", "true");
  el.innerHTML = markup;
  return el;
}

/** Minimal's hint: a small arrow in the field, pointing right at the icon, until it's clicked. */
const HINT = '<path d="M11 5 6 1v2.6H1v2.8h5V9Z" fill="currentColor"/>';

/** The switch's glyphs: a field with suggestions under it, and a field with an icon at its end. */
const GLYPHS: Record<Mode, string> = {
  automatic:
    '<rect x="3.75" y="3.75" width="16.5" height="5.5" rx="1.75" fill="none" stroke="currentColor" stroke-width="1.5"/>' +
    '<rect x="3" y="11.5" width="18" height="9" rx="2.25" fill="currentColor" opacity=".3"/>' +
    '<rect x="5.5" y="14.25" width="9" height="1.5" rx=".75" fill="currentColor"/>' +
    '<rect x="5.5" y="17" width="6" height="1.5" rx=".75" fill="currentColor" opacity=".65"/>',
  minimal:
    '<rect x="2.75" y="8.25" width="18.5" height="7.5" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/>' +
    '<rect x="15" y="10" width="4" height="4" rx="1.25" fill="currentColor"/>',
};

function hint(): SVGSVGElement {
  const el = svg("0 0 12 10", HINT);
  el.classList.add("scene-hint");
  return el;
}

/**
 * A small page with a login field, where clicks show the mode at work, each a soft ripple where it
 * lands (no pointer of its own, next to the user's real one): the field, and suggestions open
 * (automatic), or the icon in it (minimal), and the first suggestion is picked.
 * One plays at a time (CSS): the pointed-at card's, else the chosen one's.
 */
function scene(mode: Mode): HTMLElement {
  const row = () =>
    h("span", { class: "scene-row" }, h("span", { class: "scene-tile" }), h("span", { class: "scene-lines" }));
  return h(
    "span",
    { class: `scene scene-${mode}`, attrs: { "aria-hidden": "true" } },
    h(
      "span",
      { class: "scene-stage" },
      h("span", { class: "scene-label" }),
      h(
        "span",
        { class: "scene-field" },
        h("span", { class: "scene-caret" }),
        h("span", { class: "scene-value", textContent: "••••••••••" }),
        mode === "minimal" ? h("img", { class: "scene-icon", src: "/icon/32.png", alt: "" }) : null,
      ),
      h("span", { class: "scene-menu" }, row(), row()),
      mode === "minimal" ? hint() : null,
      h("span", { class: "scene-tap" }),
    ),
  );
}

/** The setup page's choice: a card per mode, automatic first and recommended. */
export function modeChooser({ minimal, choose }: ModeOptions): HTMLElement {
  const cards = MODES.map(({ id, name, detail }) => {
    const input = h("input", { type: "radio", name: "mode", value: id, checked: (id === "minimal") === minimal });
    input.addEventListener("change", () => input.checked && choose(id === "minimal"));
    return h(
      "label",
      { class: "mode-card" },
      input,
      scene(id),
      h("span", { class: "mode-check" }, icon(CHECK)),
      h(
        "span",
        { class: "mode-text" },
        h(
          "span",
          { class: "mode-name" },
          name,
          id === "automatic" ? h("span", { class: "mode-pill", textContent: "Recommended" }) : null,
        ),
        h("span", { class: "mode-detail", textContent: detail }),
      ),
    );
  });
  return h("div", { class: "mode-choice", attrs: { role: "radiogroup", "aria-label": "Suggestions" } }, ...cards);
}

/** The popup's switch between the modes, with a line under it on what the chosen one does. */
export function modeSwitch({ minimal, choose }: ModeOptions): HTMLElement {
  const caption = h("p", { class: "mode-caption" });
  const describe = (mode: Mode) => {
    caption.textContent = MODES.find((m) => m.id === mode)?.detail ?? "";
  };
  describe(minimal ? "minimal" : "automatic");

  const control = h("div", { class: "mode-switch", attrs: { role: "radiogroup", "aria-label": "Suggestions" } });
  const segments = MODES.map(({ id, name }) => {
    const input = h("input", { type: "radio", name: "mode", value: id, checked: (id === "minimal") === minimal });
    input.addEventListener("change", () => {
      if (!input.checked) return;
      // the glyph's bounce and the caption's fade only for a change, not when the popup opens
      control.classList.add("changed");
      describe(id);
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
        caption.animate(
          [
            { opacity: 0, transform: "translateY(-3px)" },
            { opacity: 1, transform: "none" },
          ],
          { duration: 260, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
        );
      }
      choose(id === "minimal");
    });
    const glyph = svg("0 0 24 24", GLYPHS[id]);
    glyph.classList.add("mode-glyph");
    return h("label", { class: `mode-segment mode-${id}` }, input, glyph, name);
  });
  control.append(h("span", { class: "mode-thumb" }), ...segments);
  return h("div", { class: "mode-setting" }, control, caption);
}
