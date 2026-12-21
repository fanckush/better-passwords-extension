import "./style.css";
import type { FoundLogin } from "@/src/accounts/registry.ts";
import {
  SAVE_KINDS,
  SAVE_TO_ALL,
  SAVE_TO_LABEL,
  SAVE_TO_SETTING,
  type SaveKind,
  savesHere,
  saveToChoices,
} from "@/src/accounts/save-to.ts";
import type { AccountView } from "@/src/accounts/types.ts";
import { HME_CONSENT_PORT, requestHideMyEmailConsent } from "@/src/aliases/icloud/consent.ts";
import { browserPasswordsOff, turnOffBrowserPasswords, turnOnBrowserPasswords } from "@/src/browser-passwords.ts";
import { askToClearClipboard } from "@/src/clipboard.ts";
import { qrText } from "@/src/codes/qr.ts";
import { isAdded, type SetupRow, setupName, setupRows } from "@/src/codes/rows.ts";
import { DISPLAY_NAME, FILL_MATCHES } from "@/src/config.ts";
import { localizePage, t, tn } from "@/src/i18n.ts";
import { lastUsedMark } from "@/src/menu/suggestions.ts";
import {
  type BankConnectionView,
  type CodeSetupView,
  type LoginsResult,
  type MenuMessage,
  type OneTimeCodesResult,
  POPUP_PORT,
  type ReportOpening,
  type SearchResult,
  type Settings,
  type Status,
  send,
} from "@/src/messages.ts";
import { computerName, platform } from "@/src/platform.ts";
import {
  appleOptionsUsable,
  bitwardenTouchId,
  type CompanionLink,
  companionAction,
  fingerprint,
  showsCompanion,
} from "@/src/popup/companion-offers.ts";
import { frontTabId } from "@/src/popup/front-tab.ts";
import {
  accountAction,
  accountState,
  appleSetupUnderWay,
  codeAccount,
  homeUnlocks,
  listedAccounts,
  screenFor,
  signedOut,
  touchIdFor,
  unlockStep,
  usable,
} from "@/src/popup/screens.ts";
import { appOnlySearch, offersAppSearch, searchResults } from "@/src/popup/search.ts";
import { reportWillAsk, requestReportConsent } from "@/src/report/consent.ts";
import type { Problem } from "@/src/report/types.ts";
import { applySystemAccent } from "@/src/ui/accent.ts";
import { appDiagram, FINGERPRINT, offersTouchId } from "@/src/ui/bitwarden-unlock.ts";
import { bindCodeInput } from "@/src/ui/code-input.ts";
import { h } from "@/src/ui/h.ts";
import {
  CHECK,
  CHEVRON_BACK,
  CHEVRON_DOWN,
  CHEVRON_FORWARD,
  icon,
  KEY,
  OPEN,
  OPEN_LOCK,
  PERSON,
  REFRESH,
  svgMarkup,
  TIMER,
} from "@/src/ui/icons.ts";
import { modeSwitch } from "@/src/ui/modes.ts";
import { providerBadge, providerPicker, providerTile } from "@/src/ui/providers.ts";
import { reportDetails, reportProblem } from "@/src/ui/report.ts";
import { fixedReport, reportOffer } from "@/src/ui/report-offer.ts";
import { reportPage, sentStep } from "@/src/ui/report-page.ts";
import { revealable } from "@/src/ui/reveal.ts";
import { appleSetupStarted, poll, setupFlow } from "@/src/ui/setup.ts";
import { offerSignInLogins } from "@/src/ui/sign-in-fill.ts";
import { animateSteps } from "@/src/ui/steps.ts";
import { allowableHost, covers, hostPattern, sitePattern } from "@/src/url-policy.ts";

localizePage();
applySystemAccent();

const app = document.getElementById("app") as HTMLElement;
animateSteps(app);
/** "Mac" or "PC": the computer showing Apple's code (set before the first screen). */
let computer = "Mac";
/** What's shown while a verification code is fetched: macOS asks for Touch ID, Windows nothing. */
let fetchingCode = t("confirm_touch_id_wait");

function show(...children: (Node | false | null | undefined)[]) {
  app.replaceChildren(...children.filter((c): c is Node => Boolean(c)));
}

function errorLine(message: string | undefined) {
  return message ? h("p", { class: "error", textContent: message }) : null;
}

/** The active tab, unless its page is off screen (see front-tab.ts). */
function activeTabId(): Promise<number | undefined> {
  return frontTabId({
    activeTab: async () => (await browser.tabs.query({ active: true, currentWindow: true }))[0],
    visibility: (tabId) =>
      browser.scripting
        .executeScript({ target: { tabId, frameIds: [0] }, func: () => document.visibilityState })
        .then(([frame]) => frame?.result as DocumentVisibilityState | undefined)
        .catch(() => undefined),
  });
}

const params = new URLSearchParams(location.search);
/** The account the inline menu asked to unlock (it opened this popup, or this window, for it). */
let unlockTarget = params.get("unlock") ?? undefined;
/**
 * Just the unlock, closing once unlocked: opened as a small window to unlock (where the popup
 * can't open), or opened by the setup page, whose own flow carries on once it's done. Only this
 * once: the popup opened again later is its usual self.
 */
let unlockOnly = unlockTarget !== undefined;
/**
 * Asked by the setup page, which offered Touch ID already: straight to the code. Or reopened after
 * Touch ID was dismissed: straight to the master password.
 */
const skipTouchId = params.get("only") === "1" || params.get("type") === "1";

/** Counts renders: one overtaken by a newer one (a lock while it loaded) draws nothing. */
let turn = 0;
/** The accounts unlocked as the screen shows them. */
let shownUnlocked = "";
const unlockedIds = (accounts: AccountView[]) =>
  accounts
    .filter((a) => a.state === "unlocked")
    .map((a) => a.id)
    .join();

async function refresh(error?: string) {
  const mine = ++turn;
  let status: Status;
  try {
    status = await send({ type: "get-status" });
  } catch (e) {
    return showRetry(messageOf(e));
  }
  if (mine !== turn) return;
  shownUnlocked = unlockedIds(status.accounts);
  // opened by the inline menu (or as a window) for one account: its unlock, open
  const screen = screenFor(status, { unlockTarget, unlockOnly });
  unlockTarget = undefined;
  if (screen.screen === "unlock-only") {
    expanded = screen.account.id;
    return showUnlockOnly(status, screen.account, error);
  }
  if (screen.screen === "close") return window.close();
  if (screen.screen === "setup") return showSetup(status);
  if (screen.expand) expanded = screen.expand;
  await showHome(status, mine, error);
}

// --- unlocking -----------------------------------------------------------------------------------
// One layout whatever is locked: the site's logins (of the accounts unlocked), then a card with a
// row per account still locked, then settings. A row opens in place to unlock (Apple's code box,
// Bitwarden's master password); with one account locked and nothing else, it's open already.

/**
 * The account whose unlock is open, if any. Remembered for a few minutes: the popup closes when the
 * user goes to look the master password up, and should be where they left it when they're back.
 */
let expanded: string | undefined;
const EXPANDED_KEY = "popupUnlock";
const REMEMBER_MS = 5 * 60_000;

async function rememberedUnlock(): Promise<string | undefined> {
  const stored = await browser.storage.session.get(EXPANDED_KEY).catch(() => ({}) as Record<string, unknown>);
  const saved = stored[EXPANDED_KEY] as { account: string; at: number } | undefined;
  return saved && Date.now() - saved.at < REMEMBER_MS ? saved.account : undefined;
}

function rememberUnlock(account: string | undefined) {
  const change = account
    ? browser.storage.session.set({ [EXPANDED_KEY]: { account, at: Date.now() } })
    : browser.storage.session.remove(EXPANDED_KEY);
  void change.catch(() => {});
}

/** Opens an account's unlock (from its row, or Accounts' Unlock button), and shows it. */
async function openUnlock(account: string | undefined) {
  expanded = account;
  rememberUnlock(account);
  await refresh();
  if (account) app.querySelector(".unlock-area")?.scrollIntoView({ block: "nearest" });
}

/** Unlocked: nothing stays open, and the popup shows what's there now. */
async function unlocked() {
  expanded = undefined;
  rememberUnlock(undefined);
  if (unlockOnly) return window.close();
  await refresh();
}

/** A row per account still locked (or signed out), the open one with its way to unlock. */
function unlockArea(status: Status, locked: AccountView[]): HTMLElement | null {
  if (locked.length === 0) return null;
  // one row alone has nothing to switch to: it's simply open
  const several = locked.length > 1;
  const card = h("div", { class: "card unlock-area" });
  for (const account of locked) {
    const open = account.id === expanded;
    const label = signedOut(account)
      ? t("sign_in_to_account", { account: account.label })
      : t("unlock_account", { account: account.label });
    const text = h(
      "span",
      { class: "unlock-text" },
      h("span", { class: "unlock-name", textContent: label }),
      account.detail ? h("span", { class: "unlock-detail", textContent: account.detail }) : null,
    );
    const toggles = several || !open;
    const head = toggles
      ? h(
          "button",
          { class: "unlock-row", type: "button", ariaExpanded: String(open) },
          providerTile(account.provider),
          text,
          chevron(open ? CHEVRON_DOWN : CHEVRON_FORWARD),
        )
      : h("div", { class: "unlock-row" }, providerTile(account.provider), text);
    head.addEventListener("click", () => {
      if (!toggles) return;
      if (signedOut(account)) return void openSetup(`bitwarden=${account.id}`);
      void openUnlock(open ? undefined : account.id);
    });
    card.append(head);
    if (open && !signedOut(account)) {
      const body = h("div", { class: "unlock-body" });
      card.append(body);
      if (account.unlock.kind === "password") passwordUnlock(account, body, undefined, status);
      else if (account.unlock.kind === "in-app") appUnlock(account, account.unlock.app, body);
      else void codeUnlock(status, account, body);
    }
  }
  return card;
}

function chevron(path: string) {
  const svg = icon(path);
  svg.classList.add("chevron");
  return svg;
}

/**
 * Just the unlock: the small window Firefox opens to unlock (it can't open the popup by itself), or
 * the popup the setup page opened to type the code.
 */
function showUnlockOnly(status: Status, account: AccountView, error?: string) {
  show(h("h1", { textContent: DISPLAY_NAME }), errorLine(error), unlockArea(status, [account]), reportProblem());
  focusUnlock();
}

function focusUnlock() {
  requestAnimationFrame(() => app.querySelector<HTMLInputElement>(".unlock-body input")?.focus());
}

/** Bitwarden accounts whose next password unlock turns Touch ID on (asked from the fingerprint). */
const touchIdAfterUnlock = new Set<string>();

function passwordUnlock(account: AccountView, body: HTMLElement, error?: string, status?: Status) {
  // with the companion app, Touch ID first, once; the password stays the other way in
  if (unlockStep(status ?? { accounts: [] }, account, touchIdTried) === "touch-id") {
    touchIdTried = true;
    return void passwordTouchIdUnlock(account, body);
  }
  const input = h("input", {
    class: "password",
    type: "password",
    autocomplete: "current-password",
    ariaLabel: t("master_password"),
    placeholder: t("master_password"),
    required: true,
  });
  const submit = h("button", { class: "primary", type: "submit", textContent: t("unlock") });
  const form = h("form", { class: "unlock" }, revealable(input), submit);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    input.disabled = submit.disabled = true;
    submit.textContent = t("unlocking");
    try {
      await send({
        type: "unlock-with-password",
        account: account.id,
        password: input.value,
        ...(touchIdAfterUnlock.has(account.id) ? { turnOnTouchId: true } : {}),
      });
      touchIdAfterUnlock.delete(account.id);
      await unlocked();
    } catch (e) {
      passwordUnlock(account, body, messageOf(e), status);
      body.querySelector("input")?.focus();
    }
  });
  // the master password may be saved in another password manager already
  offerSignInLogins(
    { password: input },
    {
      for: () => ({ account: account.id }),
      prefer: () => account.detail,
      onError: (e) => passwordUnlock(account, body, messageOf(e), status),
    },
  );
  const problem = errorLine(error);
  const panel = h("div", { class: "touch-id-offer", hidden: true });
  body.replaceChildren(form, ...(problem ? [problem] : []), panel);
  void fingerprintButton(account, body, status).then((button) => {
    if (button && form.isConnected) form.insertBefore(button, submit);
  });
}

/**
 * The fingerprint next to the master password: Touch ID unlocks when it's on; otherwise it shows,
 * in place, what Touch ID needs (one unlock with the password, or the companion app). None where
 * Touch ID can't work here (no fingerprint, a browser the app won't serve, not a Mac).
 */
async function fingerprintButton(
  account: AccountView,
  body: HTMLElement,
  status: Status | undefined,
): Promise<HTMLButtonElement | null> {
  let keys = status?.companionUnlockKeys;
  // whether the user still wants the app offered: asked only when it would be
  const hintOn =
    offersTouchId(keys) && keys !== "ready"
      ? ((await send({ type: "get-settings" }).catch(() => undefined))?.companionTouchIdHint ?? false)
      : true;
  const offer = fingerprint(account, keys, hintOn);
  if (offer === undefined) return null;
  const glyph = svgMarkup("0 0 24 24", FINGERPRINT);
  glyph.classList.add("fingerprint-glyph");
  const button = h("button", { class: "fingerprint", type: "button", title: "Touch ID" }, glyph);
  button.setAttribute("aria-label", t("unlock_with_touch_id"));
  button.addEventListener("click", () => {
    if (offer === "unlock") return void passwordTouchIdUnlock(account, body);
    const panel = body.querySelector<HTMLElement>(".touch-id-offer");
    if (!panel) return;
    if (!panel.hidden) {
      panel.hidden = true;
      button.ariaExpanded = "false";
      return;
    }
    button.ariaExpanded = "true";
    // the app can keep a key: it needs the account's, which this unlock opens
    const arm = () => {
      touchIdAfterUnlock.add(account.id);
      button.classList.add("armed");
      panel.replaceChildren(h("p", { textContent: t("popup_touch_id_password_once") }));
    };
    if (offer === "arm" || keys === "ready") arm();
    else if (typeof offer === "object") {
      panel.replaceChildren(...appOffer(offer, panel, button));
      // the app installed, set up or updated meanwhile: on to the password, without reopening
      const shown = panel.firstElementChild as HTMLElement;
      poll(shown, async () => {
        const latest = await send({ type: "check-unlock-keys" }).catch(() => undefined);
        if (latest !== "ready") return false;
        keys = latest;
        if (!panel.hidden) arm();
        return true;
      });
    }
    panel.hidden = false;
    body.querySelector<HTMLInputElement>("input.password")?.focus();
  });
  return button;
}

/**
 * Touch ID needs the companion app: what to do, first. How it works (the diagram) only for whoever
 * asks, under a disclosure.
 */
function appOffer(
  { needs, link }: { needs: "finish-setup" | "update" | "app"; link: CompanionLink },
  panel: HTMLElement,
  button: HTMLElement,
): Node[] {
  const label = { "finish-setup": t("finish_setting_up"), update: t("update_available"), app: t("get_companion_app") };
  const get = h("button", { class: "secondary", type: "button", textContent: label[needs] });
  get.addEventListener("click", () => void openCompanion(link));
  const never = h("button", { class: "link", type: "button", textContent: t("dont_show_again_button") });
  never.addEventListener("click", () => {
    panel.hidden = true;
    button.remove();
    void send({ type: "set-settings", settings: { companionTouchIdHint: false } }).catch(() => {});
  });
  const what = {
    "finish-setup": t("popup_touch_id_finish_setup"),
    update: t("popup_touch_id_needs_latest_app"),
    app: t("popup_touch_id_needs_app"),
  }[needs];
  const how = h(
    "details",
    { class: "how" },
    h("summary", {}, chevron(CHEVRON_FORWARD), t("how_it_works")),
    appDiagram(),
    h("p", { textContent: t("mac_app_connects_touch_id") }),
  );
  return [h("p", { textContent: what }), h("div", { class: "actions" }, never, get), how];
}

async function passwordTouchIdUnlock(account: AccountView, body: HTMLElement) {
  body.replaceChildren(h("p", { class: "hint", textContent: t("confirm_touch_id") }));
  try {
    await send({ type: "unlock-with-touch-id", account: account.id });
    await unlocked();
  } catch (e) {
    // the password box, with what went wrong, and Touch ID gone if it turned itself off
    await refresh(messageOf(e));
    focusUnlock();
  }
}

/** Touch ID is tried once per popup: after it's dismissed, the code box. */
let touchIdTried = skipTouchId;

async function codeUnlock(status: Status, account: AccountView, body: HTMLElement) {
  // locked or disconnected: start unlocking right away, saving the user a click
  const awaitingCode = account.state === "unlocking";
  if (unlockStep(status, account, touchIdTried) === "touch-id") {
    touchIdTried = true;
    return touchIdUnlock(status, body);
  }
  // a fresh code even if one is still valid: the user may have closed Apple's window since, and
  // nothing tells us
  codeRequest = popupSettled().then(() => send({ type: "request-code", fresh: true }));
  const input = codeEntry(status, body, awaitingCode ? account.error : undefined);
  try {
    await codeRequest;
  } catch (e) {
    if (body.isConnected) codeEntry(status, body, messageOf(e));
    return;
  }
  // Apple's code window can take the keyboard as it opens (on Windows it opens slowly, and only
  // then does the helper answer), so give it back to the box, unless the user is typing already
  if (input.isConnected && !input.disabled && input.value === "") {
    window.focus();
    input.focus();
  }
}

/**
 * An account its app unlocks (Strongbox): its window comes forward to unlock there, and the
 * popup follows (the status says when it's unlocked). Nothing is typed here.
 */
function appUnlock(account: AccountView, app: string, body: HTMLElement, error = account.error) {
  const waiting = account.state === "unlocking";
  const go = h("button", {
    class: "button primary",
    type: "button",
    textContent: t("unlock_in_app", { app }),
  });
  go.addEventListener("click", async () => {
    go.disabled = true;
    try {
      await send({ type: "unlock-in-app", account: account.id });
    } catch (e) {
      if (body.isConnected) appUnlock(account, app, body, messageOf(e));
      return;
    }
    if (body.isConnected) appUnlock({ ...account, state: "unlocking" }, app, body, undefined);
  });
  body.replaceChildren(
    ...(error ? [h("p", { class: "error", textContent: error })] : []),
    ...(waiting ? [h("p", { class: "hint", textContent: t("menu_finish_in_app", { app }) })] : []),
    go,
  );
}

async function touchIdUnlock(status: Status, body: HTMLElement) {
  body.replaceChildren(h("p", { class: "hint", textContent: t("confirm_touch_id_enters_code") }));
  try {
    await send({ type: "unlock-with-touch-id" });
    await unlocked();
  } catch (e) {
    // the code is on screen either way, so typing it still works
    codeEntry(status, body, messageOf(e));
  }
}

async function openSetup(route: string) {
  await browser.tabs.create({ url: browser.runtime.getURL(`/setup.html#${route}`) });
  window.close();
}

/** The pending request for a code; a code typed meanwhile is checked once it's done. */
let codeRequest: Promise<unknown> = Promise.resolve();

/**
 * Resolves once the popup has the keyboard and a moment has passed. Asked while the popup is
 * still opening, Apple's code window takes the keyboard from it; asked afterwards, it doesn't.
 * Never waits more than a second.
 */
function popupSettled(): Promise<void> {
  return new Promise((resolve) => {
    const done = setTimeout(resolve, 1_000);
    const settle = () => {
      clearTimeout(done);
      setTimeout(resolve, 300);
    };
    if (document.hasFocus()) settle();
    else window.addEventListener("focus", settle, { once: true });
  });
}

/** Set once this popup has shown the setup flow, so the first unlock after it says "all set". */
let settingUp = false;

/** `choose`: the picker, even with Apple's setup under way (the user went back to it). */
async function showSetup(status: Status, choose = false) {
  settingUp = true;
  // Apple's setup under way (or done moments ago, or blocked here): its flow says where it's at
  if (appleSetupUnderWay(status, appleSetupStarted()) && !choose) return showAppleSetup(status);
  const picker = h(
    "div",
    { class: "setup" },
    h("img", { class: "app-icon", src: "/icon/128.png", alt: "" }),
    h("h1", { textContent: t("welcome") }),
    h("p", { class: "lead", textContent: t("which_password_manager") }),
    providerPicker({
      os: await platform(),
      // every provider: the picker shows only while none is usable, and Apple's flow takes over above
      accounts: [],
      choose: (id) => {
        // Apple's setup fits here; the others' happen in a tab (signing in to Bitwarden: the popup
        // closes while the user fetches a code)
        if (id === "apple") void showAppleSetup(status);
        else void openSetup(id);
      },
    }),
    reportProblem(),
  );
  show(picker);

  // Apple connected meanwhile (the Terminal command, say), or found blocked: its flow says so
  const timer = setInterval(async () => {
    const latest = await send({ type: "get-status" }).catch(() => undefined);
    if (!picker.isConnected) return clearInterval(timer);
    const apple = latest?.accounts.find((a) => a.provider === "apple");
    if (latest && apple && apple.state !== "needs-setup") {
      clearInterval(timer);
      void showAppleSetup(latest);
    }
  }, 1_500);
}

/**
 * Apple's setup flow, always with a way back to the picker: whether the user came from it or the
 * popup reopened on a setup under way, they can change their mind (Bitwarden instead, say). Hidden
 * once connected (CSS: the flow's check badge).
 */
async function showAppleSetup(status: Status) {
  // removed earlier from this browser: added back, to be set up
  if (!status.accounts.some((a) => a.provider === "apple")) {
    status = await send({ type: "add-account", provider: "apple" });
  }
  const flow = await setupFlow(status, { next: { label: t("continue"), run: () => void refresh() } });
  const back = h("button", { class: "back", type: "button" }, icon(CHEVRON_BACK), t("back"));
  back.addEventListener("click", () => {
    if (flow.back()) return;
    void showSetup(status, true);
  });
  show(back, flow.element);
}

function showRetry(error: string) {
  const retry = h("button", { class: "primary", textContent: t("try_again") });
  retry.addEventListener("click", () => void refresh());
  show(
    h("h1", { textContent: DISPLAY_NAME }),
    errorLine(error),
    h("div", { class: "actions" }, retry),
    reportProblem(),
  );
}

/** The box for Apple's code, in its row's body; returns it. */
function codeEntry(status: Status, body: HTMLElement, error?: string): HTMLInputElement {
  const input = h("input", {
    class: "code",
    inputMode: "numeric",
    autocomplete: "one-time-code",
    ariaLabel: t("verification_code_field"),
  });
  const newCode = h("button", { class: "link", type: "button", textContent: t("show_code_again") });

  const submit = async (code: string) => {
    input.disabled = true;
    try {
      await codeRequest.catch(() => {});
      await send({ type: "verify-code", code });
      await unlocked();
    } catch (e) {
      // a wrong code burns the challenge, so ask the Mac for a fresh one
      await send({ type: "request-code", fresh: true }).catch(() => {});
      codeEntry(status, body, messageOf(e)).focus();
    }
  };

  bindCodeInput(input, (code) => void submit(code));
  newCode.addEventListener("click", async () => {
    await send({ type: "request-code", fresh: true }).catch((e) => codeEntry(status, body, messageOf(e)));
    input.value = "";
    input.focus();
  });

  let touchId: HTMLButtonElement | null = null;
  if (touchIdFor(status)) {
    touchId = h("button", { class: "link", type: "button", textContent: t("popup_enter_code_for_me") });
    touchId.addEventListener("click", () => void touchIdUnlock(status, body));
  }
  const companionHint =
    status.companion === "needs-setup" ? h("p", { class: "hint" }, t("popup_finish_companion_skip_code")) : null;

  const parts: (Node | null)[] = [
    h("p", {
      class: "hint",
      textContent: t("popup_enter_code", { computer }),
    }),
    input,
    errorLine(error),
    h("div", { class: "actions" }, newCode, touchId ?? h("span")),
    companionHint,
  ];
  // (the companion app's own section, right below, offers it: no second pitch here)
  body.replaceChildren(...parts.filter((n): n is Node => n !== null));
  // Apple's code window can take focus as it appears; take it back when the popup regains it
  const refocus = () => {
    if (input.isConnected && !input.disabled) input.focus();
    else window.removeEventListener("focus", refocus);
  };
  window.addEventListener("focus", refocus);
  requestAnimationFrame(refocus);
  return input;
}

async function showHome(status: Status, mine: number, error?: string) {
  const tabId = await activeTabId();
  const ready = status.accounts.filter(usable);
  const remembered = expanded ?? (await rememberedUnlock());
  const home = homeUnlocks(status, remembered);
  const { locked, anyUnlocked } = home;
  // one remembered that's no longer locked is forgotten
  if (remembered !== undefined && !locked.some((a) => a.id === remembered)) rememberUnlock(undefined);
  expanded = home.expanded;

  let result: LoginsResult = { logins: [] };
  try {
    if (tabId !== undefined && anyUnlocked) result = await send({ type: "list-logins", tabId });
  } catch (e) {
    error ??= messageOf(e);
  }
  // a local http page: filling there is up to the user (docs/local-http.md)
  const insecure = tabId === undefined ? null : await send({ type: "insecure-page", tabId }).catch(() => null);
  const allowLine = tabId !== undefined && insecure && !insecure.allowed ? allowInsecure(tabId, insecure.host) : null;
  // a site the user took the extension's access away from: the popup still fills there
  const blocked = tabId === undefined || insecure ? undefined : await blockedSite(tabId);
  const siteLine = blocked ? allowSite(blocked) : null;
  const serverLines = await blockedServers(ready);

  if (mine !== turn) return;

  // logins from more than one account: each icon carries its account's badge
  const from = new Set(result.logins.map((l) => l.account));
  const sources = from.size > 1 ? new Map(ready.map((a) => [a.id, a])) : undefined;
  let body: Node | null = null;
  const unlocked = ready.filter((a) => a.state === "unlocked");
  if (anyUnlocked) {
    let pageLogins: Node;
    if (!result.hostname) {
      pageLogins = allowLine ?? h("p", {}, t("popup_open_website"));
    } else if (result.logins.length === 0) {
      // with others locked, which were looked in
      const [only] = unlocked;
      pageLogins = h(
        "p",
        {},
        locked.length > 0 && unlocked.length === 1 && only
          ? t("no_saved_passwords_in", { site: result.hostname, account: only.label })
          : t("no_saved_passwords", { site: result.hostname }),
      );
    } else {
      pageLogins = loginList(tabId as number, result, sources);
    }
    if (result.insecure && tabId !== undefined) pageLogins = h("div", {}, pageLogins, stopInsecure(tabId));
    if (siteLine) pageLogins = h("div", {}, pageLogins, h("div", { class: "page-access-below" }, siteLine));
    // a bank's sign-in in a service's window on the page (docs/bank-connections.md), above the page's own
    const banks = tabId === undefined ? [] : await send({ type: "bank-connections", tabId }).catch(() => []);
    if (tabId !== undefined && banks.length > 0) {
      const bankSources = unlocked.length > 1 ? new Map(unlocked.map((a) => [a.id, a])) : undefined;
      pageLogins = h(
        "div",
        {},
        ...banks.map((bank) => bankSection(tabId, bank, bankSources)),
        // the page's own logins, told apart from the bank's
        h("h3", { textContent: t("popup_this_site") }),
        pageLogins,
      );
    }
    body = searchCard({ tabId, page: result, pageLogins, unlocked });
  }

  const justSetUp = settingUp;
  const allSet = justSetUp ? h("p", { class: "card padded all-set" }, icon(CHECK), t("popup_all_set")) : null;

  const hostname = result.hostname ?? (tabId === undefined ? undefined : await siteOf(tabId));
  const codes = tabId === undefined ? null : await oneTimeCodes(tabId, hostname, ready);
  const unconfirmed = await unconfirmedPasswords(tabId);
  const settings = await footer(status, tabId);
  const website = tabId === undefined ? undefined : await websiteOf(tabId);
  const news = await send({ type: "report-news", ...(tabId === undefined ? {} : { tabId }) }).catch(() => null);
  const offer =
    tabId !== undefined && website
      ? reportOffer(news ?? { failedFill: false }, () =>
          showReportPage(tabId, website, news?.failedFill ? "no-fill" : undefined),
        )
      : {};
  if (mine !== turn) return;
  if (justSetUp) settingUp = false;
  show(
    h("h1", { textContent: hostname ?? DISPLAY_NAME }),
    allSet,
    ...(news?.fixed ?? []).map(({ site }) =>
      fixedReport(site, () => void send({ type: "dismiss-fixed-report", site }).catch(() => {})),
    ),
    offer.top,
    extensionUpdate(status.extensionUpdate),
    codes?.section,
    body,
    codes?.add,
    // while locked there's no list to put it in
    anyUnlocked || !allowLine ? null : h("section", { class: "card" }, allowLine),
    anyUnlocked || !siteLine ? null : h("section", { class: "card" }, siteLine),
    ...serverLines.map((line) => h("section", { class: "card" }, line)),
    unconfirmed,
    errorLine(error),
    // built last: an open unlock asks for a code as it's made
    unlockArea(status, locked),
    // above the settings, a long list nobody scrolls past to say something's wrong
    offer.row,
    settings,
    offer.top || offer.row ? null : reportProblem(),
  );
  // the box to type in: the search, or the unlock that's open
  if (expanded !== undefined) focusUnlock();
  else app.querySelector<HTMLInputElement>(".search")?.focus();
}

/** The host of the website in the tab, which can be reported; undefined on the browser's own pages. */
async function websiteOf(tabId: number): Promise<string | undefined> {
  const tab = await browser.tabs.get(tabId).catch(() => undefined);
  const url = URL.canParse(tab?.url ?? "") ? new URL(tab?.url ?? "") : undefined;
  return url && /^https?:$/.test(url.protocol) ? url.hostname : undefined;
}

/** "Report this page": sends the developer a cleaned copy of its forms, or just a note (docs/reports.md). */
function showReportPage(tabId: number, site: string, problem?: Problem) {
  // read ahead: Send must ask Firefox's permission right in its click
  const details = reportDetails();
  const page = send({ type: "report-preview", tabId }).catch(() => []);
  // a screen still loading mustn't draw over this one
  turn++;
  show(
    reportPage({
      site,
      problem,
      page,
      willAsk: reportWillAsk().catch(() => false),
      send: async (chosen, note, copy) => {
        const allowed = copy ? requestReportConsent().catch(() => false) : true;
        // handed over before Firefox's prompt is answered: the popup may close under it
        const sent = Promise.all([details, copy]).then(([read, frames]) =>
          send({
            type: "report-page",
            tabId,
            problem: chosen,
            ...(note.trim() ? { note } : {}),
            details: read,
            ...(frames ? { frames } : {}),
          }),
        );
        sent.catch(() => {});
        return (await allowed) && (await sent);
      },
      back: () => void refresh(),
      done: () => window.close(),
    }),
  );
  app.querySelector<HTMLInputElement>(".report-choices input:checked, .report-choices input")?.focus();
}

/** Opened for a report: by the menu or a field's context menu, or to say how one ended (see ReportOpening). */
async function showReportOpening({ tabId, problem, outcome, followed }: ReportOpening) {
  const site = await websiteOf(tabId).catch(() => undefined);
  if (!site) return refresh();
  if (outcome === "sent") {
    const { parts, close } = sentStep(site, followed === true, () => window.close());
    show(h("div", { class: "report-screen" }, ...parts));
    return close.focus();
  }
  showReportPage(tabId, site, problem);
  if (outcome === "failed") app.prepend(errorLine(t("report_failed")) as HTMLElement);
}

/** What a small window was opened to report (its address says it). */
function reportInAddress(): ReportOpening | undefined {
  try {
    const opening = JSON.parse(params.get("report") ?? "null") as ReportOpening | null;
    return typeof opening?.tabId === "number" ? opening : undefined;
  } catch {
    return undefined;
  }
}

/** The tab's site, for the heading while nothing is unlocked to list its logins. */
async function siteOf(tabId: number): Promise<string | undefined> {
  const tab = await browser.tabs.get(tabId).catch(() => undefined);
  try {
    const url = new URL(tab?.url ?? "");
    return url.protocol === "https:" ? url.hostname : allowableHost(url.href);
  } catch {
    return undefined;
  }
}

/**
 * The tab's site as a match pattern, when it's one we fill on (https, this computer) but the user
 * took the extension's access to it away, in the browser's own site access settings.
 */
async function blockedSite(tabId: number): Promise<string | undefined> {
  const tab = await browser.tabs.get(tabId).catch(() => undefined);
  let pattern: string;
  try {
    pattern = sitePattern(new URL(tab?.url ?? ""));
  } catch {
    return undefined;
  }
  if (!FILL_MATCHES.some((match) => covers(match, pattern))) return undefined;
  return (await browser.permissions.contains({ origins: [pattern] }).catch(() => true)) ? undefined : pattern;
}

/** Allows the site again: the background puts the content scripts back in its open tabs. */
function allowSite(pattern: string) {
  const allow = h("button", { class: "primary", type: "button", textContent: t("allow") });
  allow.addEventListener("click", () => {
    // asked right in the click: browsers ask only while handling one
    void browser.permissions.request({ origins: [pattern] }).then(
      async (granted) => {
        if (granted) await refresh();
      },
      () => {},
    );
  });
  return h(
    "div",
    { class: "page-access" },
    h("span", { class: "avatar app" }, icon(KEY)),
    h("p", { textContent: t("popup_allow_site") }),
    allow,
  );
}

/** Signed-in accounts whose server the user took the extension's access away from (they can't sync). */
async function blockedServers(accounts: AccountView[]): Promise<Node[]> {
  const lines: Node[] = [];
  for (const account of accounts) {
    const { sites } = account;
    if (!sites?.length || account.state === "needs-setup") continue;
    if (await browser.permissions.contains({ origins: sites }).catch(() => true)) continue;
    const allow = h("button", { class: "primary", type: "button", textContent: t("allow") });
    allow.addEventListener("click", () => {
      void browser.permissions.request({ origins: sites }).then(
        async (granted) => {
          if (granted) await refresh();
        },
        () => {},
      );
    });
    lines.push(
      h(
        "div",
        { class: "page-access" },
        h("span", { class: "avatar app" }, icon(REFRESH)),
        h(
          "p",
          {},
          t("popup_allow_server", { account: account.label }),
          account.detail ? h("small", { textContent: account.detail }) : null,
        ),
        allow,
      ),
    );
  }
  return lines;
}

/**
 * On a local http page not allowed yet: the user may allow filling there, and the browser's own
 * prompt asks for the host (docs/local-http.md).
 */
function allowInsecure(tabId: number, host: string) {
  const allow = h("button", { class: "primary", type: "button", textContent: t("allow") });
  allow.addEventListener("click", () => {
    // told first: Firefox may close the popup as its prompt opens, and the background finishes then
    const asked = send({ type: "allow-insecure-host", tabId }).catch(() => undefined);
    // asked right in the click: browsers ask only while handling one
    void browser.permissions.request({ origins: [hostPattern(host)] }).then(
      async (granted) => {
        await asked;
        if (!granted) return;
        await send({ type: "allow-insecure-host", tabId }).catch(() => undefined);
        await refresh();
      },
      () => {},
    );
  });
  return h(
    "div",
    { class: "page-access" },
    h("span", { class: "avatar app" }, icon(OPEN_LOCK)),
    h("p", { textContent: t("popup_allow_insecure") }),
    allow,
  );
}

/** Below an allowed local http page's logins: it isn't secure, and filling there can stop. */
function stopInsecure(tabId: number) {
  const button = h(
    "button",
    { class: "login" },
    h("span", { class: "avatar app" }, icon(OPEN_LOCK)),
    loginName(t("stop_filling_here"), t("page_not_secure")),
  );
  button.addEventListener("click", async () => {
    await send({ type: "stop-insecure-host", tabId }).catch(() => undefined);
    await refresh();
  });
  return h("ul", { class: "logins insecure-stop" }, h("li", {}, button));
}

/** A downloaded version waits for the session to end; installing it now ends it. */
function extensionUpdate(version: string | undefined) {
  if (!version) return null;
  const install = h("button", { class: "primary", textContent: t("update") });
  install.addEventListener("click", () => {
    // the extension restarts before it can answer
    void send({ type: "install-update" }).catch(() => {});
    window.close();
  });
  return h(
    "section",
    { class: "card padded" },
    h("div", { class: "actions" }, h("span", { textContent: t("popup_version_available", { version }) }), install),
    h("p", { class: "hint" }, t("popup_updating_locks")),
  );
}

/** Logins shown before "Show more", so the settings below stay in view. */
const COLLAPSED = 3;

/** A login's round icon: its first letter, and its account's badge when several are unlocked. */
function avatar(username: string, source: AccountView | undefined) {
  return h(
    "span",
    { class: "avatar" },
    (username[0] ?? "?").toUpperCase(),
    source ? providerBadge(source.provider, source.label) : null,
  );
}

/** A login's name: its username, and the site it's saved for under it when that's worth saying. */
function loginName(username: string, site?: string) {
  const name = h("span", { class: "name", textContent: username || t("no_username"), dir: "auto" });
  if (site === undefined) return name;
  return h("span", { class: "name two-line" }, name, h("span", { class: "detail", textContent: site }));
}

/**
 * The page's logins. `chosen`: the login picked on the sign-in's previous step (listed first),
 * shown alone at first. `linked`: a login of another site the search linked to this tab, with its site.
 */
function loginList(
  tabId: number,
  { logins, chosen, linked, lastUsed }: LoginsResult,
  sources: Map<string, AccountView> | undefined,
) {
  const mark = lastUsedMark(logins, lastUsed);
  const items = logins.map(({ ref, username, account, site }) => {
    const source = sources?.get(account);
    const button = h(
      "button",
      {
        class: "login",
        title: source
          ? t("popup_fill_username_from", { username, account: source.label })
          : t("fill_username", { username }),
      },
      avatar(username, source),
      loginName(username, ref === linked ? site : undefined),
      ref === mark ? h("span", { class: "last-used", textContent: t("last_used") }) : null,
    );
    button.addEventListener("click", () => void fill(tabId, ref));
    return { ref, li: h("li", {}, button) };
  });

  const collapsed = chosen === undefined ? COLLAPSED : 1;
  // hiding a single login behind a button the same size as it saves nothing, unless it's to single
  // out the chosen one
  let expanded = chosen === undefined ? items.length <= COLLAPSED + 1 : items.length <= 1;
  const others = items.length - collapsed;
  const more = h("button", {
    class: "login more",
    textContent: chosen === undefined ? tn("popup_show_more", others) : tn("other_accounts", others),
  });
  const moreItem = h("li", {}, more);

  const update = () => {
    const shown = new Set(expanded ? items : items.slice(0, collapsed));
    for (const item of items) item.li.hidden = !shown.has(item);
    moreItem.hidden = expanded;
  };
  more.addEventListener("click", () => {
    expanded = true;
    update();
    items[collapsed]?.li.querySelector("button")?.focus();
  });
  update();

  return h("ul", { class: "logins" }, ...items.map((item) => item.li), moreItem);
}

/** A bank's logins, for its sign-in in a service's window on the page (docs/bank-connections.md). */
function bankSection(tabId: number, view: BankConnectionView, sources: Map<string, AccountView> | undefined) {
  const heading = h("h3", { textContent: t("popup_bank_in_service", { bank: view.bank, service: view.service }) });
  if (view.logins.length === 0) {
    return h(
      "section",
      { class: "bank" },
      heading,
      h("p", { textContent: t("popup_no_bank_login", { bank: view.bank }) }),
    );
  }
  const items = view.logins.map(({ ref, username, account, site }) => {
    const source = sources?.get(account);
    const button = h(
      "button",
      { class: "login", title: t("fill_username", { username }) },
      avatar(username, source),
      loginName(username, site),
    );
    button.addEventListener("click", () => void fillBank(tabId, view.frameId, ref));
    return h("li", {}, button);
  });
  return h("section", { class: "bank" }, heading, h("ul", { class: "logins" }, ...items));
}

async function fillBank(tabId: number, frameId: number, ref: string) {
  try {
    const { result } = await send({ type: "fill-bank-connection", tabId, frameId, ref });
    if (result === "filled") return window.close();
    await refresh(result === "no-fields" ? t("popup_no_login_fields") : t("page_changed"));
  } catch (e) {
    if ((e as { code?: string }).code === "superseded") return;
    await refresh(messageOf(e));
  }
}

/** How long typing pauses before the search runs. */
const SEARCH_WAIT_MS = 200;

/**
 * The search over every saved login, above the page's own logins (docs/view-all.md). Empty, it
 * shows the page's logins; typing, the logins found under This Site and Other Sites. A login of
 * another site fills only after the user says so, in its row.
 */
function searchCard({
  tabId,
  page,
  pageLogins,
  unlocked,
}: {
  tabId: number | undefined;
  page: LoginsResult;
  pageLogins: Node;
  unlocked: AccountView[];
}) {
  const search = h("input", {
    class: "search",
    type: "search",
    placeholder: t("search_passwords"),
    attrs: { "aria-label": t("search_passwords") },
  });
  const results = h("div", { class: "results", hidden: true });
  const note = h("p", { class: "hint search-note", hidden: true });
  const say = (text: string, isError = false) => {
    note.textContent = text;
    note.className = isError ? "hint error search-note" : "hint search-note";
    note.hidden = !text;
  };
  // several accounts unlocked: each login carries its account's badge
  const sources = unlocked.length > 1 ? new Map(unlocked.map((a) => [a.id, a])) : undefined;
  // accounts that find only sites typed in full (Apple): their own app's search finds anything
  const appOnly = appOnlySearch(unlocked);

  let searching = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let first: (() => void) | undefined;
  const run = async () => {
    const query = search.value.trim();
    const mine = ++searching;
    say("");
    if (!query) {
      results.hidden = true;
      (pageLogins as HTMLElement).hidden = false;
      first = undefined;
      return;
    }
    let found: SearchResult;
    try {
      found = await send({ type: "search-logins", query, ...(tabId === undefined ? {} : { tabId }) });
    } catch (e) {
      if (mine === searching) say(messageOf(e), true);
      return;
    }
    // a newer query's answer wins
    if (mine !== searching) return;
    const { here, elsewhere } = searchResults(query, page.logins, found.logins);
    const row = (login: FoundLogin) => foundRow({ tabId, hostname: found.hostname, login, sources, say });
    const rows = [...here.map(row), ...elsewhere.map(row)];
    first = rows[0]?.choose;
    const openApp = offersAppSearch(appOnly, query, rows.length) ? openAppRow(appOnly) : null;
    results.replaceChildren(
      ...(here.length > 0 ? [h("h3", { textContent: t("popup_this_site") })] : []),
      ...(here.length > 0 ? [h("ul", { class: "logins" }, ...rows.slice(0, here.length).map((r) => r.li))] : []),
      ...(elsewhere.length > 0 ? [h("h3", { textContent: t("popup_other_sites") })] : []),
      ...(elsewhere.length > 0 ? [h("ul", { class: "logins" }, ...rows.slice(here.length).map((r) => r.li))] : []),
      ...(rows.length === 0 ? [h("p", { class: "hint", textContent: t("popup_no_matching") })] : []),
      ...(openApp ? [h("ul", { class: "logins" }, openApp)] : []),
    );
    (pageLogins as HTMLElement).hidden = true;
    results.hidden = false;
  };
  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => void run(), SEARCH_WAIT_MS);
  });
  search.addEventListener("keydown", async (event) => {
    if (event.key !== "Enter") return;
    // what's typed may not have been searched yet
    clearTimeout(timer);
    await run();
    first?.();
  });

  return h("div", { class: "card search-card" }, search, pageLogins, results, note);
}

/** Opens Apple's Passwords app (or another account's that finds only full sites), to search there. */
function openAppRow(accounts: AccountView[]) {
  const [account] = accounts;
  if (!account) return null;
  const button = h(
    "button",
    { class: "login" },
    h("span", { class: "avatar app" }, icon(OPEN)),
    h("span", {
      class: "name",
      textContent:
        account.provider === "apple" ? t("open_passwords_app") : t("open_account", { account: account.label }),
    }),
  );
  button.addEventListener("click", async () => {
    await send({ type: "open-passwords-app", account: account.id, plain: true }).catch(() => {});
    window.close();
  });
  return h("li", {}, button);
}

/**
 * A login the search found: fill it (the row), or copy its username or password (the buttons). One
 * of another site asks first, in the row. Without a page to fill (`hostname`), only the buttons work.
 */
function foundRow({
  tabId,
  hostname,
  login,
  sources,
  say,
}: {
  tabId: number | undefined;
  hostname: string | undefined;
  login: FoundLogin;
  sources: Map<string, AccountView> | undefined;
  say: (text: string, isError?: boolean) => void;
}) {
  const { username, site, thisSite } = login;
  const source = sources?.get(login.account);
  const canFill = tabId !== undefined && hostname !== undefined;
  const button = h(
    "button",
    {
      class: "login",
      disabled: !canFill,
      title: canFill ? t("fill_username", { username }) : t("popup_page_cant_fill"),
    },
    avatar(username, source),
    loginName(username, thisSite ? undefined : site),
  );
  const copyName = copyButton(PERSON, t("copy_username"), async () => username, say);
  const copyPassword = copyButton(
    KEY,
    t("copy_password"),
    async () =>
      (await send({ type: "found-password", ref: login.ref, ...(tabId === undefined ? {} : { tabId }) })).password,
    say,
  );
  const li = h("li", { class: "found-item" }, button, copyName, copyPassword);

  const ask = () => {
    if (!canFill) return;
    const cancel = h("button", { class: "secondary", textContent: t("cancel") });
    const fillAnyway = h("button", { class: "primary", textContent: t("popup_fill_anyway") });
    const question = h(
      "li",
      { class: "found-question" },
      h("p", {
        textContent: site
          ? t("popup_saved_for_another_site", { site, hostname: hostname ?? "" })
          : t("popup_not_saved_for", { hostname: hostname ?? "" }),
      }),
      h("div", { class: "actions end" }, cancel, fillAnyway),
    );
    cancel.addEventListener("click", () => {
      question.replaceWith(li);
      button.focus();
    });
    fillAnyway.addEventListener("click", () => void fillFound(tabId, hostname, login, say));
    li.replaceWith(question);
    fillAnyway.focus();
  };
  const choose = () => {
    if (!canFill) return;
    if (thisSite) void fill(tabId, login.ref);
    else ask();
  };
  button.addEventListener("click", choose);
  return { li, choose };
}

/** How long a copy button shows it copied. */
const COPIED_MS = 1_500;

/** A small button that copies what `read` gives (a password may need Touch ID first). */
function copyButton(
  glyph: string,
  label: string,
  read: () => Promise<string>,
  say: (text: string, isError?: boolean) => void,
) {
  const button = h("button", { class: "copy", title: label, attrs: { "aria-label": label } }, icon(glyph));
  const done = () => {
    button.replaceChildren(icon(CHECK));
    button.classList.add("copied");
    setTimeout(() => {
      button.replaceChildren(icon(glyph));
      button.classList.remove("copied");
    }, COPIED_MS);
  };
  button.addEventListener("click", async () => {
    // first, while handling the click: Firefox asks for the permission to clear it only then
    const clears = askToClearClipboard();
    button.disabled = true;
    say("");
    try {
      const text = await read();
      const write = () => navigator.clipboard.writeText(text);
      // Touch ID can hand focus back just after the password arrives, and the clipboard is off
      // limits until it does
      await write().catch(async () => {
        if (document.hasFocus() || !(await focusReturns(FOCUS_WAIT_MS))) throw new Error(t("click_again_to_copy"));
        await write();
      });
      done();
      if (await clears) await send({ type: "copied" }).catch(() => {});
    } catch (e) {
      if ((e as { code?: string }).code !== "superseded") say(messageOf(e), true);
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

/** Fills a login of another site, once the user said so: the tab's next steps offer it too. */
async function fillFound(
  tabId: number,
  hostname: string,
  login: FoundLogin,
  say: (text: string, isError?: boolean) => void,
) {
  try {
    const { result } = await send({ type: "fill-found", tabId, hostname, login });
    if (result === "filled") return window.close();
    say(result === "no-fields" ? t("popup_no_login_fields") : t("page_changed"), true);
  } catch (e) {
    if ((e as { code?: string }).code === "superseded") return;
    say(messageOf(e), true);
  }
}

/** How long a code fetched for Copy stays for another click, which copies it without Touch ID. */
const COPY_WAIT_MS = 30_000;

/** How long Copy waits for the popup to get focus back after Touch ID before asking for a click. */
const FOCUS_WAIT_MS = 3_000;

/** Whether the popup gets focus back within `ms`. */
function focusReturns(ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (focused: boolean) => {
      clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
      resolve(focused);
    };
    const onFocus = () => done(true);
    const timer = setTimeout(() => done(false), ms);
    window.addEventListener("focus", onFocus);
  });
}

/**
 * The site's verification codes. Their digits only come after Touch ID: clicking a code fills
 * the page's code field, Copy puts it on the clipboard.
 */
async function oneTimeCodes(tabId: number, site: string | undefined, accounts: AccountView[]) {
  if (site === undefined) return null;
  try {
    const settings = await send({ type: "get-settings" });
    if (settings.oneTimeCodes && !setupGiven) {
      const { unreadable } = await send({ type: "find-code-setups", tabId });
      // a QR code only the picture of the tab shows (an image from another site)
      if (unreadable) await readFromPicture(tabId);
    }
    // nothing unlocked: no codes to list, but one can still be added where that needs no unlock
    const locked: OneTimeCodesResult = { hostname: site, codes: [] };
    const result = await send({ type: "list-one-time-codes", tabId }).catch(() => locked);
    if (!result.hostname) return null;
    const setups = settings.oneTimeCodes ? (result.setups ?? []) : [];
    const adding = setups.some((setup) => setupRows(setup, accounts).length > 0)
      ? addingCodes(tabId, setups, accounts)
      : null;
    const list = codesList(tabId, result);
    const again = accounts.find(({ id }) => id === result.unlockAgain);
    return {
      section: h(
        "div",
        { class: "codes-area" },
        ...(setups.some(isAdded) ? [list, adding] : [adding, list]),
        again ? unlockAgainLink(again) : null,
      ),
      add: settings.oneTimeCodes && !adding && accounts.length > 0 ? addCodeLink(tabId, site) : null,
    };
  } catch {
    return null;
  }
}

/** The user gave a setup in this popup (pasted it): the page isn't looked at again over it. */
let setupGiven = false;

/** Reads the QR code in a picture of the tab, which the click that opened the popup allows. Nothing of it is kept. */
async function readFromPicture(tabId: number): Promise<boolean> {
  try {
    const url = await browser.tabs.captureVisibleTab({ format: "png" });
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = new OffscreenCanvas(image.naturalWidth, image.naturalHeight);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return false;
    context.drawImage(image, 0, 0);
    const text = qrText(context.getImageData(0, 0, canvas.width, canvas.height));
    return text !== undefined && (await send({ type: "give-code-setup", tabId, text }));
  } catch {
    return false;
  }
}

/** The authenticator setups the page shows, and what can be done with each (docs/adding-codes.md). */
function addingCodes(tabId: number, setups: CodeSetupView[], accounts: AccountView[]) {
  const note = h("p", { class: "hint", hidden: true, attrs: { role: "status" } });
  const say = (text: string, isError = false) => {
    note.textContent = text;
    note.className = isError ? "hint error" : "hint";
    note.hidden = !text;
  };
  const card = h("div", { class: "card" });
  let busy = false;
  /** One at a time; what's listed may differ after it. */
  const act = async (doing: string, request: () => Promise<{ result: string } | null>) => {
    if (busy) return;
    busy = true;
    say(doing);
    try {
      const done = await request();
      if (done?.result === "filled") return window.close();
      // saved, and the page has no field for it now: listed with the codes, to copy
      await refresh();
    } catch (e) {
      say(messageOf(e), true);
    } finally {
      busy = false;
    }
  };
  const choose = ({ setup, account: { id: account }, action }: SetupRow) => {
    const login = "ref" in action && action.ref !== undefined ? { ref: action.ref } : {};
    switch (action.do) {
      case "add":
        return act(t("code_adding"), () => send({ type: "add-code", tabId, setup, account, ...login }));
      case "replace":
        return card.replaceChildren(
          h("p", { class: "ask", textContent: t("code_replace_ask", { username: action.username }) }),
          h(
            "div",
            { class: "actions end" },
            textButton("secondary", t("cancel"), () => list()),
            textButton("primary", t("code_replace_confirm"), () =>
              act(t("code_adding"), () =>
                send({ type: "add-code", tabId, setup, account, ref: action.ref, replace: true }),
              ),
            ),
          ),
        );
      case "open":
        return act(t("loading"), () => send({ type: "add-code-in-app", tabId, setup, account, ...login }));
      case "fill":
        return act(t("menu_filling_in"), async () => {
          const filled = await send({ type: "fill-added-code", tabId, setup });
          // nowhere to list this code yet, so say why nothing happened
          if (filled.result === "filled") return filled;
          throw new Error(filled.result === "no-fields" ? t("code_no_field") : t("page_changed"));
        });
      case "copy":
        return act(t("copied"), async () => {
          const clears = askToClearClipboard();
          const { key } = await send({ type: "copy-setup-key", tabId, setup, account });
          await navigator.clipboard.writeText(key);
          if (await clears) await send({ type: "copied" }).catch(() => {});
          return null;
        });
      case "unlock":
        return openUnlock(account);
      case "show-app":
        return send({ type: "open-passwords-app", tabId, account }).then(() => window.close());
    }
  };
  const list = () =>
    card.replaceChildren(
      ...setups.flatMap((setup) => {
        const rows = setupRows(setup, accounts);
        const name = setups.length > 1 && rows.length > 0 ? setupName(setup) : "";
        return [
          ...(name ? [h("p", { class: "ask", dir: "auto", textContent: name })] : []),
          h(
            "ul",
            { class: "logins" },
            ...rows.map((item) => {
              const button = h(
                "button",
                { class: "login" },
                h(
                  "span",
                  { class: "avatar" },
                  icon(item.glyph),
                  accounts.length > 1 ? providerBadge(item.account.provider, item.account.label) : null,
                ),
                h(
                  "span",
                  { class: "name" },
                  h("span", { textContent: item.title }),
                  item.detail
                    ? h("span", { class: "detail", textContent: item.detail, ...(item.says ? {} : { dir: "auto" }) })
                    : null,
                ),
              );
              button.addEventListener("click", () => void choose(item));
              return h("li", {}, item.ask ? h("p", { class: "ask", textContent: item.ask }) : null, button);
            }),
          ),
        ];
      }),
    );
  list();
  return h("section", { class: "recent codes adding" }, h("h2", { textContent: t("code_add") }), card, note);
}

function textButton(kind: "primary" | "secondary", text: string, onChoose: () => unknown) {
  const button = h("button", { class: kind, type: "button", textContent: text });
  button.addEventListener("click", () => void onChoose());
  return button;
}

/** A code added in the account's app shows up here only after the next unlock: the user decides when. */
function unlockAgainLink({ id }: AccountView) {
  const link = h("button", { class: "link add-code", type: "button", textContent: t("code_unlock_again") });
  link.addEventListener("click", async () => {
    link.disabled = true;
    await send({ type: "lock", account: id }).catch(() => {});
    await openUnlock(id);
  });
  return link;
}

/** For a page whose QR code we don't see: a picture of the tab is looked at, or the user pastes the key. */
function addCodeLink(tabId: number, site: string) {
  const link = h("button", { class: "link add-code", type: "button", textContent: t("code_add_link") });
  link.addEventListener("click", async () => {
    link.disabled = true;
    if (await readFromPicture(tabId)) {
      setupGiven = true;
      return refresh();
    }
    showPasteKey(tabId, site);
  });
  return link;
}

function showPasteKey(tabId: number, site: string) {
  // a screen still loading mustn't draw over this one
  turn++;
  const back = h("button", { class: "back", type: "button" }, icon(CHEVRON_BACK), t("back"));
  back.addEventListener("click", () => void refresh());
  const input = h("input", {
    // the key is a secret: hidden like a password, and not kept by the browser
    type: "password",
    autocomplete: "off",
    spellcheck: false,
    placeholder: t("code_setup_key"),
    ariaLabel: t("code_setup_key"),
  });
  const error = h("p", { class: "error", hidden: true, attrs: { role: "alert" }, textContent: t("code_not_a_key") });
  const form = h(
    "form",
    { class: "paste-key" },
    h("p", { class: "hint", textContent: t("code_paste_hint", { site }) }),
    input,
    error,
    h("div", { class: "actions end" }, h("button", { class: "primary", type: "submit", textContent: t("continue") })),
  );
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (await send({ type: "give-code-setup", tabId, text: input.value }).catch(() => false)) {
      setupGiven = true;
      return refresh();
    }
    error.hidden = false;
    input.select();
  });
  show(back, h("h1", { textContent: t("code_add") }), form);
  input.focus();
}

/** The codes saved for the site, to fill or copy. */
function codesList(tabId: number, result: OneTimeCodesResult) {
  if (result.codes.length === 0) return null;
  const note = h("p", { class: "hint", hidden: true });
  const say = (text: string, isError = false) => {
    note.textContent = text;
    note.className = isError ? "hint error" : "hint";
    note.hidden = !text;
  };
  const items = result.codes.map((code) => {
    const account = code.username ? `${code.username} · ${code.domain}` : code.domain;
    const fillButton = h(
      "button",
      { class: "login", title: t("popup_fill_code_title") },
      h("span", { class: "avatar" }, icon(TIMER)),
      h(
        "span",
        { class: "name" },
        h("span", { textContent: t("verification_code") }),
        h("span", { class: "detail", textContent: account }),
      ),
    );
    fillButton.addEventListener("click", async () => {
      say(fetchingCode);
      try {
        const { result: filled } = await send({ type: "fill-one-time-code", tabId, id: code.id });
        if (filled === "filled") return window.close();
        say(filled === "no-fields" ? t("popup_no_code_field") : t("page_changed"), true);
      } catch (e) {
        if ((e as { code?: string }).code === "superseded") return;
        say(messageOf(e), true);
      }
    });

    const copy = h("button", { class: "secondary", textContent: t("copy") });
    // fetched digits, kept briefly so another click copies them without Touch ID again: after a
    // copy, or when the browser wouldn't let us copy them any more (Touch ID took a while)
    let held: { digits: string; timer: ReturnType<typeof setTimeout> } | undefined;
    const hold = (digits: string) => {
      if (held) clearTimeout(held.timer);
      held = {
        digits,
        timer: setTimeout(() => {
          held = undefined;
          copy.textContent = t("copy");
        }, COPY_WAIT_MS),
      };
    };
    const write = async (digits: string) => {
      await navigator.clipboard.writeText(digits);
      copy.textContent = t("copied");
      say("");
    };
    // copying again changes nothing on screen otherwise (Touch ID marks the first copy)
    const pulse = () => {
      copy.classList.remove("copied");
      void copy.offsetWidth;
      copy.classList.add("copied");
    };
    copy.addEventListener("click", async () => {
      if (held) {
        return write(held.digits)
          .then(pulse)
          .catch((e) => say(messageOf(e), true));
      }
      copy.disabled = true;
      say(fetchingCode);
      try {
        const { code: digits } = await send({ type: "copy-one-time-code", tabId, id: code.id });
        hold(digits);
        // the code can come back just before the browser hands focus back from Touch ID, and the
        // clipboard is off limits until it does
        await write(digits)
          .catch(async () => {
            if (document.hasFocus() || !(await focusReturns(FOCUS_WAIT_MS))) throw new Error("not focused");
            await write(digits);
          })
          .catch(() => {
            copy.textContent = t("click_to_copy");
            say("");
          });
      } catch (e) {
        if ((e as { code?: string }).code !== "superseded") say(messageOf(e), true);
      } finally {
        copy.disabled = false;
      }
    });
    return h("li", { class: "code-item" }, fillButton, copy);
  });
  return h(
    "section",
    { class: "recent codes" },
    h("h2", { textContent: t("verification_codes") }),
    h("ul", { class: "card" }, ...items),
    note,
  );
}

/**
 * Generated passwords the password manager may not have yet: a save it can't confirm, or one the
 * user declined. Save saves it, or asks again where the provider asks; the password itself never
 * reaches the popup.
 */
async function unconfirmedPasswords(tabId: number | undefined) {
  if (tabId === undefined) return null;
  const entries = await send({ type: "unconfirmed-passwords", tabId }).catch(() => []);
  if (entries.length === 0) return null;
  const note = h("p", { class: "hint" }, t("popup_recent_passwords_note"));
  return h(
    "section",
    { class: "recent" },
    h("h2", { textContent: t("popup_recent_passwords") }),
    h(
      "ul",
      { class: "card" },
      ...entries.map(({ id, username }) => {
        const save = h("button", { class: "secondary", textContent: t("save") });
        const item = h("li", { class: "actions" }, h("span", { textContent: username || t("no_username") }), save);
        save.addEventListener("click", async () => {
          save.disabled = true;
          try {
            const { saved, account, onPage } = await send({ type: "save-unconfirmed-password", tabId, id });
            // the card that lists all accounts is on the page, under the popup
            if (onPage) return window.close();
            note.className = "hint";
            note.textContent = saved ? t("saved_to", { account }) : t("popup_didnt_ask", { account });
            if (saved) item.remove();
          } catch (e) {
            note.className = "hint error";
            note.textContent = messageOf(e);
          } finally {
            save.disabled = false;
          }
        });
        return item;
      }),
    ),
    note,
  );
}

async function fill(tabId: number, ref: string) {
  try {
    const { result } = await send({ type: "fill", tabId, ref });
    if (result === "filled") return window.close();
    await refresh(result === "no-fields" ? t("popup_no_login_fields") : t("page_changed"));
  } catch (e) {
    // chosen again (say, after dismissing Touch ID): that newer choice carries on
    if ((e as { code?: string }).code === "superseded") return;
    await refresh(messageOf(e));
  }
}

/** The options that are on/off switches. */
type Toggle = Exclude<keyof Settings, (typeof SAVE_TO_SETTING)[SaveKind]>;
type AccountToggle = "lockOnScreenLock" | "touchId" | "passkeys";

type Option<K extends string> = (key: K, label: string, detail?: string, disabled?: boolean) => HTMLElement;

/** A switch for a boolean setting, saved with `save` as it's flipped (false: the user backed out). */
function toggleFor<K extends string>(
  values: Record<K, boolean>,
  save: (key: K, on: boolean) => Promise<unknown>,
): Option<K> {
  return (key, label, detail, disabled = false) => {
    const toggle = h("input", { type: "checkbox", checked: !disabled && values[key], disabled });
    toggle.addEventListener("change", async () => {
      try {
        if ((await save(key, toggle.checked)) === false) toggle.checked = values[key];
      } catch (error) {
        toggle.checked = values[key];
        await refresh(messageOf(error));
      }
    });
    return h(
      "label",
      { class: "toggle" },
      toggle,
      h("span", { class: "text" }, label, detail ? h("span", { class: "detail", textContent: detail }) : null),
    );
  };
}

/** `tabId`: the tab the popup is for, so an account's app opens at its site. */
async function footer(status: Status, tabId?: number) {
  const settings: Settings = await send({ type: "get-settings" });
  const option = toggleFor<Toggle>(settings, async (key, on) => {
    if (key === "hideMyEmail" && on && !(await requestHideMyEmailConsent())) return false;
    await send({ type: "set-settings", settings: { [key]: on } });
    if (key === "hideMyEmail") void offerICloud(on);
    return true;
  });
  // the menu needs it only without the companion app, but only icloud.com knows a site's addresses
  const iCloud = h("button", { class: "link under-toggle", hidden: true, textContent: t("popup_icloud_sign_in") });
  iCloud.addEventListener("click", async () => {
    await send({ type: "open-icloud" });
    window.close();
  });
  const offerICloud = async (on: boolean) => {
    iCloud.hidden = !on || !(await send({ type: "icloud-signed-out" }).catch(() => false));
  };
  void offerICloud(settings.hideMyEmail);
  // Firefox lists passkeys over our menu too (#68), but has no address list to hide. In minimal mode
  // a click in the field is the browser's, so its lists show as usual (see browser-lists.content.ts):
  // no switches then.
  const browserLists = [
    option("hidePasskeyList", t("popup_passkeys"), t("popup_passkeys_detail")),
    ...(import.meta.env.FIREFOX ? [] : [option("hideAddressList", t("popup_addresses"), t("popup_addresses_detail"))]),
  ];
  for (const list of browserLists) list.hidden = settings.minimalMode;
  const modes = modeSwitch({
    minimal: settings.minimalMode,
    choose: async (minimal) => {
      for (const list of browserLists) {
        list.hidden = minimal;
        if (!minimal && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
          list.animate(
            [
              { opacity: 0, transform: "translateY(-4px)" },
              { opacity: 1, transform: "none" },
            ],
            {
              duration: 260,
              easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
            },
          );
        }
      }
      try {
        await send({ type: "set-settings", settings: { minimalMode: minimal } });
      } catch (error) {
        await refresh(messageOf(error));
      }
    },
  });
  // asked of the browser, not kept by us: it's the browser's own switch (src/browser-passwords.ts)
  const browserManager = { off: await browserPasswordsOff().catch(() => false) };
  const browserOption = toggleFor<"off">(browserManager, async (_key, off) => {
    if (off) {
      const result = await turnOffBrowserPasswords();
      if (result === "refused") throw new Error(t("bp_refused"));
      if (result === "declined") return false;
    } else {
      await turnOnBrowserPasswords();
    }
    browserManager.off = off;
  });
  const accountOption = (account: AccountView) =>
    toggleFor<AccountToggle>(account.settings, (key, on) =>
      send({ type: "set-account-settings", account: account.id, settings: { [key]: on } }),
    );
  const apple = codeAccount(status);
  const bitwardens = status.accounts.filter((a) => a.unlock.kind === "password" && usable(a));
  const several = listedAccounts(status).length > 1;
  const lock = h("button", { class: "secondary", textContent: several ? t("lock_all") : t("lock") });
  lock.addEventListener("click", async () => {
    await send({ type: "lock" });
    window.close();
  });
  return h(
    "div",
    { class: "settings" },
    h("h2", { textContent: t("popup_suggestions") }),
    modes,
    option("inlineMenu", t("popup_saved_passwords"), t("popup_saved_passwords_detail")),
    ...browserLists,
    option("oneTimeCodes", t("popup_codes"), t("popup_codes_detail")),
    // only with a password manager that keeps cards (Apple Passwords doesn't)
    ...(status.accounts.some((a) => a.capabilities.cards)
      ? [option("cards", t("popup_cards"), t("popup_cards_detail"))]
      : []),
    option("generatePasswords", t("popup_generate"), t("popup_generate_detail")),
    option("hideMyEmail", t("hide_my_email"), t("popup_hide_my_email_detail")),
    iCloud,
    browserOption("off", t("bp_turn_off_manager"), t("bp_turn_off_manager_detail")),
    // the companion app is Mac only; elsewhere there's nothing to offer
    ...(!showsCompanion(status)
      ? []
      : [
          h("hr"),
          macAppSection(
            status,
            option,
            apple && usable(apple) ? accountOption(apple) : undefined,
            bitwardens.map((account) => ({ account, option: accountOption(account) })),
          ),
        ]),
    h("hr"),
    accountsSection(status, settings, accountOption, tabId),
    // nothing unlocked: nothing to lock
    ...(status.accounts.some((a) => a.state === "unlocked") ? [h("hr"), h("div", { class: "actions end" }, lock)] : []),
  );
}

function openIcon() {
  const svg = icon(OPEN);
  svg.classList.add("open");
  return svg;
}

/**
 * An account's tile and name: a link to its app or web vault, at the tab's site, where it has one.
 * (Apple's app opens at the site's entry; Bitwarden's web vault searches for the site.)
 */
function accountName(account: AccountView, tabId?: number): HTMLElement {
  const content = [
    providerTile(account.provider),
    h("span", { class: "account-name", textContent: account.label }),
  ] as const;
  if (!account.capabilities.openApp || !usable(account)) return h("span", { class: "account-link" }, ...content);
  const link = h(
    "button",
    {
      class: "account-link",
      title: t("open_account", { account: account.label }),
      ariaLabel: t("open_account", { account: account.label }),
    },
    ...content,
    openIcon(),
  );
  link.addEventListener("click", async () => {
    await send({ type: "open-passwords-app", account: account.id, ...(tabId === undefined ? {} : { tabId }) }).catch(
      () => {},
    );
    window.close();
  });
  return link;
}

/** What stands between an account and filling from it, in a few words; unlocked needs none. */
function stateText(account: AccountView): string | undefined {
  const state = accountState(account);
  if (state === undefined) return undefined;
  return {
    unavailable: t("not_available"),
    "signed-out": t("signed_out"),
    "not-set-up": t("not_set_up"),
    locked: t("locked"),
  }[state];
}

const LOCK_AFTER: [minutes: number, label: () => string][] = [
  [0, () => t("popup_lock_when_quits")],
  [5, () => tn("popup_lock_after_minutes", 5)],
  [15, () => tn("popup_lock_after_minutes", 15)],
  [60, () => t("popup_lock_after_hour")],
];

/**
 * The accounts filled from: each with what can be done now (lock, set up, sign in) and its options,
 * "Manage…" (adding and removing, on the setup page), and where new logins are saved when more than
 * one account saves.
 */
function accountsSection(
  status: Status,
  settings: Settings,
  accountOption: (account: AccountView) => Option<AccountToggle>,
  tabId?: number,
) {
  const listed = listedAccounts(status);
  const several = listed.length > 1;
  const manage = h("button", { class: "link", textContent: t("popup_manage") });
  manage.addEventListener("click", () => void openSetup("accounts"));
  const rows = listed.map((account) => {
    let action: HTMLButtonElement | null = null;
    const button = (label: string, run: () => void) => {
      action = h("button", { class: "secondary small", textContent: label });
      action.addEventListener("click", run);
    };
    const offered = accountAction(account, several);
    if (offered?.action === "lock") {
      button(t("lock"), async () => {
        await send({ type: "lock", account: account.id });
        // locked on purpose: Touch ID waits to be asked for
        touchIdTried = true;
        await refresh();
      });
    } else if (offered) {
      button(offered.action === "sign-in" ? t("sign_in") : t("set_up"), () => void openSetup(offered.route));
    }
    const options: Node[] = [];
    // Firefox's idle API never reports "locked", so the option would do nothing there
    const { lockOptions, lockAfterIdle } = account.capabilities;
    if (!import.meta.env.FIREFOX && lockOptions && usable(account)) {
      options.push(accountOption(account)("lockOnScreenLock", t("popup_lock_when_computer_locks", { computer })));
    }
    if (lockOptions && lockAfterIdle && usable(account)) options.push(lockAfterPicker(account));
    // its passkeys offered on sites, and new ones saved to it (docs/passkeys.md)
    if (account.capabilities.passkeys && usable(account)) {
      options.push(accountOption(account)("passkeys", t("popup_account_passkeys"), t("popup_account_passkeys_detail")));
    }
    // the state first: an email cut short says enough, a state cut short doesn't
    const detail = [stateText(account), account.detail].filter(Boolean).join(" · ");
    return h(
      "div",
      { class: "account" },
      h(
        "div",
        { class: "account-head" },
        h(
          "span",
          { class: "account-text" },
          accountName(account, tabId),
          detail ? h("span", { class: "account-detail", textContent: detail }) : null,
        ),
        action,
      ),
      ...options,
    );
  });

  // where new items of each kind go, when more than one account could take them
  const saveTo = SAVE_KINDS.flatMap((kind) => {
    const setting = SAVE_TO_SETTING[kind];
    const choices = saveToChoices(listed, kind, settings[setting]);
    if (!choices) return [];
    const { shown, all, value } = choices;
    const twin = (a: AccountView) => listed.some((b) => b !== a && b.label === a.label);
    const select = h(
      "select",
      { ariaLabel: SAVE_TO_LABEL[kind] },
      ...shown.map((a) => {
        const name = twin(a) && a.detail ? `${a.label} (${a.detail})` : a.label;
        const text = savesHere(a, kind) ? name : t("account_not_available_here", { account: name });
        return h("option", { value: a.id, textContent: text });
      }),
      ...(all ? [h("option", { value: SAVE_TO_ALL, textContent: t("save_to_all_accounts") })] : []),
    );
    select.value = value;
    select.addEventListener("change", () => {
      void send({ type: "set-settings", settings: { [setting]: select.value } }).catch((e) => refresh(messageOf(e)));
    });
    return [
      h("label", { class: "toggle select" }, h("span", { class: "text", textContent: SAVE_TO_LABEL[kind] }), select),
    ];
  });

  return h(
    "section",
    { class: "accounts" },
    h("div", { class: "actions" }, h("h2", { textContent: t("popup_accounts") }), manage),
    ...rows,
    ...saveTo,
  );
}

/** When an account the extension unlocks locks by itself. */
function lockAfterPicker(account: AccountView) {
  const select = h(
    "select",
    { ariaLabel: t("lock_account", { account: account.label }) },
    ...LOCK_AFTER.map(([minutes, label]) => h("option", { value: String(minutes), textContent: label() })),
  );
  const current = account.settings.lockAfterMinutes;
  if (!LOCK_AFTER.some(([minutes]) => minutes === current)) {
    select.append(h("option", { value: String(current), textContent: tn("popup_lock_after_minutes", current) }));
  }
  select.value = String(current);
  select.addEventListener("change", () => {
    void send({
      type: "set-account-settings",
      account: account.id,
      settings: { lockAfterMinutes: Number(select.value) },
    }).catch((e) => refresh(messageOf(e)));
  });
  return h("label", { class: "toggle select" }, h("span", { class: "text", textContent: t("lock") }), select);
}

/**
 * What the companion app adds. Without it (or before its setup is done) the options are shown, greyed
 * out, next to one button that gets it, so they're discoverable but never a switch that does nothing.
 * Apple Passwords' options need Accessibility; Bitwarden's Touch ID needs only the app's agent.
 */
function macAppSection(
  status: Status,
  option: Option<Toggle>,
  appleOption: Option<AccountToggle> | undefined,
  bitwardens: { account: AccountView; option: Option<AccountToggle> }[],
) {
  const appleReady = appleOptionsUsable(status);
  const named = bitwardens.length > 1;
  const TOUCH_ID_DETAIL = {
    works: t("popup_touch_id_detail"),
    "no-touch-id": t("popup_touch_id_not_set_up"),
    browser: t("popup_touch_id_browser"),
    outdated: t("popup_touch_id_outdated"),
    "unlock-first": t("popup_touch_id_unlock_first"),
  };
  const options = h(
    "div",
    { class: "options" },
    ...(appleOption
      ? [
          appleOption("touchId", t("popup_touch_id_unlock"), t("popup_touch_id_unlock_detail"), !appleReady),
          option("suggestEmails", t("popup_email_suggestions"), t("popup_email_suggestions_detail"), !appleReady),
        ]
      : []),
    ...bitwardens.map(({ account, option }) => {
      const { detail, disabled } = bitwardenTouchId(account, status.companionUnlockKeys);
      const label =
        named && account.detail ? t("popup_touch_id_for", { name: account.detail }) : t("popup_touch_id_for_bitwarden");
      return option("touchId", label, TOUCH_ID_DETAIL[detail], disabled);
    }),
  );
  const offer = companionAction(status);
  if (offer.running) {
    // the app is there and running: what it can't do yet is said next to each option
    const label = {
      open: t("popup_open_companion"),
      "update-in-app": t("update_to_version_ellipsis", { version: status.companionUpdate?.version ?? "" }),
      "update-download": t("update_available"),
    }[offer.label];
    const action = h("button", { class: "link", textContent: label });
    action.addEventListener("click", () => void openCompanion(offer.link));
    return h(
      "section",
      { class: "mac-app" },
      h("div", { class: "actions" }, h("h2", { textContent: t("companion_app") }), action),
      options,
    );
  }
  const cta = h(
    "button",
    { class: "cta" },
    h("img", { src: "/icon/32.png", alt: "" }),
    offer.label === "finish-setup" ? t("finish_setting_up") : t("get_companion_app"),
  );
  cta.addEventListener("click", () => void openCompanion(offer.link));
  return h(
    "section",
    { class: "mac-app unavailable" },
    h("h2", { textContent: t("companion_app") }),
    h("div", { class: "offer" }, options, cta),
  );
}

async function openCompanion(type: CompanionLink) {
  await send({ type }).catch(() => {});
  window.close();
}

/**
 * Firefox: opened from an email field's menu, which can't ask for Hide My Email's permissions
 * itself. The background tells that menu once this closes, and turns Hide My Email on when Firefox
 * grants them (even if Firefox closes this popup as its prompt opens).
 */
function showHideMyEmailConsent() {
  browser.runtime.connect({ name: HME_CONSENT_PORT });
  const notNow = h("button", { class: "secondary", textContent: t("not_now") });
  notNow.addEventListener("click", () => window.close());
  const turnOn = h("button", { class: "primary", textContent: t("turn_on") });
  const error = h("p", { class: "error", hidden: true });
  turnOn.addEventListener("click", async () => {
    try {
      if (await requestHideMyEmailConsent()) await send({ type: "set-settings", settings: { hideMyEmail: true } });
      window.close();
    } catch (e) {
      error.textContent = messageOf(e);
      error.hidden = false;
    }
  });
  show(
    h("h1", { textContent: t("popup_hme_title") }),
    h("p", {}, t("popup_hme_lead")),
    import.meta.env.FIREFOX ? h("p", { class: "hint" }, t("popup_hme_firefox")) : null,
    error,
    h("div", { class: "actions end" }, notNow, turnOn),
  );
  turnOn.focus();
}

/**
 * Opened to check it's the user before a passkey is used, for a site that asks for that and an
 * account without Touch ID here (docs/passkeys.md): its master password, checked, nothing else.
 */
async function showConfirm(accountId: string, error?: string) {
  const status = await send({ type: "get-status" }).catch(() => undefined);
  const account = status?.accounts.find((a) => a.id === accountId);
  const input = h("input", {
    class: "password",
    type: "password",
    autocomplete: "current-password",
    ariaLabel: t("master_password"),
    placeholder: t("master_password"),
    required: true,
  });
  const submit = h("button", { class: "primary", type: "submit", textContent: t("confirm_user_button") });
  const cancel = h("button", { class: "secondary", type: "button", textContent: t("cancel") });
  const form = h("form", { class: "unlock" }, revealable(input), submit);
  cancel.addEventListener("click", () => {
    void send({ type: "confirm-user-cancel", account: accountId })
      .catch(() => {})
      .finally(() => window.close());
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    input.disabled = submit.disabled = true;
    try {
      await send({ type: "confirm-user", account: accountId, password: input.value });
      window.close();
    } catch (e) {
      await showConfirm(accountId, messageOf(e));
    }
  });
  show(
    h("h1", { textContent: t("confirm_user_title") }),
    h("p", {
      textContent: t("confirm_user_lead", { account: account?.label ?? DISPLAY_NAME }),
    }),
    account?.detail ? h("p", { class: "hint", textContent: account.detail }) : null,
    form,
    errorLine(error),
    h("div", { class: "actions end" }, cancel),
  );
  requestAnimationFrame(() => input.focus());
}

async function start() {
  const intent = await send({ type: "popup-intent" }).catch(() => undefined);
  if (intent?.hideMyEmailConsent) return showHideMyEmailConsent();
  // opened to check it's the user before a passkey is used (or as a window for it)
  const confirm = intent?.confirm ?? params.get("confirm") ?? undefined;
  if (confirm) return showConfirm(confirm);
  const report = intent?.report ?? reportInAddress();
  if (report) return showReportOpening(report);
  // opened by the inline menu to unlock an account, or by the setup page for just the code
  if (intent?.unlock) unlockTarget = intent.unlock;
  if (intent?.only) {
    unlockOnly = true;
    touchIdTried = true;
  }
  if (intent?.typeInstead) touchIdTried = true;
  // opened by the save card: just the unlock, then out of the way so the card shows how it went
  if (intent?.closeAfter) unlockOnly = true;
  await refresh();
}

// tells the background the popup is on screen (see POPUP_PORT)
browser.runtime.connect({ name: POPUP_PORT });

// locked or unlocked elsewhere (the computer locked, the inline menu) while the popup is open: show
// what's there now. Only on an actual difference, and never over a password being typed.
browser.runtime.onMessage.addListener((message: MenuMessage, sender) => {
  if (sender.id !== browser.runtime.id || message.type !== "accounts-changed") return false;
  if (!app.querySelector(".settings, .unlock-area")) return false;
  void send({ type: "list-accounts" }).then((accounts) => {
    if (unlockedIds(accounts) === shownUnlocked) return;
    if (app.querySelector<HTMLInputElement>(".unlock-body input")?.value) return;
    // locked elsewhere while the popup is open: Touch ID only when asked for, not by itself
    touchIdTried = true;
    void refresh();
  });
  return false;
});

function messageOf(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error ?? "");
  return text || t("something_went_wrong_reload");
}

void platform()
  .then((os) => {
    computer = computerName(os);
    if (os === "windows") fetchingCode = t("getting_code");
  })
  .finally(() => void start());
