// The settings tab's pages (docs/popup.md): the popup's own rows (entrypoints/popup/settings.ts),
// put together by what they're about, since a tab has the room.

import type { AccountView } from "@/src/accounts/types.ts";
import { t } from "@/src/i18n.ts";
import type { Status } from "@/src/messages.ts";
import { listedAccounts, usable } from "@/src/popup/screens.ts";
import { h } from "@/src/ui/h.ts";
import { modeChooser } from "@/src/ui/modes.ts";
import { providerTile } from "@/src/ui/providers.ts";
import { reportDetails, reportLinks } from "@/src/ui/report.ts";
import {
  accountButton,
  accountDetail,
  accountOptions,
  browserPage,
  companionRow,
  group,
  lockRows,
  openAppRow,
  passkeysRow,
  present,
  readSettings,
  readStatus,
  type SettingsContext,
  saveToRows,
  suggestRows,
  quickUnlockRows,
} from "../popup/settings.ts";
import { type Glyph, glyph } from "./glyphs.ts";

export interface TabPage {
  id: string;
  title: string;
  /** What the page is for, under its title. */
  lead: string;
  glyph: Glyph;
  /** At the end of the side, apart from the settings. */
  last?: boolean;
  /** Its content. Empty: nothing to set here now, so it isn't listed. */
  draw(): Promise<Node[]> | Node[];
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What each setting's row starts with, by its control. */
const LEADS: Record<string, [Glyph, tint: "blue" | "violet" | "green" | "orange"]> = {
  inlineMenu: ["key", "blue"],
  oneTimeCodes: ["code", "violet"],
  cards: ["card", "green"],
  generatePasswords: ["sparkle", "orange"],
  hideMyEmail: ["mail", "blue"],
  suggestEmails: ["contact", "violet"],
  lists: ["passkey", "violet"],
  browserPasswordsOff: ["browser", "blue"],
  passkeys: ["passkey", "violet"],
  touchId: ["finger", "violet"],
  macPassword: ["key", "green"],
  lockOnScreenLock: ["lock", "blue"],
};

const lead = (name: Glyph, tint: string) =>
  h("span", { class: `lead ${tint}`, attrs: { "aria-hidden": "true" } }, glyph(name));

/** Puts each switch's glyph before it. */
function withLeads<T extends Node>(nodes: T[]): T[] {
  for (const node of nodes) {
    if (!(node instanceof HTMLElement)) continue;
    for (const input of node.querySelectorAll<HTMLElement>("input[data-control]")) {
      const look = LEADS[input.dataset.control ?? ""];
      if (look) input.before(lead(...look));
    }
  }
  return nodes;
}

/** An account's rows under its name; its email too, where another has the same name. */
function accountGroup(account: AccountView, all: AccountView[], rows: (Node | null | undefined | false)[]) {
  if (present(rows).length === 0) return null;
  const twin = all.some((other) => other !== account && other.label === account.label);
  const name = twin && account.detail ? `${account.label} · ${account.detail}` : account.label;
  const element = group(rows, name);
  withLeads([element]);
  // when it locks: the one list among an account's rows
  element.querySelector(".row.select")?.prepend(lead("timer", "orange"));
  // the same settings are there for each account: told apart, for the focus to find its own again
  for (const control of element.querySelectorAll<HTMLElement>("[data-control]")) {
    control.dataset.control = `${account.id}:${control.dataset.control}`;
  }
  return element;
}

export function tabPages(context: SettingsContext): TabPage[] {
  return [
    {
      id: "autofill",
      title: t("settings_autofill"),
      lead: t("settings_autofill_lead"),
      glyph: "autofill",
      async draw() {
        const [{ settings, save }, { items, emails }] = await Promise.all([
          readSettings(context),
          suggestRows(context),
        ]);
        const modes = modeChooser({
          minimal: settings.minimalMode,
          choose: (minimal) =>
            void save({ minimalMode: minimal }).catch((error) => context.pages.redraw(messageOf(error))),
        });
        return [modes, ...withLeads([group(items, t("popup_suggestions")), group(emails, t("settings_emails"))])];
      },
    },
    {
      id: "saving",
      title: t("settings_saving"),
      lead: t("settings_saving_lead"),
      glyph: "saving",
      async draw() {
        const [status, { settings, save }] = await Promise.all([readStatus(), readSettings(context)]);
        return present([saveToRows(context.pages, listedAccounts(status), settings, save)]);
      },
    },
    {
      id: "accounts",
      title: t("popup_accounts"),
      lead: t("settings_accounts_lead"),
      glyph: "accounts",
      async draw() {
        const accounts = listedAccounts(await readStatus());
        const manage = h("button", { class: "link", type: "button", textContent: t("popup_manage") });
        manage.addEventListener("click", () => context.openSetup("accounts"));
        return present([
          group(
            accounts.map((account) => accountRow(context, account)),
            t("settings_connected"),
            manage,
          ),
          ...accounts
            .filter(usable)
            .map((account) =>
              accountGroup(account, accounts, [
                account.capabilities.passkeys && passkeysRow(accountOptions(context, account)),
                account.capabilities.openApp && openAppRow(context, account),
              ]),
            ),
        ]);
      },
    },
    {
      id: "security",
      title: t("settings_security"),
      lead: t("settings_security_lead"),
      glyph: "security",
      async draw() {
        const status = await readStatus();
        const accounts = listedAccounts(status);
        return present([
          ...accounts
            .filter(usable)
            .map((account) => accountGroup(account, accounts, securityRows(context, status, account))),
          companionRow(context, status),
        ]);
      },
    },
    {
      id: "browser",
      title: t("settings_browser"),
      lead: t("settings_browser_lead"),
      glyph: "browser",
      draw: async () => withLeads((await browserPage(context).draw()) ?? []),
    },
    {
      id: "help",
      title: t("settings_help"),
      lead: t("settings_help_lead"),
      glyph: "help",
      last: true,
      draw: helpRows,
    },
  ];
}

/** An account in the list: its state and email, and the one thing to do with it now. */
function accountRow(context: SettingsContext, account: AccountView) {
  const detail = accountDetail(account);
  const action = accountButton(context, account);
  action.dataset.control = `act:${account.id}`;
  action.ariaLabel = `${action.textContent} · ${[account.label, account.detail].filter(Boolean).join(" · ")}`;
  return h(
    "div",
    { class: "row static" },
    providerTile(account.provider),
    h(
      "span",
      { class: "text" },
      h("span", { class: "name", textContent: account.label }),
      detail ? h("span", { class: "detail", textContent: detail, dir: "auto" }) : null,
    ),
    action,
  );
}

function securityRows(context: SettingsContext, status: Status, account: AccountView) {
  const options = accountOptions(context, account);
  return [
    ...quickUnlockRows(context, status, account, options),
    ...(account.capabilities.lockOptions ? lockRows(context, account, options) : []),
  ];
}

/** Who to tell about a problem, and the version to tell them. */
async function helpRows(): Promise<Node[]> {
  const details = await reportDetails();
  const { email, github } = reportLinks(details);
  const row = (name: Glyph, tint: string, label: string, end?: string, href?: string) => {
    const content = [
      lead(name, tint),
      h("span", { class: "text" }, h("span", { class: "name", textContent: label })),
      end ? h("span", { class: "value", textContent: end }) : null,
    ];
    return href
      ? h(
          "a",
          { class: "row", href, ...(href.startsWith("http") ? { target: "_blank", rel: "noopener" } : {}) },
          ...content,
        )
      : h("div", { class: "row static" }, ...content);
  };
  return [
    group([
      row("mail", "blue", t("report_email"), undefined, email),
      row("bug", "orange", t("settings_report_github"), undefined, github),
    ]),
    group([row("info", "violet", t("settings_version"), details.version)]),
  ];
}
