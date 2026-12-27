// The popup's settings, a page each (docs/popup.md): how suggestions appear and where new items are
// saved; what is suggested; what the browser itself suggests; and each account's own options.

import {
  defaultAccount,
  SAVE_KINDS,
  SAVE_TO_ALL,
  SAVE_TO_LABEL,
  SAVE_TO_SETTING,
  type SaveKind,
  savesHere,
  saveToChoices,
} from "@/src/accounts/save-to.ts";
import type { AccountView } from "@/src/accounts/types.ts";
import { requestHideMyEmailConsent } from "@/src/aliases/icloud/consent.ts";
import { browserPasswordsOff, turnOffBrowserPasswords, turnOnBrowserPasswords } from "@/src/browser-passwords.ts";
import { t, tn } from "@/src/i18n.ts";
import { type Settings, type Status, send } from "@/src/messages.ts";
import {
  appleOptionsUsable,
  type CompanionLink,
  companionAction,
  quickUnlockSwitches,
  showsCompanion,
} from "@/src/popup/companion-offers.ts";
import { accountAction, codeAccount, listedAccounts, usable } from "@/src/popup/screens.ts";
import { stateText } from "@/src/ui/dock.ts";
import { h } from "@/src/ui/h.ts";
import { CHEVRON_FORWARD, icon, OPEN } from "@/src/ui/icons.ts";
import { modeSwitch } from "@/src/ui/modes.ts";
import type { Page, Pages } from "@/src/ui/pages.ts";
import { providerTile } from "@/src/ui/providers.ts";
import { reportProblem } from "@/src/ui/report.ts";
import { asksFor } from "@/src/user-check.ts";

export interface SettingsContext {
  pages: Pages;
  /** The tab the popup is for, so an account's app opens at its site. */
  tabId(): number | undefined;
  /** "Mac" or "PC". */
  computer(): string;
  /** Something home shows may have changed: it's drawn again once back there. */
  changed(): void;
  unlock(account: AccountView): void;
  lock(account: AccountView): void;
  openSetup(route: string): void;
  openCompanion(link: CompanionLink): void;
}

/** The options that are on/off switches. */
type Toggle = Exclude<keyof Settings, (typeof SAVE_TO_SETTING)[SaveKind]>;
type AccountToggle = "lockOnScreenLock" | "touchId" | "macPassword" | "passkeys";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

function errorLine(message: string | undefined) {
  return message ? h("p", { class: "error", textContent: message, attrs: { role: "alert" } }) : null;
}

const present = (nodes: (Node | null | undefined | false)[]) => nodes.filter((n): n is Node => Boolean(n));

function chevron() {
  const svg = icon(CHEVRON_FORWARD);
  svg.classList.add("chevron");
  return svg;
}

/** Rows in one card, under an optional heading with an action at its end. */
function group(rows: (Node | null | undefined | false)[], heading?: string, action?: HTMLElement) {
  const card = h("div", { class: "card rows" }, ...present(rows));
  if (!heading) return card;
  return h(
    "section",
    { class: "group" },
    h("div", { class: "group-head" }, h("h2", { textContent: heading }), action ?? null),
    card,
  );
}

/** A row that opens a page, or leaves the popup. */
function linkRow(label: string, choose: () => void, { lead, detail, value, opens, end }: LinkRow = {}) {
  const row = h(
    "button",
    { class: "row", type: "button", ...(opens ? { dataset: { opens } } : {}) },
    lead ?? null,
    h(
      "span",
      { class: "text" },
      h("span", { class: "name", textContent: label }),
      detail ? h("span", { class: "detail", textContent: detail, dir: "auto" }) : null,
    ),
    value ? h("span", { class: "value", textContent: value }) : null,
    end ?? chevron(),
  );
  row.addEventListener("click", choose);
  return row;
}
interface LinkRow {
  lead?: Node | undefined;
  detail?: string | undefined;
  value?: string | undefined;
  opens?: string;
  end?: Node;
}

/** A switch's row. `flip` saves it, answering false when the user backed out; a failure is said on the page. */
function switchRow(
  pages: Pages,
  {
    control,
    label,
    detail,
    checked,
    mixed = false,
    disabled = false,
    flip,
  }: {
    control: string;
    label: string;
    detail?: string;
    checked: boolean;
    /** It stands for several settings that differ. */
    mixed?: boolean;
    disabled?: boolean;
    flip: (on: boolean) => Promise<unknown>;
  },
) {
  const input = h("input", {
    type: "checkbox",
    class: "switch",
    checked: !disabled && checked,
    disabled,
    dataset: { control },
  });
  input.indeterminate = !disabled && mixed;
  let saved = checked;
  input.addEventListener("change", async () => {
    try {
      if ((await flip(input.checked)) === false) input.checked = saved;
      else saved = input.checked;
    } catch (error) {
      input.checked = saved;
      await pages.redraw(messageOf(error));
    }
  });
  return h(
    "label",
    { class: "row" },
    input,
    h(
      "span",
      { class: "text" },
      h("span", { class: "name", textContent: label }),
      detail ? h("span", { class: "detail", textContent: detail }) : null,
    ),
  );
}

/** A row with a list to pick from. */
function selectRow(
  pages: Pages,
  label: string,
  ariaLabel: string,
  options: HTMLOptionElement[],
  value: string,
  save: (value: string) => Promise<unknown>,
) {
  const select = h("select", { ariaLabel, dataset: { control: ariaLabel } }, ...options);
  select.value = value;
  select.addEventListener("change", () => {
    void save(select.value).catch((error) => pages.redraw(messageOf(error)));
  });
  return h("label", { class: "row select" }, h("span", { class: "text" }, h("span", { class: "name" }, label)), select);
}

/** What a switch above still needs, under its row. */
function underRow(label: string, choose: () => void) {
  const link = h("button", { class: "link under-row", type: "button", textContent: label });
  link.addEventListener("click", choose);
  return link;
}

/** The settings with switches for them, each saved as it's flipped. */
async function readSettings(context: SettingsContext) {
  const settings: Settings = await send({ type: "get-settings" });
  const save = async (values: Partial<Settings>) => {
    await send({ type: "set-settings", settings: values });
    context.changed();
  };
  const option = (key: Toggle, label: string, detail?: string, disabled = false) =>
    switchRow(context.pages, {
      control: key,
      label,
      ...(detail ? { detail } : {}),
      disabled,
      checked: settings[key],
      flip: (on) => save({ [key]: on }),
    });
  return { settings, save, option };
}

const readStatus = () => send({ type: "get-status" });

/** What gets the companion app, sets it up, updates it or opens it. */
function companionLabel(status: Status): { label: string; link: CompanionLink; ready: boolean } {
  const action = companionAction(status);
  const label = {
    open: t("popup_open_companion"),
    "update-in-app": t("update_to_version_ellipsis", { version: status.companionUpdate?.version ?? "" }),
    "update-download": t("update_available"),
    "finish-setup": t("finish_setting_up"),
    get: t("get_companion_app"),
  }[action.label];
  return { label, link: action.link, ready: action.label === "open" };
}

// --- settings ------------------------------------------------------------------------------------

export function settingsPage(context: SettingsContext): Page {
  const { pages } = context;
  return {
    id: "settings",
    title: t("popup_settings"),
    async draw(error) {
      const [status, { settings, save, option }] = await Promise.all([readStatus(), readSettings(context)]);
      const listed = listedAccounts(status);
      const modes = modeSwitch({
        minimal: settings.minimalMode,
        choose: (minimal) => void save({ minimalMode: minimal }).catch((failure) => pages.redraw(messageOf(failure))),
      });
      const manage = h("button", { class: "link", type: "button", textContent: t("popup_manage") });
      manage.addEventListener("click", () => context.openSetup("accounts"));
      const companion = showsCompanion(status) ? companionLabel(status) : undefined;
      return present([
        errorLine(error),
        group([
          modes,
          linkRow(t("popup_what_to_suggest"), () => void pages.open(suggestPage(context)), { opens: "suggest" }),
          linkRow(t("popup_browser_suggestions"), () => void pages.open(browserPage(context)), { opens: "browser" }),
        ]),
        group(
          [
            ...listed.map((account) =>
              linkRow(account.label, () => void pages.open(accountPage(context, account)), {
                lead: providerTile(account.provider),
                detail: account.detail,
                value: stateText(account),
                opens: `account:${account.id}`,
              }),
            ),
          ],
          t("popup_accounts"),
          manage,
        ),
        saveToRows(pages, listed, settings, save),
        // not where the provider asks itself (Apple Passwords), nor for all accounts, whose card always asks
        settings.saveNewLoginsTo !== SAVE_TO_ALL &&
          defaultAccount(listed, "login", settings.saveNewLoginsTo)?.capabilities.asksBeforeSaving === false &&
          group([option("saveWithoutAsking", t("popup_save_without_asking"), t("popup_save_without_asking_detail"))]),
        companion
          ? group([
              linkRow(t("companion_app"), () => context.openCompanion(companion.link), {
                lead: h("img", { class: "tile", src: "/icon/48.png", alt: "" }),
                // what's left to do with it; once it's all set up, the row just opens it
                detail: companion.ready ? undefined : companion.label,
              }),
            ])
          : null,
        reportProblem(),
      ]);
    },
  };
}

/** Where new items of each kind go, when more than one account could take them. */
function saveToRows(
  pages: Pages,
  listed: AccountView[],
  settings: Settings,
  save: (values: Partial<Settings>) => Promise<void>,
) {
  const rows = SAVE_KINDS.flatMap((kind) => {
    const setting = SAVE_TO_SETTING[kind];
    const choices = saveToChoices(listed, kind, settings[setting]);
    if (!choices) return [];
    const { shown, all, value } = choices;
    const twin = (a: AccountView) => listed.some((b) => b !== a && b.label === a.label);
    const options = shown.map((a) => {
      const name = twin(a) && a.detail ? `${a.label} (${a.detail})` : a.label;
      const text = savesHere(a, kind) ? name : t("account_not_available_here", { account: name });
      return h("option", { value: a.id, textContent: text });
    });
    if (all) options.push(h("option", { value: SAVE_TO_ALL, textContent: t("save_to_all_accounts") }));
    const label = SAVE_TO_LABEL[kind];
    return [
      selectRow(pages, label, label, options, value, async (picked) => {
        await save({ [setting]: picked });
        // whether new logins can be saved without asking depends on where they go
        if (kind === "login") await pages.redraw();
      }),
    ];
  });
  return rows.length > 0 ? group(rows) : null;
}

/** What suggestions hold. */
function suggestPage(context: SettingsContext): Page {
  const { pages } = context;
  return {
    id: "suggest",
    title: t("popup_what_to_suggest"),
    async draw(error) {
      const [status, { settings, save, option }] = await Promise.all([readStatus(), readSettings(context)]);
      // the menu needs it only without the companion app, but only icloud.com knows a site's addresses
      const iCloud = underRow(t("popup_icloud_sign_in"), async () => {
        await send({ type: "open-icloud" });
        window.close();
      });
      iCloud.hidden = true;
      const offerICloud = async (on: boolean) => {
        iCloud.hidden = !on || !(await send({ type: "icloud-signed-out" }).catch(() => false));
      };
      void offerICloud(settings.hideMyEmail);
      const apple = codeAccount(status);
      const emails = apple && usable(apple) && showsCompanion(status);
      const ready = appleOptionsUsable(status);
      const companion = companionLabel(status);
      return present([
        errorLine(error),
        group([
          option("inlineMenu", t("popup_saved_passwords")),
          option("oneTimeCodes", t("popup_codes")),
          // only with a password manager that keeps cards (Apple Passwords doesn't)
          status.accounts.some((a) => a.capabilities.cards) && option("cards", t("popup_cards")),
          option("generatePasswords", t("popup_generate"), t("popup_generate_detail")),
        ]),
        group([
          switchRow(pages, {
            control: "hideMyEmail",
            label: t("hide_my_email"),
            detail: t("popup_hide_my_email_detail"),
            checked: settings.hideMyEmail,
            flip: async (on) => {
              if (on && !(await requestHideMyEmailConsent())) return false;
              await save({ hideMyEmail: on });
              void offerICloud(on);
              return true;
            },
          }),
          iCloud,
          emails && option("suggestEmails", t("popup_email_suggestions"), t("popup_email_suggestions_detail"), !ready),
          emails && !ready && underRow(companion.label, () => context.openCompanion(companion.link)),
        ]),
      ]);
    },
  };
}

/** What the browser suggests by itself, over ours. */
function browserPage(context: SettingsContext): Page {
  const { pages } = context;
  return {
    id: "browser",
    title: t("popup_browser_suggestions"),
    async draw(error) {
      const { settings, save } = await readSettings(context);
      // asked of the browser, not kept by us: it's the browser's own switch (src/browser-passwords.ts)
      const off = await browserPasswordsOff().catch(() => false);
      // Firefox lists passkeys over our menu too (#68), but has no address list to hide. One switch for
      // both: they were two once, so they can differ until it's flipped. In minimal mode a click in the
      // field is the browser's, so its lists show as usual (see browser-lists.content.ts): no switch then.
      const lists: ("hidePasskeyList" | "hideAddressList")[] = import.meta.env.FIREFOX
        ? ["hidePasskeyList"]
        : ["hidePasskeyList", "hideAddressList"];
      const hidden = lists.filter((key) => settings[key]).length;
      return present([
        errorLine(error),
        group([
          !settings.minimalMode &&
            switchRow(pages, {
              control: "lists",
              label: import.meta.env.FIREFOX ? t("popup_passkeys") : t("popup_passkeys_addresses"),
              detail: t("popup_passkeys_detail"),
              checked: hidden === lists.length,
              mixed: hidden > 0 && hidden < lists.length,
              flip: (on) => save(Object.fromEntries(lists.map((key) => [key, on]))),
            }),
          switchRow(pages, {
            control: "browserPasswordsOff",
            label: t("bp_turn_off_manager"),
            checked: off,
            flip: async (on) => {
              if (!on) return turnOnBrowserPasswords();
              const result = await turnOffBrowserPasswords();
              if (result === "refused") throw new Error(t("bp_refused"));
              return result !== "declined";
            },
          }),
        ]),
      ]);
    },
  };
}

// --- an account ----------------------------------------------------------------------------------

const LOCK_AFTER: [minutes: number, label: () => string][] = [
  [0, () => t("popup_lock_when_quits")],
  [5, () => tn("popup_lock_after_minutes", 5)],
  [15, () => tn("popup_lock_after_minutes", 15)],
  [60, () => t("popup_lock_after_hour")],
];

/** An account: what it is, what can be done with it now, and its options. */
export function accountPage(context: SettingsContext, { id, label }: AccountView): Page {
  const { pages } = context;
  return {
    id: `account:${id}`,
    title: label,
    titled: true,
    async draw(error) {
      const status = await readStatus();
      const account = status.accounts.find((a) => a.id === id);
      // removed meanwhile, on the setup page
      if (!account) return undefined;
      const save = async (values: Partial<AccountView["settings"]>) => {
        await send({ type: "set-account-settings", account: id, settings: values });
      };
      const option = (key: AccountToggle, label: string, detail?: string, disabled = false) =>
        switchRow(pages, {
          control: key,
          label,
          ...(detail ? { detail } : {}),
          disabled,
          checked: account.settings[key] ?? false,
          flip: (on) => save({ [key]: on }),
        });
      const { capabilities } = account;
      const works = usable(account);
      const { lockOptions } = capabilities;
      return present([
        accountHead(context, account),
        errorLine(error),
        works && group(quickUnlockRows(context, status, account, option)),
        works &&
          lockOptions &&
          group([
            // Firefox's idle API never reports "locked", so the option would do nothing there
            !import.meta.env.FIREFOX &&
              option("lockOnScreenLock", t("popup_lock_when_computer_locks", { computer: context.computer() })),
            capabilities.lockAfterIdle && lockAfterRow(pages, account, save),
          ]),
        // its passkeys offered on sites, and new ones saved to it (docs/passkeys.md)
        works &&
          capabilities.passkeys &&
          group([option("passkeys", t("popup_account_passkeys"), t("popup_account_passkeys_detail"))]),
        works && capabilities.openApp && group([openAppRow(context, account)]),
      ]).filter((node) => !(node instanceof HTMLElement && node.matches(".rows:empty")));
    },
  };
}

/** Its tile and name, with its state and email under them, and the one thing to do with it now. */
function accountHead(context: SettingsContext, account: AccountView) {
  // the state first: an email cut short says enough, a state cut short doesn't
  const detail = [stateText(account), account.detail].filter(Boolean).join(" · ");
  // (a sole account's Lock is the popup's own, in the bar; here it does the same)
  const offered = accountAction(account);
  const button = (kind: "primary" | "secondary", label: string, run: () => void) => {
    const element = h("button", { class: kind, type: "button", textContent: label });
    element.addEventListener("click", run);
    return element;
  };
  const action = {
    lock: () => button("secondary", t("lock"), () => context.lock(account)),
    unlock: () => button("primary", t("unlock"), () => context.unlock(account)),
    "sign-in": () => button("primary", t("sign_in"), () => context.openSetup(offered.route ?? "accounts")),
    "set-up": () => button("primary", t("set_up"), () => context.openSetup(offered.route ?? "accounts")),
  }[offered.action];
  return h(
    "div",
    { class: "account-head" },
    providerTile(account.provider, "large"),
    h(
      "span",
      { class: "text" },
      h("span", { class: "name", textContent: account.label }),
      detail ? h("span", { class: "detail", textContent: detail, dir: "auto" }) : null,
    ),
    action(),
  );
}

/**
 * Unlocking with Touch ID or the Mac's password, named for what this Mac has: Apple Passwords' needs
 * the companion app with Accessibility; Bitwarden's only its agent. Without the app the switch is there, greyed out over what gets it: easy to find, but
 * never a switch that does nothing.
 */
function quickUnlockRows(
  context: SettingsContext,
  status: Status,
  account: AccountView,
  option: (key: AccountToggle, label: string, detail?: string, disabled?: boolean) => Node,
): (Node | false)[] {
  if (!showsCompanion(status) || account.unlock.kind === "in-app") return [];
  const { label, link } = companionLabel(status);
  const get = () => underRow(label, () => context.openCompanion(link));
  if (account.unlock.kind === "pairing-code") {
    const ready = appleOptionsUsable(status);
    // (without a password on the Mac, macOS can't check anything)
    const cant = status.userCheck === "none";
    const by = asksFor(status.userCheck);
    const label = {
      "touch-id": t("popup_touch_id_unlock"),
      "mac-password": t("popup_mac_password_unlock"),
      either: t("popup_either_unlock"),
    }[by ?? "either"];
    const detail = cant ? t("popup_mac_no_password") : t("popup_touch_id_unlock_detail");
    return [option("touchId", label, detail, !ready || cant), !ready && get()];
  }
  const labels = {
    "touch-id": t("popup_touch_id_unlock"),
    "mac-password": t("popup_mac_password_unlock"),
    either: t("popup_either_unlock"),
    also: t("popup_also_mac_password"),
  };
  const details = {
    works: t("popup_touch_id_detail"),
    anyone: t("mac_password_warning"),
    away: t("touch_id_away"),
    "cant-check": t("popup_mac_no_password"),
    browser: t("popup_touch_id_browser"),
    outdated: t("popup_touch_id_outdated"),
    "unlock-first": t("popup_touch_id_unlock_first"),
  };
  const switches = quickUnlockSwitches(account, status.companionUnlockKeys, status.userCheck);
  const [first] = switches;
  const needsApp =
    first !== undefined && first.disabled && (first.detail === "outdated" || !companionAction(status).running);
  return [
    ...switches.map((s) =>
      switchRow(context.pages, {
        control: s.control,
        label: labels[s.label],
        detail: details[s.detail],
        disabled: s.disabled,
        checked: s.checked,
        flip: async (on) => {
          await send({ type: "set-account-settings", account: account.id, settings: { [s.control]: on } });
          // one switch changes what the other says, or whether it's there
          await context.pages.redraw();
        },
      }),
    ),
    needsApp && get(),
  ];
}

/** When an account the extension unlocks locks by itself. */
function lockAfterRow(
  pages: Pages,
  account: AccountView,
  save: (values: Partial<AccountView["settings"]>) => Promise<void>,
) {
  const options = LOCK_AFTER.map(([minutes, label]) => h("option", { value: String(minutes), textContent: label() }));
  const current = account.settings.lockAfterMinutes;
  if (!LOCK_AFTER.some(([minutes]) => minutes === current)) {
    options.push(h("option", { value: String(current), textContent: tn("popup_lock_after_minutes", current) }));
  }
  const label = t("lock_account", { account: account.label });
  return selectRow(pages, t("lock"), label, options, String(current), (minutes) =>
    save({ lockAfterMinutes: Number(minutes) }),
  );
}

/** Its app or web vault, at the tab's site. (Apple's opens at the site's entry; Bitwarden's searches for it.) */
function openAppRow(context: SettingsContext, account: AccountView) {
  return linkRow(
    t("open_account", { account: account.label }),
    async () => {
      const tabId = context.tabId();
      await send({ type: "open-passwords-app", account: account.id, ...(tabId === undefined ? {} : { tabId }) }).catch(
        () => {},
      );
      window.close();
    },
    { end: icon(OPEN) },
  );
}
