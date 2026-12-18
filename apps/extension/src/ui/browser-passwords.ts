// Turning off the browser's own password manager (src/browser-passwords.ts): a step of the setup
// page, after the first password manager is set up, and where the inline menu's line about it leads.

import "./browser-passwords.css";
import { fillsWhenOff, savedPasswordsPage, turnOffBrowserPasswords } from "../browser-passwords.ts";
import { t } from "../i18n.ts";
import { h } from "./h.ts";
import { CHECK, icon, KEY } from "./icons.ts";

/** The browser's own "Save password?" window over a page: a check takes its place once it's turned off. */
function scene(): HTMLElement {
  const line = (kind: string) => h("span", { class: `bp-line ${kind}` });
  return h(
    "div",
    { class: "bp-scene", attrs: { "aria-hidden": "true" } },
    h("span", { class: "bp-bar" }, h("span", { class: "bp-address" })),
    h("span", { class: "bp-page" }, line("field"), line("field"), line("button")),
    h(
      "span",
      { class: "bp-ask" },
      h("span", { class: "bp-key" }, icon(KEY)),
      h("span", { class: "bp-lines" }, line("long"), line("short")),
      line("button"),
    ),
    h("span", { class: "bp-check" }, icon(CHECK)),
  );
}

/**
 * The step. `off`: it's off already. `leave` carries on from it, done or not: `label` is what its
 * button says once there's nothing left to choose.
 */
export function browserPasswordsStep({
  off,
  leave,
  label,
}: {
  off: boolean;
  leave: () => void;
  label: string;
}): HTMLElement {
  const root = h("div", { class: "setup browser-passwords" });
  const button = (kind: string, text: string, run: () => void) => {
    const b = h("button", { class: kind, type: "button", textContent: text });
    b.addEventListener("click", run);
    return b;
  };
  const picture = scene();
  // Firefox opens no settings for us
  const saved = savedPasswordsPage(navigator.userAgent);
  const { userAgentData } = navigator as { userAgentData?: { brands: { brand: string }[] } };
  const leftover = fillsWhenOff(navigator.userAgent, userAgentData?.brands);
  const openSaved = (text: string) =>
    saved ? button("link", text, () => void browser.tabs.create({ url: saved }).catch(() => {})) : null;

  const ask = () => {
    const turnOff = button("button primary", t("bp_turn_off"), async () => {
      turnOff.disabled = true;
      const result = await turnOffBrowserPasswords();
      if (result === "off") return done();
      if (result === "refused") return refused();
      turnOff.disabled = false;
    });
    root.replaceChildren(
      picture,
      h("h1", { textContent: t("bp_title") }),
      h("p", { class: "lead", textContent: t("bp_lead") }),
      turnOff,
      button("link", t("not_now"), leave),
    );
  };
  const done = () => {
    picture.classList.add("off");
    root.replaceChildren(
      picture,
      h("h1", { textContent: t("bp_off") }),
      h("p", {
        class: "lead",
        textContent: leftover ? t("bp_off_saved") : t("bp_off_undo"),
        attrs: { role: "status" },
      }),
      ...[leftover ? openSaved(t("bp_show_saved")) : null].filter((b) => b !== null),
      button("button primary", label, leave),
    );
  };
  const refused = () => {
    root.replaceChildren(
      picture,
      h("h1", { textContent: t("bp_title") }),
      h("p", { class: "lead", textContent: t("bp_refused"), attrs: { role: "alert" } }),
      ...[openSaved(t("bp_open_settings"))].filter((b) => b !== null),
      button("button primary", label, leave),
    );
  };
  if (off) done();
  else ask();
  return root;
}
