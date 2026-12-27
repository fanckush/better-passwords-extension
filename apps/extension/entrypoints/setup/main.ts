import "./style.css";
import { localizeBitwarden } from "@/src/accounts/bitwarden/words.ts";
import type { ProviderId } from "@/src/accounts/providers.ts";
import {
  SAVE_KINDS,
  SAVE_TO_ALL,
  SAVE_TO_LABEL,
  SAVE_TO_SETTING,
  savesHere,
  saveToChoices,
} from "@/src/accounts/save-to.ts";
import type { AccountView } from "@/src/accounts/types.ts";
import { browserPasswordsOff } from "@/src/browser-passwords.ts";
import { localizePage, t, tn } from "@/src/i18n.ts";
import { type Settings, type Status, send } from "@/src/messages.ts";
import { type Platform, platform } from "@/src/platform.ts";
import {
  appleOf as apple,
  appleIsFirst,
  asksHowToUnlock,
  listedAccounts as connected,
  rowState,
  startScreen,
  usable,
  watchesApple,
} from "@/src/setup/screens.ts";
import { applySystemAccent } from "@/src/ui/accent.ts";
import { bitwardenSignIn } from "@/src/ui/bitwarden-sign-in.ts";
import { unlockChoice } from "@/src/ui/bitwarden-unlock.ts";
import { browserPasswordsStep } from "@/src/ui/browser-passwords.ts";
import { h } from "@/src/ui/h.ts";
import { CHECK, CHEVRON_BACK, icon } from "@/src/ui/icons.ts";
import { modeChooser } from "@/src/ui/modes.ts";
import { providerPicker, providerTile } from "@/src/ui/providers.ts";
import { reportProblem } from "@/src/ui/report.ts";
import { setupFlow } from "@/src/ui/setup.ts";
import { animateSteps } from "@/src/ui/steps.ts";
import { strongboxSetup } from "@/src/ui/strongbox-setup.ts";
import { reorderHandle } from "./reorder.ts";

// Setting up and managing password managers, in a tab of its own: opened on install, from the
// inline menu's "Set Up Better Passwords", and from the popup's "Manage…". It lists the accounts
// (to put in order, pick the one new logins go to, remove, or sign in again) above those that can
// be added; before any, it's a welcome. The address can name a setup to start with: #apple,
// #bitwarden, #bitwarden=<account> to sign in again, or #browser-passwords (from the inline menu).
// Each setup (Apple's flow, src/ui/setup.ts, or Bitwarden's sign-in) ends back on the list, the
// first one by way of choosing how suggestions appear and turning off the browser's own password
// manager.

localizePage();
localizeBitwarden();
applySystemAccent();

const page = document.getElementById("page") as HTMLElement;

/** This computer's platform, known before anything is shown (render): the picker offers what works here. */
let os: Platform = "mac";
animateSteps(page);

/**
 * Typing Apple's code happens in the popup, at the top right, where macOS's code window (centred on
 * the screen, always on top) doesn't cover it. The popup opens to just the code box, and closes
 * once it's right; this page then carries on by itself. Where the popup can't open, the background
 * opens a small window instead.
 */
async function unlockInPopup(account: string | undefined) {
  const id = account ?? apple(await send({ type: "get-status" }).catch(() => undefined))?.id;
  if (id) await send({ type: "open-unlock", account: id, only: true }).catch(() => {});
}

async function closeTab() {
  const tab = await browser.tabs.getCurrent();
  if (tab?.id !== undefined) await browser.tabs.remove(tab.id);
  else window.close();
}

/**
 * Shows a password manager's setup, with a Back button when the user came from the list: back a
 * step within the setup (`stepBack`, false at its first step), else to the list. Every setup gets
 * the same one, in the same place; it hides itself once connected (CSS: the flow's check badge),
 * since there's nothing to go back to then.
 */
function showFlow(flow: HTMLElement, toAccounts?: () => unknown, stepBack: () => boolean = () => false) {
  if (!toAccounts) return page.replaceChildren(flow);
  const button = h("button", { class: "back", type: "button" }, icon(CHEVRON_BACK), t("back"));
  button.addEventListener("click", () => {
    if (stepBack()) return;
    void toAccounts();
  });
  page.replaceChildren(button, flow);
}

/**
 * The list again, as things are now; `added`: the account just set up, which it points out. The
 * first password manager set up (`first`) asks how suggestions should appear before that.
 */
async function toAccounts(added?: string, first = false) {
  history.replaceState(null, "", "#accounts");
  const [status, settings] = await Promise.all([
    send({ type: "get-status" }).catch(() => undefined),
    send({ type: "get-settings" }).catch(() => undefined),
  ]);
  if (first && added) return showModes(status, settings, added);
  showAccounts(status, added, settings);
}

/**
 * How suggestions should appear: automatic (recommended) or minimal, each card showing its mode at
 * work. A choice is saved as it's made; the popup changes it later.
 */
function showModes(status: Status | undefined, settings: Settings | undefined, added: string) {
  const account = status?.accounts.find((a) => a.id === added)?.label ?? t("your_password_manager");
  const next = h("button", { class: "button primary", type: "button", textContent: t("continue") });
  next.addEventListener("click", () => void offerBrowserPasswords(added));
  page.replaceChildren(
    h(
      "div",
      { class: "setup modes" },
      h("div", { class: "badge" }, icon(CHECK)),
      h("h1", { textContent: t("setup_modes_title") }),
      h("p", { class: "lead", textContent: t("setup_modes_ready", { account }) }),
      modeChooser({
        minimal: settings?.minimalMode === true,
        choose: (minimal) => void send({ type: "set-settings", settings: { minimalMode: minimal } }).catch(() => {}),
      }),
      next,
    ),
  );
}

/** Then, unless it's off already, turning the browser's own password manager off; the user may skip it. */
async function offerBrowserPasswords(added: string) {
  const leave = () => void toAccounts(added);
  if (await browserPasswordsOff().catch(() => false)) return leave();
  page.replaceChildren(browserPasswordsStep({ off: false, leave, label: t("continue") }));
}

/**
 * Apple's setup, always with a way back to the list (hidden once connected): from the list, a
 * reopened tab, or a link straight to it, the user can still change their mind.
 */
async function showApple(status: Status | undefined, back: () => unknown = () => toAccounts()) {
  // removed earlier from this browser: added back, to be set up
  if (!apple(status)) status = await send({ type: "add-account", provider: "apple" });
  const account = apple(status);
  if (account?.state === "unlocked") return toAccounts(account.id);
  const first = appleIsFirst(status);
  const flow = await setupFlow(status, {
    next: { label: t("setup_unlock_now"), run: () => void unlockInPopup(account?.id) },
    done: () => void toAccounts(account?.id, first),
  });
  showFlow(flow.element, back, flow.back);
}

/** `first`: no password manager set up yet (not when signing in again to `account`). */
async function showBitwarden(account?: AccountView, back?: () => unknown, first = false) {
  const server = account ? await send({ type: "bitwarden-server", account: account.id }).catch(() => null) : null;
  const flow = bitwardenSignIn({
    ...(account
      ? {
          account: {
            id: account.id,
            ...(account.detail ? { email: account.detail } : {}),
            ...(server ? { server } : {}),
          },
        }
      : {}),
    done: (id) => void afterSignIn(id, first),
  });
  showFlow(flow.element, back, flow.back);
}

/**
 * Adding Strongbox; `first`: no password manager set up yet; `more`: it's here already, another
 * database is added. The databases picked come in as accounts.
 */
function showStrongbox(back: () => unknown, first: boolean, more = false) {
  const flow = strongboxSetup({ done: (added) => void toAccounts(added, first), more });
  showFlow(flow.element, back, flow.back);
}

/**
 * Signed in to Bitwarden: on a Mac that can check it's the user, how it should unlock from
 * now on (without the master password leads to the companion app if it isn't ready). Then on, as after any setup.
 */
async function afterSignIn(account: string, first: boolean) {
  const finish = () => void toAccounts(account, first);
  const status = await send({ type: "get-status" }).catch(() => undefined);
  if (!asksHowToUnlock(status, account)) return finish();
  const choice = unlockChoice({ account, check: status?.userCheck, done: finish });
  showFlow(choice.element, finish, choice.back);
}

/** What an account is called in the list, for screen readers: "Bitwarden me@example.com". */
const accountName = (account: AccountView) => [account.label, account.detail].filter(Boolean).join(" ");

/** An account in the list: what it is, and removing it (asked again in place, and easy to back out of). */
function accountRow(account: AccountView, added: boolean): HTMLElement {
  const state = rowState(account);
  const signedOut = state === "signed-out";
  const detail = h("span", { class: "provider-detail" });
  const actions = h("span", { class: "row-actions" });
  const row = h(
    "div",
    { class: added ? "managed added" : "managed", dataset: { account: account.id, provider: account.provider } },
    providerTile(account.provider),
    h("span", { class: "provider-text" }, h("span", { class: "name", textContent: account.label }), detail),
    actions,
  );
  const button = (label: string, kind: string, run: () => void) => {
    const b = h("button", { class: kind, type: "button", textContent: label });
    b.addEventListener("click", run);
    return b;
  };

  const idle = () => {
    row.classList.remove("confirming");
    const said = state === "signed-out" ? t("signed_out") : state === "unavailable" ? t("not_available") : "";
    detail.textContent = [said, account.detail].filter(Boolean).join(" · ");
    detail.hidden = !detail.textContent;
    const remove = button(t("remove"), "quiet", confirm);
    remove.setAttribute("aria-label", t("setup_remove_account", { account: accountName(account) }));
    actions.replaceChildren(
      ...(signedOut
        ? [button(t("sign_in"), "quiet accent", () => void showBitwarden(account, () => toAccounts()))]
        : []),
      ...(added ? [h("span", { class: "check", title: t("setup_added") }, icon(CHECK))] : []),
      remove,
    );
  };

  const confirm = () => {
    detail.textContent = t("setup_passwords_stay");
    detail.hidden = false;
    row.classList.add("confirming");
    const cancel = () => {
      stop.abort();
      idle();
    };
    // Escape, or a click anywhere else, backs out
    const stop = new AbortController();
    document.addEventListener("keydown", (e) => e.key === "Escape" && cancel(), { signal: stop.signal });
    document.addEventListener("pointerdown", (e) => !row.contains(e.target as Node) && cancel(), {
      signal: stop.signal,
    });
    const keep = button(t("cancel"), "quiet", cancel);
    actions.replaceChildren(
      keep,
      button(t("remove"), "quiet danger", async () => {
        stop.abort();
        await send({ type: "remove-account", account: account.id }).catch(() => {});
        await toAccounts();
      }),
    );
    keep.focus();
  };

  idle();
  return row;
}

/**
 * The accounts, in the user's order (logins are listed in it), each moved by the handle at its end;
 * below them, for each kind of item two or more of them save, where new ones go: the first in the
 * list until the user picks one (see defaultAccount).
 */
function managedList(
  accounts: AccountView[],
  added: string | undefined,
  settings: Settings | undefined,
): HTMLElement[] {
  const list = h("div", { class: "providers" });
  const pickers = SAVE_KINDS.map((kind) => {
    const setting = SAVE_TO_SETTING[kind];
    let saveTo = settings?.[setting] ?? "";
    const select = h("select", { id: `save-to-${kind}` });
    select.addEventListener("change", () => {
      saveTo = select.value;
      void send({ type: "set-settings", settings: { [setting]: saveTo } }).catch(() => {});
    });
    const label = h(
      "label",
      { class: "managed setting", htmlFor: `save-to-${kind}` },
      h("span", { textContent: SAVE_TO_LABEL[kind] }),
      select,
    );
    return { kind, select, label, saveTo: () => saveTo };
  });
  const saving = h("div", { class: "providers" }, ...pickers.map((p) => p.label));

  const inOrder = () =>
    [...list.children].flatMap((row) => accounts.filter((a) => a.id === (row as HTMLElement).dataset.account));
  const paint = () => {
    const ordered = inOrder();
    let shownAny = false;
    for (const { kind, select, label, saveTo } of pickers) {
      const choices = saveToChoices(ordered, kind, saveTo());
      const { shown, all, value } = choices ?? { shown: [], all: false, value: "" };
      label.hidden = !choices;
      shownAny ||= !label.hidden;
      const text = (a: AccountView, name: string) =>
        savesHere(a, kind) ? name : t("account_not_available_here", { account: name });
      // two of the same (two Bitwarden accounts): under its name, each by its email
      const groups = new Map<string, AccountView[]>();
      for (const a of shown) groups.set(a.label, [...(groups.get(a.label) ?? []), a]);
      select.replaceChildren(
        ...[...groups].map(([name, group]) =>
          group.length === 1 && group[0]
            ? h("option", { value: group[0].id, textContent: text(group[0], name) })
            : h(
                "optgroup",
                { label: name },
                ...group.map((a) => h("option", { value: a.id, textContent: text(a, a.detail ?? a.label) })),
              ),
        ),
        ...(all ? [h("option", { value: SAVE_TO_ALL, textContent: t("save_to_all_accounts") })] : []),
      );
      select.value = value;
    }
    saving.hidden = !shownAny;
  };
  const moved = () => {
    paint();
    void send({ type: "order-accounts", accounts: inOrder().map((a) => a.id) }).catch(() => {});
  };

  for (const account of accounts) {
    const row = accountRow(account, account.id === added);
    if (accounts.length > 1) row.append(reorderHandle(list, row, accountName(account), moved));
    list.append(row);
  }
  paint();
  return [list, saving];
}

/**
 * The accounts, then those that can be added, and "Done". With none yet it's the welcome: which
 * password manager. Apple set up meanwhile (the README's command) moves on to its flow.
 */
function showAccounts(status: Status | undefined, added?: string, settings?: Settings) {
  const accounts = connected(status);
  const minimal = settings?.minimalMode === true;
  const newest = accounts.find((a) => a.id === added);
  const hasStrongbox = accounts.some((a) => a.provider === ("strongbox" satisfies ProviderId));
  const notAdded = status?.strongboxNotAdded ?? 0;
  const picker = providerPicker({
    os,
    accounts,
    // added already: another of its databases, which says when Strongbox has some not added here
    details: hasStrongbox ? { strongbox: notAdded > 0 ? tn("sb_not_added", notAdded) : t("sb_another_database") } : {},
    choose: (id) => {
      const back = () => toAccounts();
      const setups: Record<ProviderId, () => unknown> = {
        apple: () => showApple(status, back),
        bitwarden: () => showBitwarden(undefined, back, accounts.length === 0),
        strongbox: () => showStrongbox(back, accounts.length === 0, hasStrongbox),
      };
      void setups[id]();
    },
  });
  let root: HTMLElement;
  if (accounts.length === 0) {
    root = h(
      "div",
      { class: "setup" },
      h("img", { class: "app-icon", src: "/icon/128.png", alt: "" }),
      h("h1", { textContent: t("welcome") }),
      h("p", { class: "lead", textContent: t("which_password_manager") }),
      picker,
      reportProblem(),
    );
  } else {
    const done = h("button", { class: "button primary", type: "button", textContent: t("done") });
    done.addEventListener("click", () => void closeTab());
    root = h(
      "div",
      { class: "setup" },
      h("img", { class: "app-icon", src: "/icon/128.png", alt: "" }),
      h("h1", { textContent: t("setup_password_managers") }),
      newest
        ? h("p", {
            class: "lead",
            textContent: minimal
              ? t("setup_ready_click_icon", { account: newest.label })
              : t("setup_ready_click_field", { account: newest.label }),
            attrs: { role: "status" },
          })
        : null,
      ...managedList(accounts, added, settings),
      h("h2", { textContent: t("setup_add_another") }),
      picker,
      done,
      reportProblem(),
    );
  }
  page.replaceChildren(root);

  // Apple connected while the user reads this: carry on with Apple's flow, which says so
  if (watchesApple(status)) {
    const timer = setInterval(async () => {
      if (!root.isConnected) return clearInterval(timer);
      const latest = await send({ type: "get-status" }).catch(() => undefined);
      if (!root.isConnected) return clearInterval(timer);
      if (usable(apple(latest))) {
        clearInterval(timer);
        void showApple(latest);
      }
    }, 1_500);
  }
}

async function render() {
  os = await platform();
  const status = await send({ type: "get-status" }).catch(() => undefined);
  const start = startScreen(status, location.hash);
  if (start.screen === "apple") return showApple(status);
  if (start.screen === "bitwarden") return showBitwarden(start.account, undefined, start.first);
  if (start.screen === "browser-passwords") {
    const off = await browserPasswordsOff().catch(() => false);
    page.replaceChildren(browserPasswordsStep({ off, leave: () => void closeTab(), label: t("done") }));
    return;
  }
  if (start.screen === "strongbox") {
    const accounts = connected(status);
    const more = accounts.some((a) => a.provider === ("strongbox" satisfies ProviderId));
    return showStrongbox(() => toAccounts(), accounts.length === 0, more);
  }
  // with where new logins go as picked, not the first account
  showAccounts(status, undefined, await send({ type: "get-settings" }).catch(() => undefined));
}

void render();
