// Adding Strongbox, on the setup page. Strongbox's browser AutoFill lives in its Mac app; the
// companion app registers its host for this browser (after checking it's Strongbox's own program),
// and each database the user picks (AutoFill on, in Strongbox) becomes an account here. Every state:
//
//   intro ─ Connect ─▶ the companion app links Strongbox ─┬─ no companion app here: get it, or open it (waits)
//                                                         ├─ an old one: update it, then Try Again
//                                                         ├─ no Strongbox on this Mac: get it
//                                                         ├─ its Browser AutoFill is off: where to turn it on
//                                                         └─ linked ─▶ Strongbox closed: Open Strongbox (waits)
//                                                                   │    └─ opened, still silent: AutoFill setting, or reopen (waits)
//                                                                   ├─ this browser can't start it: say so
//                                                                   ├─ no database in Strongbox: make one (waits)
//                                                                   ├─ every one added here: where another comes from (waits)
//                                                                   └─ Choose Databases ─ Add ─▶ done
//
// A database becomes an account only once picked here (AutoFill off in Strongbox: shown, not
// pickable until it's on). Adding another starts at Connect, the companion app's link checked again.
// Nothing here unlocks anything: Strongbox does, in its own window, when a database is used.

import type { SetupDatabase, StrongboxSetup } from "../accounts/strongbox/link.ts";
import { COMPANION_CONNECT_STRONGBOX_URL, COMPANION_DOWNLOAD_URL, STRONGBOX_URL } from "../config.ts";
import { t, tNodes } from "../i18n.ts";
import { send } from "../messages.ts";
import { h } from "./h.ts";
import { CHECK, icon } from "./icons.ts";
import { providerTile } from "./providers.ts";
import { openCompanionLink, poll } from "./setup.ts";

export interface StrongboxFlow {
  element: HTMLElement;
  /** Goes back a step inside the flow; false when there's none (back to the list). */
  back(): boolean;
}

/**
 * `done`: the databases picked are accounts now; `account`, the first. `more`: Strongbox is added
 * here already, so it's straight to picking another database (no intro, and Back leaves).
 */
export function strongboxSetup(options: { done: (account: string) => void; more?: boolean }): StrongboxFlow {
  const root = h("div", { class: "setup strongbox" });
  let step: "intro" | "after" = "intro";
  /** Counts the screens shown: a screen's polling stops once another replaced it. */
  let screens = 0;

  const screen = (title: string, lead: string, ...rest: (HTMLElement | null)[]) => {
    screens++;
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
      if (code === "not-installed") return getApp();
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
      return screen(t("sb_autofill_off_title"), t("sb_autofill_off_lead"), tryAgain());
    }
    show(answer.setup);
  };

  /**
   * No companion app answers in this browser: not installed, or not connected to this browser yet
   * (its link connects the browser that opens it). Waits for it, then goes on by itself.
   */
  const getApp = () => {
    const open = h("a", { href: COMPANION_CONNECT_STRONGBOX_URL, textContent: t("open_better_passwords") });
    open.addEventListener("click", openCompanionLink);
    screen(
      t("sb_get_app"),
      t("sb_app_links"),
      link(t("download_mac_app"), COMPANION_DOWNLOAD_URL),
      h("p", { class: "note" }, ...tNodes("setup_already_have", { link: open })),
      waiting(t("setup_waiting")),
    );
    const mine = screens;
    poll(root, async () => {
      if (mine !== screens) return true;
      const answer = await linkStrongbox().catch((error: { code?: string }) => error);
      if ((answer as { code?: string }).code === "not-installed") return false;
      void connect();
      return true;
    });
  };

  /** Asks again until `next` takes the answer (true: done watching). Stops once the screen changes. */
  const watch = (next: (setup: StrongboxSetup | undefined) => boolean) => {
    const mine = screens;
    poll(root, async () => {
      if (mine !== screens) return true;
      return next(await send({ type: "strongbox-setup" }).catch(() => undefined));
    });
  };

  /** Linked: what Strongbox says now, waiting for what the user does there. */
  const show = (setup: StrongboxSetup | undefined): void => {
    if (setup?.problem === "no-host") {
      screen(t("sb_browser_unknown"), t("sb_browser_unknown_lead"), tryAgain());
      return;
    }
    const databases = setup?.problem === "not-running" ? undefined : setup?.databases;
    if (!databases) {
      const open = button(t("sb_open"), async () => {
        open.disabled = true;
        show(await send({ type: "open-strongbox" }).catch(() => undefined));
      });
      // opened, and still nothing: it's open, so opening it again isn't the answer
      if (setup?.notAnswering)
        screen(t("sb_not_answering_title"), t("sb_not_answering_lead"), waiting(t("sb_waiting")));
      else screen(t("sb_open_title"), t("sb_open_lead"), open, waiting(t("sb_waiting")));
      watch((next) => {
        if (!next?.databases) return false;
        show(next);
        return true;
      });
      return;
    }
    if (databases.some((db) => !db.added)) {
      choose(databases);
      return;
    }
    // none in Strongbox, or every one added here (listed, checked): one to add comes from Strongbox
    if (databases.length === 0) screen(t("sb_none_title"), t("sb_none_lead"), waiting(t("sb_waiting")));
    else {
      const list = h("div", { class: "providers" }, ...databases.map((db) => databaseRow(db, new Set(), () => {})));
      screen(t("sb_all_added_title"), t("sb_all_added_lead"), list, waiting(t("sb_waiting")));
    }
    watch((next) => {
      if (!next?.databases?.some((db) => !db.added)) return false;
      show(next);
      return true;
    });
  };

  /**
   * Every database, those added here already with a check, the others each picked or not: one with
   * AutoFill off can't be, until it's turned on in Strongbox (the list follows). The only one that
   * can be is picked already.
   */
  const choose = (databases: SetupDatabase[]): void => {
    const usable = databases.filter((db) => db.autoFill && !db.added);
    const picked = new Set(usable.length === 1 && usable[0] ? [usable[0].account] : []);
    const list = h("div", { class: "providers" });
    const add = button(t("sb_add"), async () => {
      add.disabled = true;
      const accounts = [...picked];
      const answer = await send({ type: "add-strongbox-databases", accounts }).catch(() => undefined);
      const first = accounts.find((id) => answer?.databases?.some((db) => db.account === id && db.added));
      if (first) options.done(first);
      else show(answer);
    });
    const paint = (databases: SetupDatabase[]) => {
      for (const db of databases) if (!db.autoFill || db.added) picked.delete(db.account);
      list.replaceChildren(...databases.map((db) => databaseRow(db, picked, () => (add.disabled = picked.size === 0))));
      add.disabled = picked.size === 0;
    };
    screen(t("sb_choose_title"), t("sb_choose_lead"), list, add);
    paint(databases);
    let shown = key(databases);
    watch((next) => {
      // Strongbox stopped answering while the user picks: the list can't be trusted, say why
      if (next?.problem) {
        show(next);
        return true;
      }
      if (!next?.databases) return false;
      const now = next.databases;
      if (!now.some((db) => !db.added)) {
        show(next);
        return true;
      }
      if (key(now) !== shown) {
        shown = key(now);
        paint(now);
      }
      return false;
    });
  };

  if (options.more) void connect();
  else intro();
  return {
    element: root,
    back: () => {
      if (step === "intro" || options.more) return false;
      intro();
      return true;
    },
  };
}

/**
 * A database to pick: its name, and a checkbox, off and saying why while its AutoFill is. One added
 * here already has a check instead, as in the list of password managers.
 */
function databaseRow(db: SetupDatabase, picked: Set<string>, changed: () => void): HTMLElement {
  if (db.added) {
    return h(
      "div",
      { class: "managed database done" },
      providerTile("strongbox"),
      h("span", { class: "provider-text" }, h("span", { class: "name", textContent: db.name })),
      h(
        "span",
        { class: "added-label" },
        h("span", { class: "check", attrs: { "aria-hidden": "true" } }, icon(CHECK)),
        t("setup_added"),
      ),
    );
  }
  const box = h("input", { type: "checkbox", checked: picked.has(db.account), disabled: !db.autoFill });
  box.addEventListener("change", () => {
    if (box.checked) picked.add(db.account);
    else picked.delete(db.account);
    changed();
  });
  return h(
    "label",
    { class: db.autoFill ? "managed database" : "managed database off" },
    providerTile("strongbox"),
    h(
      "span",
      { class: "provider-text" },
      h("span", { class: "name", textContent: db.name }),
      db.autoFill ? null : h("span", { class: "provider-detail", textContent: t("sb_turn_on_to_add") }),
    ),
    box,
  );
}

/** What the list shows of the databases, to repaint it only when that changes. */
function key(databases: SetupDatabase[]): string {
  return databases.map((db) => `${db.account}:${db.name}:${db.autoFill}:${db.added}`).join("|");
}

/** The companion app's answer, its errors with their code (CompanionError). */
function linkStrongbox() {
  return send({ type: "link-strongbox" });
}
