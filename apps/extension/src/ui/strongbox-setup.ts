// Adding Strongbox, on the setup page. Strongbox's browser AutoFill lives in its Mac app; the
// companion app registers its host for this browser (after checking it's Strongbox's own program),
// and each database with AutoFill turned on in Strongbox becomes an account here. Every state:
//
//   intro ─ Connect ─▶ the companion app links Strongbox ─┬─ no companion app: get it, then Try Again
//                                                         ├─ an old one: update it, then Try Again
//                                                         ├─ no Strongbox on this Mac: get it
//                                                         ├─ its Browser AutoFill is off: where to turn it on
//                                                         └─ linked ─▶ Strongbox closed: Open Strongbox (waits)
//                                                                   ├─ no database with AutoFill: where to turn it on (waits)
//                                                                   ├─ this browser can't start it: say so
//                                                                   └─ databases: done
//
// Nothing here unlocks anything: Strongbox does, in its own window, when a database is used.

import type { StrongboxSetup } from "../accounts/strongbox/link.ts";
import { COMPANION_DOWNLOAD_URL, STRONGBOX_URL } from "../config.ts";
import { t } from "../i18n.ts";
import { send } from "../messages.ts";
import { h } from "./h.ts";
import { providerTile } from "./providers.ts";
import { poll } from "./setup.ts";

export interface StrongboxFlow {
  element: HTMLElement;
  /** Goes back a step inside the flow; false when there's none (back to the list). */
  back(): boolean;
}

/** `done`: Strongbox's databases are accounts now; `account`, the first. */
export function strongboxSetup(options: { done: (account: string) => void }): StrongboxFlow {
  const root = h("div", { class: "setup strongbox" });
  let step: "intro" | "after" = "intro";

  const screen = (title: string, lead: string, ...rest: (HTMLElement | null)[]) => {
    root.replaceChildren(
      providerTile("strongbox", "large"),
      h("h1", { textContent: title }),
      h("p", { class: "lead", textContent: lead }),
      ...rest.filter((part) => part !== null),
    );
  };
  const button = (label: string, run: () => void, kind = "button primary") => {
    const b = h("button", { class: kind, type: "button", textContent: label });
    b.addEventListener("click", run);
    return b;
  };
  const link = (label: string, href: string) =>
    h("a", { class: "button primary", href, target: "_blank", rel: "noopener", textContent: label });
  const tryAgain = () => button(t("try_again"), () => void connect(), "button");
  const waiting = (text: string) =>
    h(
      "p",
      { class: "waiting", attrs: { role: "status" } },
      h("span", { class: "spinner", attrs: { "aria-hidden": "true" } }),
      text,
    );

  const intro = () => {
    step = "intro";
    screen(
      t("sb_title"),
      t("sb_lead"),
      h("p", { class: "note", textContent: t("sb_needs") }),
      button(t("sb_connect"), () => void connect()),
    );
  };

  const connect = async () => {
    step = "after";
    screen(t("sb_title"), t("sb_lead"), waiting(t("sb_connecting")));
    let answer: Awaited<ReturnType<typeof linkStrongbox>>;
    try {
      answer = await linkStrongbox();
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "outdated") {
        return screen(
          t("sb_update_app"),
          t("sb_app_links"),
          link(t("download_update"), COMPANION_DOWNLOAD_URL),
          tryAgain(),
        );
      }
      if (code === "not-installed") {
        return screen(
          t("sb_get_app"),
          t("sb_app_links"),
          link(t("download_mac_app"), COMPANION_DOWNLOAD_URL),
          tryAgain(),
        );
      }
      return screen(t("sb_title"), error instanceof Error ? error.message : String(error), tryAgain());
    }
    if (answer.state === "not-installed") {
      return screen(
        t("sb_not_installed"),
        t("sb_not_installed_lead"),
        link(t("sb_get_strongbox"), STRONGBOX_URL),
        tryAgain(),
      );
    }
    if (answer.state === "autofill-off") {
      return screen(t("strongbox_autofill_off"), t("sb_autofill_off_lead"), tryAgain());
    }
    show(answer.setup);
  };

  /** Linked: what Strongbox says now, waiting for what the user does there. */
  const show = (setup: StrongboxSetup | undefined) => {
    const first = setup?.databases?.[0];
    if (first) return options.done(first.account);
    if (setup?.problem === "no-host") {
      return screen(t("sb_browser_unknown"), t("sb_browser_unknown_lead"), tryAgain());
    }
    if (setup?.problem === "not-running" || !setup?.databases) {
      const open = button(t("sb_open"), async () => {
        open.disabled = true;
        show(await send({ type: "open-strongbox" }).catch(() => undefined));
      });
      screen(t("sb_open_title"), t("sb_open_lead"), open, waiting(t("sb_waiting")));
    } else {
      screen(t("sb_no_databases"), t("sb_no_databases_lead"), waiting(t("sb_waiting")));
    }
    poll(root, async () => {
      const first = (await send({ type: "strongbox-setup" }).catch(() => undefined))?.databases?.[0];
      if (!first) return false;
      options.done(first.account);
      return true;
    });
  };

  intro();
  return {
    element: root,
    back: () => {
      if (step === "intro") return false;
      intro();
      return true;
    },
  };
}

/** The companion app's answer, its errors with their code (CompanionError). */
function linkStrongbox() {
  return send({ type: "link-strongbox" });
}
