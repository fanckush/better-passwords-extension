// After signing in to Bitwarden on a Mac: how it opens from then on. The master password, or without
// it, which needs the companion app: Touch ID, or the Mac's password where there's none now. Picked,
// that turns on right away if the app is ready, or leads to the app first (to get, open or update
// it) and carries on once the app answers. Only the app knows which of the two this Mac has.

import "./modes.css";
import "./bitwarden-unlock.css";
import type { UnlockKeysState, UnlockKeysView } from "../companion.ts";
import { COMPANION_DOWNLOAD_URL, DISPLAY_NAME } from "../config.ts";
import { t } from "../i18n.ts";
import { send } from "../messages.ts";
import { asksFor, type UnlockBy, type UserCheck } from "../user-check.ts";
import { h } from "./h.ts";
import { CHECK, icon, LOCK, svgMarkup } from "./icons.ts";
import { poll } from "./setup.ts";

/** A fingerprint: Touch ID. */
export const FINGERPRINT =
  '<g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">' +
  '<path d="M5.2 8.6a7.6 7.6 0 0 1 13.6 0"/>' +
  '<path d="M7.3 18.6A11.6 11.6 0 0 1 6 13.3a6 6 0 0 1 12 0v.6"/>' +
  '<path d="M9.7 20.2A14 14 0 0 1 8.3 14a3.7 3.7 0 0 1 7.4 0 13 13 0 0 0 .9 4.9"/>' +
  '<path d="M12 13.6c0 2.6.6 5 1.7 7.1"/>' +
  '<path d="M17.9 16.9c.2.9.3 1.8.3 2.7"/></g>';

/** A browser: a globe (as in the connect diagram). */
const GLOBE =
  '<g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">' +
  '<circle cx="12" cy="12" r="8.25"/><ellipse cx="12" cy="12" rx="3.6" ry="8.25"/>' +
  '<path d="M4.2 9.25h15.6M4.2 14.75h15.6"/></g>';

/** Where the app can't unlock at all: nothing to offer. */
const OUT_OF_REACH: (UnlockKeysState | undefined)[] = [undefined, "unavailable", "cant-check", "unsupported-browser"];

/** Whether to ask how Bitwarden should unlock: on a Mac that can check it's the user. */
export function offersQuickUnlock(state: UnlockKeysState | undefined): boolean {
  return !OUT_OF_REACH.includes(state);
}

/**
 * What the companion app needs before it can keep a key: finishing its setup (installed,
 * agent off), an update (too old), or getting it at all.
 */
export function quickUnlockNeeds(state: UnlockKeysState | undefined): "finish-setup" | "update" | "app" {
  if (state === "needs-setup") return "finish-setup";
  if (state === "outdated") return "update";
  return "app";
}

export interface UnlockChoiceOptions {
  account: string;
  /** How this Mac checks it's the user now, if the app says. */
  check?: UserCheck | undefined;
  /** Once chosen (and on, if that was the choice): what shows next. */
  done: () => void;
}

/** The choice, and its way back a step: from the app to the choice (false: at the choice already). */
export interface UnlockChoiceFlow {
  element: HTMLElement;
  back(): boolean;
}

type Choice = "quick" | "password";

export function unlockChoice(options: UnlockChoiceOptions): UnlockChoiceFlow {
  const root = h("div", { class: "setup unlock-choice" });
  let atChoice = true;
  let by = asksFor(options.check);
  // the Mac's password opens the vault to whoever knows it: never picked for them
  let choice: Choice = by === "touch-id" ? "quick" : "password";

  const showChoice = (error?: string) => {
    atChoice = true;
    // the page's Back only from the app on: signed in, there's nothing to go back to
    root.dataset.step = "choice";
    const cards = (
      [
        quickCard(by),
        { id: "password", name: t("bw_unlock_master_password"), detail: t("bw_unlock_password_detail") },
      ] as { id: Choice; name: string; detail: string; pill?: string }[]
    ).map(({ id, name, detail, pill: said }) => {
      const input = h("input", { type: "radio", name: "unlock", value: id, checked: id === choice });
      input.addEventListener("change", () => {
        if (input.checked) choice = id;
      });
      const pill = said ? h("span", { class: "mode-pill", textContent: said }) : null;
      return h(
        "label",
        { class: "mode-card" },
        input,
        id === "quick" ? quickScene(by) : passwordScene(),
        h("span", { class: "mode-check" }, icon(CHECK)),
        h(
          "span",
          { class: "mode-text" },
          h("span", { class: "mode-name" }, name, pill),
          h("span", { class: "mode-detail", textContent: detail }),
        ),
      );
    });
    const next = h("button", { class: "button primary", type: "button", textContent: t("continue") });
    const problem = h("p", { class: "error", textContent: error ?? "", hidden: !error, attrs: { role: "alert" } });
    next.addEventListener("click", async () => {
      if (choice === "password") return options.done();
      next.disabled = true;
      next.textContent = t("checking");
      const state: UnlockKeysView = await send({ type: "check-unlock-keys" }).catch(() => ({ keys: "not-installed" }));
      if (state.keys !== "ready") return showApp(state.keys);
      // not what the card said (it wasn't known, or a lid closed since): said first
      const now = asksFor(state.check) ?? "touch-id";
      if (now !== by) {
        by = now;
        return showReady();
      }
      next.textContent = t("confirm_you_wait");
      try {
        await turnOn();
      } catch (e) {
        showChoice(messageOf(e));
      }
    });
    root.replaceChildren(
      h("h1", { textContent: t("bw_unlock_title") }),
      h("p", { class: "lead", textContent: t("change_later") }),
      h("div", { class: "mode-choice", attrs: { role: "radiogroup", "aria-label": t("bw_unlock_with") } }, ...cards),
      problem,
      next,
    );
  };

  const turnOn = async () => {
    await send({
      type: "set-account-settings",
      account: options.account,
      settings: by === "mac-password" ? { macPassword: true } : { touchId: true },
    });
    options.done();
  };

  /** That needs the app: get it, open it or update it; this carries on once it answers. */
  const showApp = (state: UnlockKeysState) => {
    atChoice = false;
    root.dataset.step = "app";
    const instead = h("button", { class: "link", type: "button", textContent: t("bw_use_password_instead") });
    instead.addEventListener("click", () => options.done());
    const waiting = h(
      "p",
      { class: "waiting", attrs: { role: "status" } },
      h("span", { class: "spinner", attrs: { "aria-hidden": "true" } }),
      t("bw_waiting_app"),
    );

    const needs = quickUnlockNeeds(state);
    let title = t("bw_get_app");
    let action: HTMLElement;
    let note = t("bw_app_note");
    if (needs === "finish-setup") {
      title = t("bw_finish_app");
      note = t("bw_finish_app_note");
      action = h("button", { class: "button primary", type: "button", textContent: t("open_better_passwords") });
      action.addEventListener("click", () => void send({ type: "open-companion-app" }).catch(() => {}));
    } else {
      if (needs === "update") {
        title = t("bw_update_app");
        note = t("bw_update_app_note");
      }
      action = h("a", {
        class: "button primary",
        href: COMPANION_DOWNLOAD_URL,
        target: "_blank",
        rel: "noopener",
        textContent: needs === "update" ? t("download_update") : t("download_mac_app"),
      });
    }

    root.replaceChildren(
      appDiagram(),
      h("h1", { textContent: title }),
      h("p", { class: "lead", textContent: t("mac_app_checks_you") }),
      h("div", { class: "route" }, action, h("p", { class: "note", textContent: note }), instead),
      waiting,
    );

    poll(root, async () => {
      const latest = await send({ type: "check-unlock-keys" }).catch(() => undefined);
      if (latest?.keys === "ready") {
        by = asksFor(latest.check) ?? "touch-id";
        showReady();
        return true;
      }
      // it can't work here after all: the master password it is
      if (latest && !offersQuickUnlock(latest.keys)) {
        choice = "password";
        showChoice(latest.keys === "cant-check" ? t("bw_mac_no_password") : t("popup_touch_id_browser"));
        return true;
      }
      return false;
    });
  };

  /** The app answered, and with it what this Mac has: one click (and macOS's check) turns it on. */
  const showReady = (error?: string) => {
    atChoice = false;
    root.dataset.step = "ready";
    const title = by === "mac-password" ? t("bw_allow_mac_password") : t("bw_turn_on_touch_id");
    const button = h("button", { class: "button primary", type: "button", textContent: title });
    const problem = h("p", { class: "error", textContent: error ?? "", hidden: !error, attrs: { role: "alert" } });
    button.addEventListener("click", async () => {
      button.disabled = true;
      button.textContent = t("confirm_you_wait");
      try {
        await turnOn();
      } catch (e) {
        showReady(messageOf(e));
      }
    });
    const instead = h("button", { class: "link", type: "button", textContent: t("bw_use_password_instead") });
    instead.addEventListener("click", () => options.done());
    const art = h("span", { class: "unlock-ready", attrs: { "aria-hidden": "true" } }, unlockGlyph(by));
    root.replaceChildren(
      art,
      h("h1", { textContent: title }),
      h("p", {
        class: "lead",
        textContent: by === "mac-password" ? t("mac_password_warning") : t("bw_confirm_fingerprint"),
      }),
      problem,
      h("div", { class: "route" }, button, instead),
    );
  };

  showChoice();
  return {
    element: root,
    back() {
      if (atChoice) return false;
      showChoice();
      return true;
    },
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function glyph(markup: string): SVGSVGElement {
  return svgMarkup("0 0 24 24", markup);
}

/** The master password's card: a field the password is typed into, dot by dot, again and again. */
function passwordScene(): HTMLElement {
  return h(
    "span",
    { class: "scene unlock-scene", attrs: { "aria-hidden": "true" } },
    h(
      "span",
      { class: "unlock-field" },
      h("span", { class: "unlock-dots", textContent: "••••••••••••" }),
      h("span", { class: "unlock-caret" }),
    ),
  );
}

/** What unlocking without the master password is called on this Mac; undefined `by`: not known yet. */
function quickCard(by: UnlockBy | undefined): { id: Choice; name: string; detail: string; pill?: string } {
  const id = "quick";
  if (by === "touch-id") {
    return { id, name: "Touch ID", detail: t("bw_unlock_touch_id_detail"), pill: t("recommended") };
  }
  if (by === "mac-password") return { id, name: t("bw_unlock_mac_password"), detail: t("mac_password_warning") };
  return { id, name: t("bw_unlock_either"), detail: t("bw_unlock_touch_id_detail") };
}

/** What a button that has macOS check it's the user says; undefined `by`: not known, `otherwise`. */
export function unlockWith(by: UnlockBy | undefined, otherwise: string): string {
  if (by === "touch-id") return t("unlock_with_touch_id");
  return by === "mac-password" ? t("unlock_with_mac_password") : otherwise;
}

/** A fingerprint only where Touch ID is what macOS asks for; a lock otherwise. */
export function unlockGlyph(by: UnlockBy | undefined): SVGSVGElement {
  return by === "touch-id" ? glyph(FINGERPRINT) : icon(LOCK);
}

/** That card: a finger on the sensor (or the Mac's lock), a ripple, and it's open. */
function quickScene(by: UnlockBy | undefined): HTMLElement {
  return h(
    "span",
    { class: "scene unlock-scene", attrs: { "aria-hidden": "true" } },
    h(
      "span",
      { class: "unlock-sensor" },
      h("span", { class: "unlock-ripple" }),
      unlockGlyph(by),
      h("span", { class: "unlock-open" }, icon(CHECK)),
    ),
  );
}

/**
 * Why the app: the browser asks the app, the app has macOS check it's you, and the key comes back.
 * A dot goes from the browser to the app, the Mac's lock lights up, and the dot comes back.
 */
export function appDiagram(): HTMLElement {
  return h(
    "div",
    { class: "unlock-diagram", attrs: { "aria-hidden": "true" } },
    h(
      "div",
      { class: "unlock-diagram-stage" },
      h("span", { class: "unlock-diagram-wire" }),
      h("span", { class: "unlock-diagram-dot" }),
      h("span", { class: "unlock-diagram-node unlock-diagram-browser" }, glyph(GLOBE)),
      h("img", { class: "unlock-diagram-node unlock-diagram-app", src: "/icon/96.png", alt: "" }),
      h("span", { class: "unlock-diagram-node unlock-diagram-finger" }, icon(LOCK)),
    ),
    h(
      "div",
      { class: "unlock-diagram-labels" },
      h("span", { textContent: t("your_browser") }),
      h("span", { textContent: DISPLAY_NAME }),
      h("span", { textContent: "Mac" }),
    ),
  );
}
