import "./style.css";
import type { CardRef, PasskeyRef } from "@/src/accounts/registry.ts";
import { type AccountView, NOT_CONNECTED } from "@/src/accounts/types.ts";
import { copyText } from "@/src/clipboard.ts";
import { isAdded, type SetupRow, setupName, setupRows } from "@/src/codes/rows.ts";
import { DISPLAY_NAME } from "@/src/config.ts";
import { localizePage, t, tn } from "@/src/i18n.ts";
import {
  sourceAccounts as accountsOf,
  emailOffer,
  type Login,
  lastUsedMark,
  loginGroups,
  loginsFor,
} from "@/src/menu/suggestions.ts";
import type { CodeSetupView, EmailSuggestions, MenuMessage, OneTimeCodeView } from "@/src/messages.ts";
import { bindToMenu, send } from "@/src/messages.ts";
import type { Suggestion } from "@/src/passwords/generate.ts";
import { computerName, platform } from "@/src/platform.ts";
import { applySystemAccent } from "@/src/ui/accent.ts";
import { bindCodeInput } from "@/src/ui/code-input.ts";
import { companionPitch } from "@/src/ui/companion-pitch.ts";
import { h } from "@/src/ui/h.ts";
import {
  CANCEL,
  CHECK,
  COPY,
  ENVELOPE,
  EYE,
  icon,
  KEY,
  LOCK,
  OPEN,
  OPEN_LOCK,
  PASSKEY,
  PAYMENT_CARD,
  PERSON,
  PLUS,
  REFRESH,
  TIMER,
  WARNING,
} from "@/src/ui/icons.ts";
import { providerBadge } from "@/src/ui/providers.ts";
import type { UnlockBy } from "@/src/user-check.ts";

// The inline menu, shown in an iframe under a login field. It is an extension page, so the web
// page can't read the usernames shown here or listen to keys typed into the code field.

localizePage();
applySystemAccent();

const params = new URLSearchParams(window.location.hash.slice(1));
/** The page's scheme, light or dark, which the menu matches rather than the system's. */
const scheme = params.get("scheme");
if (scheme === "light" || scheme === "dark") document.documentElement.dataset.scheme = scheme;
const nonce = params.get("nonce") ?? "";
bindToMenu(nonce);
/**
 * The field the menu belongs to: "login", "new-password" for sign-up and change-password forms,
 * "email", "one-time-code" for a sign-in's verification code, or "card" for a payment form's.
 */
const kind = params.get("kind") ?? "login";
/** Whether the menu is on a password field, rather than a username one. */
const onPasswordField = params.get("field") === "password";
/** A password field that may be a sign-up's: with no saved logins, suggest a strong password. */
const orGenerate = params.get("orGenerate") === "1";
const mode = params.get("mode");
/** An email field that may sign in: the site's saved logins are listed first. */
const withLogins = params.get("logins") === "1";
/** The generated password in the field ("generated" modes) is weaker than usual: the site's rules. */
const weaker = params.get("weaker") === "1";
/** The browser's passkey list is hidden on the field: offer to show it (see passkeyRow). */
let hiddenPasskeys = params.get("passkeys") === "1";
/** The browser's own password manager filled the form too: offer to turn it off (see browserFillLine). */
let browserFilled = params.get("browserFilled") === "1";
/**
 * Opened on focus alone (autofocus, Tab): with nothing saved for the site, the menu stays hidden
 * until the user clicks the field or presses ↓. Over once anything has been shown.
 */
let quiet = params.get("quiet") === "1";
/** The "nothing saved" view held back while quiet, drawn when the user asks for the menu. */
let heldEmpty: (() => void) | undefined;
const panel = document.getElementById("menu") as HTMLElement;
panel.setAttribute("aria-label", t("menu_saved_passwords"));
/** "Mac" or "PC": the computer showing Apple's code. Known long before a code is asked for. */
let computer = "Mac";
/** What's shown while a verification code is fetched: macOS checks it's the user, Windows doesn't. */
let fetchingCode = t("confirm_you_wait");
void platform().then((os) => {
  computer = computerName(os);
  if (os === "windows") fetchingCode = t("getting_code");
});
/** A verification code is being fetched: its rows stay on screen, not redrawn. */
let fillingCode = false;

/** How many choices are being carried out (a later one may replace an earlier one). */
let carryingOut = 0;

/**
 * Carries out a choice that ends in a fill. Meanwhile the menu stays where it is on the page (see
 * MenuHost), which hears of it before the choice itself; drawing something else ends that.
 */
async function carryOut<T>(choice: () => Promise<T>): Promise<T> {
  carryingOut++;
  reportSize();
  try {
    return await choice();
  } finally {
    carryingOut--;
  }
}

// --- clickjacking guard ------------------------------------------------------------------------
// Where the browser supports IntersectionObserver v2, it reports whether this frame is actually
// visible on screen (not covered, not transparent). Clicks count only after 300 ms of visibility.

let visibleSince: number | undefined;
const tracksVisibility = "IntersectionObserverEntry" in window && "isVisible" in IntersectionObserverEntry.prototype;
if (tracksVisibility) {
  const options = { trackVisibility: true, delay: 100 } as IntersectionObserverInit;
  new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const visible = (entry as IntersectionObserverEntry & { isVisible: boolean }).isVisible;
      visibleSince = visible ? (visibleSince ?? performance.now()) : undefined;
    }
  }, options).observe(panel);
}

function deliberate(event: Event): boolean {
  if (!event.isTrusted) return false;
  if (!tracksVisibility) return true;
  return visibleSince !== undefined && performance.now() - visibleSince >= 300;
}

// --- rendering ---------------------------------------------------------------------------------

/** The user is typing their own password into the field: the menu stays hidden until asked for. */
let typingOwn = false;

/** Asks for room for the whole list (the host caps it; beyond that the list scrolls). */
function reportSize() {
  // nothing in the panel (hidden): no frame, not an empty one a border high
  if (typingOwn || panel.childElementCount === 0) {
    void send({ type: "menu-resize", nonce, height: 0 }).catch(() => {});
    return;
  }
  const root = getComputedStyle(document.documentElement);
  const borders =
    panel.offsetHeight -
    panel.clientHeight +
    Number.parseFloat(root.borderTopWidth) +
    Number.parseFloat(root.borderBottomWidth);
  // scrollHeight is rounded, the content may be a fraction taller: one spare pixel keeps a list
  // that fits from scrolling by that fraction
  const height = panel.scrollHeight + borders + 1;
  const busy = fillingCode || carryingOut > 0;
  void send({ type: "menu-resize", nonce, height, ...(busy && { busy }) }).catch(() => {});
}

function close() {
  void send({ type: "menu-close", nonce }).catch(() => {});
}

/** Out of the way, like Safari: hidden but still open, back once the field is emptied or asks again. */
function hide() {
  panel.replaceChildren();
  void send({ type: "menu-resize", nonce, height: 0 }).catch(() => {});
}

/**
 * Draws the view on screen again, for "menu-passkeys". Set by the views that show passkeyRow,
 * right after they render; any other view (a code being typed, Touch ID) clears it.
 */
let redraw: (() => void) | undefined;

/** The menu lists the page's logins (or says there are none): what a sync elsewhere may change. */
let listingLogins = false;

function render(...children: (Node | null)[]) {
  redraw = undefined;
  listingLogins = false;
  quiet = false;
  heldEmpty = undefined;
  panel.replaceChildren(...children.filter((c): c is Node => c !== null));
  // right away: the frame stays hidden until the first report, and a hidden frame gets no
  // animation frames (reading the size lays the panel out synchronously)
  reportSize();
}

function row(
  svgPath: string,
  title: string,
  detail: string,
  onChoose: () => void,
  detailClass = "detail",
  /** The account it's from: a badge on the icon. */
  from?: AccountView,
): HTMLButtonElement {
  const button = h(
    "button",
    { class: "row", attrs: { role: "option" } },
    // a saved login: the popup's look, an initial with its account's badge (anything else: its glyph)
    from
      ? h(
          "span",
          { class: svgPath === KEY ? "avatar" : "avatar glyph" },
          svgPath === KEY ? (title[0] ?? "?").toUpperCase() : icon(svgPath),
          providerBadge(from.provider, from.label),
        )
      : icon(svgPath),
    h(
      "span",
      { class: "text" },
      h("span", { class: "title", textContent: title }),
      detail ? h("span", { class: detailClass, textContent: detail }) : null,
    ),
  );
  button.addEventListener("click", (event) => {
    if (deliberate(event)) onChoose();
    // nothing happens, and only a report of the page can say why
    else if (event.isTrusted) void send({ type: "menu-click-ignored", nonce }).catch(() => {});
  });
  return button;
}

/**
 * Marks a row's username, address or card number as data: it reads in its own direction (a phone
 * number left to right, also in Arabic) and stays on one line.
 */
function asData(button: HTMLButtonElement, part: "title" | "detail" = "title"): HTMLButtonElement {
  button.querySelector(`.${part}`)?.setAttribute("dir", "auto");
  return button;
}

/** "Last used", quietly at the end of the login's row, when it's the one last filled on the site. */
function withLastUsed(button: HTMLButtonElement, isLastUsed: boolean): HTMLButtonElement {
  if (isLastUsed) button.append(h("span", { class: "last-used", textContent: t("last_used") }));
  return button;
}

/** What the menu says of a fill that did nothing (see fillError): the page can be reported then. */
let nothingFilled: string | undefined;

function message(text: string, isError = false) {
  const said = h("div", { class: isError ? "message error" : "message", textContent: text });
  if (!isError || text !== nothingFilled) return said;
  const report = h("button", { class: "message-action", type: "button", textContent: t("report_page") });
  report.addEventListener("click", () => {
    void send({ type: "open-report", nonce })
      .catch(() => {})
      .then(close);
  });
  said.append(" ", report);
  return said;
}

/** What the menu shows: what needs an unlocked session ("unlocked"), the way to unlock, or neither. */
let view: "unlocked" | "locked" | "other" = "other";

// the logins shown, so typing in the field can narrow them down without asking again
let loginsView: { logins: Login[]; hostname: string; chosen?: string; lastUsed?: string; error?: string } | undefined;
/** Whether the logins listed come with rows to unlock the accounts still locked (theirs aren't listed). */
let offeredUnlock = false;
/** What the user typed into the username field: only logins starting with it are listed. */
let query = "";
/** Whether the user asked for the logins besides the one chosen on the sign-in's previous step. */
let showOthers = false;
/** Whether the user asked for the logins saved for other sites, kept behind a row while the page has its own. */
let showElsewhere = false;
/** The page asks for a passkey on this field: the ones saved for it, listed above the logins (docs/passkeys.md). */
let ourPasskeys: PasskeyRef[] = [];

async function showLogins(error?: string) {
  view = "unlocked";
  let result: Awaited<ReturnType<typeof send<{ type: "list-logins" }>>>;
  try {
    result = await send({ type: "list-logins" });
  } catch (e) {
    return render(message(messageOf(e), true));
  }
  insecurePage = result.insecure === true;
  ourPasskeys = result.passkeys ?? [];
  if (result.logins.length === 0 && ourPasskeys.length > 0) {
    loginsView = undefined;
    const draw = () => {
      const rows = passkeyChoiceRows();
      if (rows.length === 0) return hide();
      render(...rows, error ? message(error, true) : null, footer([...belowRows(query.trim()), browserFillLine()]));
      redraw = draw;
      listingLogins = true;
    };
    return draw();
  }
  if (result.logins.length === 0) {
    loginsView = undefined;
    if (orGenerate) return showGenerate();
    const draw = () => {
      render(
        message(noneSaved(result.hostname)),
        ...lockedRows(),
        ...openAppRows(),
        passkeyRow(),
        insecureRow(),
        footer([browserFillLine()]),
      );
      redraw = draw;
      listingLogins = true;
    };
    // nothing to offer on focus alone: out of the way until asked for (the passkey row is an offer)
    if (quiet && !hiddenPasskeys) {
      heldEmpty = draw;
      redraw = draw;
      return hide();
    }
    return draw();
  }
  loginsView = {
    logins: result.logins,
    hostname: result.hostname ?? "",
    ...(result.chosen !== undefined ? { chosen: result.chosen } : {}),
    ...(result.lastUsed !== undefined ? { lastUsed: result.lastUsed } : {}),
    ...(error ? { error } : {}),
  };
  renderLogins();
}

function renderLogins() {
  if (!loginsView) return;
  const { logins, hostname, chosen, lastUsed, error } = loginsView;
  const prefix = query.trim();
  const left = loginsFor(logins, query, { onPasswordField, chosen, showOthers });
  // nothing starts with what's typed (a new username, probably)
  if (!left) return hide();
  const { shown, others } = left;
  const sources = sourceAccounts(logins);
  const mark = lastUsedMark(shown, lastUsed);
  render(
    ...passkeyChoiceRows(),
    ...loginRows(
      shown,
      { hostname, collapse: !prefix, redraw: renderLogins, ...(chosen !== undefined ? { chosen } : {}) },
      ({ ref, username, account }, site) =>
        withLastUsed(
          asData(row(KEY, username || t("no_username"), site, () => void fill(ref), "detail", sources.get(account))),
          ref === mark,
        ),
    ),
    others > 0 ? othersRow(others, renderLogins) : null,
    error ? message(error, true) : null,
    footer([...belowRows(prefix), browserFillLine()]),
  );
  redraw = renderLogins;
  listingLogins = true;
}

/** Below the logins: unlocking the accounts still locked, the app, the browser's passkeys (a line only above some). */
function belowRows(prefix: string): HTMLButtonElement[] {
  return [...(prefix ? [] : lockedRows()), ...openAppRows(), prefix ? null : passkeyRow(), insecureRow()].filter(
    (node): node is HTMLButtonElement => node !== null,
  );
}

/** Our passkeys for the site, first: those whose username starts with what's typed. */
function passkeyChoiceRows(): HTMLButtonElement[] {
  const prefix = query.trim().toLowerCase();
  return ourPasskeys
    .filter((passkey) => !prefix || passkey.username.toLowerCase().startsWith(prefix))
    .map((passkey) =>
      asData(
        row(
          PASSKEY,
          passkey.username || t("no_username"),
          t("menu_passkey_detail"),
          () => void usePasskey(passkey.ref),
          "detail",
          accountViews.find((a) => a.id === passkey.account),
        ),
      ),
    );
}

/** Signs in with one of our passkeys: the page's request gets it, and the menu goes. */
async function usePasskey(ref: string) {
  try {
    await send({ type: "use-passkey-from-menu", nonce, ref });
    await send({ type: "menu-close", nonce }).catch(() => {});
  } catch (e) {
    await showLogins(messageOf(e));
  }
}

/**
 * "No saved passwords for github.com", and with an account still locked, in which it looked: the
 * locked one may well have some.
 */
function noneSaved(hostname: string | undefined): string {
  const site = hostname ?? t("this_site");
  const open = accountViews.filter((a) => usableAccount(a) && a.state === "unlocked");
  const locked = accountViews.some((a) => usableAccount(a) && a.state !== "unlocked");
  const [only] = open;
  return locked && open.length === 1 && only
    ? t("no_saved_passwords_in", { site, account: only.label })
    : t("no_saved_passwords", { site });
}

/**
 * The account each login is from, for its badge. Shown even with one account: the menu looks like
 * the browser's own suggestions, and the badge says whose these are.
 */
function sourceAccounts(logins: { account: string }[]): Map<string, AccountView> {
  return accountsOf(logins, accountViews);
}

/**
 * What's below a list (unlocking another account, opening an app), under a line, pinned to the
 * bottom of a list long enough to scroll, so it's never 20 logins away. Nothing: no line either.
 */
function footer(items: (Node | null)[]): HTMLElement | null {
  const rows = items.filter((item): item is Node => item !== null);
  if (rows.length === 0) return null;
  return h("div", { class: "menu-footer" }, h("hr", { class: "separator" }), ...rows);
}

/**
 * Rows for logins, each with the site it's saved for: the page's own (and the one chosen on the
 * previous step), then under a line those offered from a sibling subdomain or related domain. With
 * none of its own (Google's sign-in, saved for myaccount.google.com), no line: they're the page's.
 * A self-hosted domain may offer a dozen from other sites: with `collapse`, they wait behind a row.
 */
function loginRows(
  logins: Login[],
  options: { hostname: string; chosen?: string; collapse: boolean; redraw: () => void },
  make: (login: Login, site: string) => HTMLButtonElement,
): Node[] {
  const { hostname, chosen, collapse, redraw } = options;
  const { own, others, collapsed } = loginGroups(logins, { chosen, collapse, showElsewhere });
  const rows = (list: Login[]) => list.map((login) => make(login, login.site ?? hostname));
  if (others.length === 0) return rows(own);
  const line = h("hr", { class: "separator" });
  if (!collapsed) return [...rows(own), line, ...rows(others)];
  const more = h("button", {
    class: "row others",
    textContent: tn("menu_more_from_other_sites", others.length),
    attrs: { role: "option" },
  });
  more.addEventListener("click", () => {
    const at = [...panel.querySelectorAll(".row")].indexOf(more);
    showElsewhere = true;
    redraw();
    // keyboard users carry on at the first login that just appeared
    panel.querySelectorAll<HTMLElement>(".row")[at]?.focus();
  });
  return [...rows(own), line, more];
}

function othersRow(count: number, showAll: () => void) {
  const button = h("button", {
    class: "row others",
    textContent: tn("other_accounts", count),
    attrs: { role: "option" },
  });
  button.addEventListener("click", () => {
    showOthers = true;
    showAll();
    // keyboard users carry on at the first account that just appeared
    panel.querySelectorAll<HTMLElement>(".row")[1]?.focus();
  });
  return button;
}

// the verification codes shown; the digits never reach the menu, only the account and site
let codesView:
  | {
      codes: OneTimeCodeView[];
      hostname: string;
      signedInAs?: string;
      note?: string;
      setups: CodeSetupView[];
      unlockAgain?: string;
    }
  | undefined;

async function showCodes(error?: string) {
  view = "unlocked";
  let result: Awaited<ReturnType<typeof send<{ type: "list-one-time-codes" }>>>;
  try {
    result = await send({ type: "list-one-time-codes" });
  } catch (e) {
    return render(message(messageOf(e), true));
  }
  const { setups = [], unlockAgain } = result;
  if (result.codes.length === 0 && setups.length === 0 && unlockAgain === undefined) {
    codesView = undefined;
    const draw = () =>
      render(message(t("menu_no_codes", { site: result.hostname ?? t("this_site") })), ...openAppRows());
    // on focus alone, out of the way until asked for, or until a code arrives
    if (quiet) {
      heldEmpty = draw;
      return hide();
    }
    return draw();
  }
  codesView = {
    codes: result.codes,
    hostname: result.hostname ?? "",
    ...(result.signedInAs !== undefined ? { signedInAs: result.signedInAs } : {}),
    ...(error ? { note: error } : {}),
    setups,
    ...(unlockAgain !== undefined ? { unlockAgain } : {}),
  };
  renderCodes();
}

function renderCodes(note = codesView?.note, isError = true) {
  if (!codesView) return;
  const { codes, signedInAs, setups, unlockAgain } = codesView;
  // right after signing in: that account's code, the others a click away
  const current = signedInAs?.toLowerCase();
  const focused =
    current !== undefined && codes[0]?.username.toLowerCase() === current && !showOthers && codes.length > 1;
  const shown = focused ? codes.slice(0, 1) : codes;
  const saved = [
    ...shown.map((code) =>
      row(
        TIMER,
        t("verification_code"),
        code.username ? `${code.username} · ${code.domain}` : code.domain,
        () => void fillCode(code),
      ),
    ),
    ...(focused ? [othersRow(codes.length - 1, () => renderCodes(undefined))] : []),
  ];
  const adding = setups.flatMap((setup) => codeSetupRows(setup, setups.length > 1));
  // a setup that's in a login already: its code is what the page waits for
  const parts = (setups.some(isAdded) ? [saved, adding] : [adding, saved]).filter((part) => part.length > 0);
  // unlocking here, for a locked account's row: what was asked for is listed after
  offeredUnlock = setups.some(({ targets }) => targets.some(({ kind }) => kind === "unlock"));
  render(
    ...parts.flatMap((part, i) => (i === 0 ? part : [h("hr", { class: "separator" }), ...part])),
    unlockAgain === undefined ? null : unlockAgainRow(unlockAgain),
    note ? message(note, isError) : null,
    footer(openAppRows()),
  );
}

/** What can be done with an authenticator setup the page shows (docs/adding-codes.md). `named`: one of several. */
function codeSetupRows(setup: CodeSetupView, named: boolean): Node[] {
  const name = setupName(setup);
  const rows = setupRows(setup, accountViews);
  if (rows.length === 0) return [];
  return [
    ...(named && name ? [message(name)] : []),
    ...rows.flatMap((item): Node[] => {
      const { account, action } = item;
      if (action.do === "unlock") return unlockRows(false, { account: account.id, title: item.title });
      const button = row(item.glyph, item.title, item.detail, () => void actOnSetup(item), "detail", account);
      return [...(item.ask ? [message(item.ask)] : []), item.says ? button : asData(button, "detail")];
    }),
  ];
}

function actOnSetup({ setup, account: { id: account }, action }: SetupRow) {
  switch (action.do) {
    case "add":
      return addCode(setup, account, action.ref === undefined ? {} : { ref: action.ref });
    case "replace":
      return confirmReplace(action.username, () => void addCode(setup, account, { ref: action.ref, replace: true }));
    case "open":
      return addInApp(setup, account, action.ref === undefined ? {} : { ref: action.ref });
    case "copy":
      return copySetupKey(setup, account);
    case "fill":
      return fillAdded(setup);
    case "show-app":
      return openApp(account);
  }
}

/** Replacing a code can't be undone, and it may be the only way into the account: asked first. */
function confirmReplace(username: string, replace: () => void) {
  render(
    message(t("code_replace_ask", { username })),
    row(REFRESH, t("code_replace_confirm"), "", replace),
    row(CANCEL, t("cancel"), "", () => renderCodes()),
  );
  panel.querySelector<HTMLElement>(".row")?.focus();
}

/** Runs one thing at a time with a setup, saying `note` meanwhile; what's listed may differ after it. */
async function withSetup(note: string, act: () => Promise<string | undefined>) {
  if (fillingCode) return;
  fillingCode = true;
  renderCodes(note, false);
  let error: string | undefined;
  try {
    error = await act();
  } catch (e) {
    error = messageOf(e);
  }
  fillingCode = false;
  await showCodes(error);
}

/** When filled, the content script closes the menu. */
const unlessFilled = (result: string) => (result === "filled" ? undefined : fillError(result));

function addCode(setup: string, account: string, login: { ref?: string; replace?: boolean } = {}) {
  return withSetup(t("code_adding"), async () =>
    unlessFilled((await send({ type: "add-code", nonce, setup, account, ...login })).result),
  );
}

function addInApp(setup: string, account: string, login: { ref?: string } = {}) {
  return withSetup(t("loading"), async () => {
    await send({ type: "add-code-in-app", nonce, setup, account, ...login });
    return undefined;
  });
}

function fillAdded(setup: string) {
  return withSetup(t("menu_filling_in"), async () =>
    unlessFilled((await send({ type: "fill-added-code", nonce, setup })).result),
  );
}

function copySetupKey(setup: string, account: string) {
  return withSetup(t("copied"), async () => {
    const { key } = await send({ type: "copy-setup-key", nonce, setup, account });
    if (!copyText(key)) return t("error_copy");
    void send({ type: "copied" }).catch(() => {});
    return undefined;
  });
}

async function openApp(account: string) {
  await send({ type: "open-passwords-app", account }).catch(() => {});
  close();
}

/** A code added in the account's app shows up here only after the next unlock: the user decides when. */
function unlockAgainRow(id: string): HTMLButtonElement | null {
  const account = accountViews.find((a) => a.id === id);
  if (!account) return null;
  return row(LOCK, t("code_unlock_again"), account.label, async () => {
    view = "locked";
    await send({ type: "lock", account: id }).catch(() => {});
    if (account.unlock.kind !== "pairing-code") return showLocked();
    await (touchId ? unlockWithTouchId() : startPairing());
  });
}

async function fillCode(code: OneTimeCodeView) {
  // macOS checks it's the user before Apple Passwords gives the code; the rows stay, to choose again
  const focusedIndex = Array.from(panel.querySelectorAll(".row")).indexOf(document.activeElement as Element);
  fillingCode = true;
  renderCodes(fetchingCode, false);
  panel.querySelectorAll<HTMLElement>(".row")[Math.max(focusedIndex, 0)]?.focus();
  try {
    const { result } = await send({ type: "fill-one-time-code-from-menu", nonce, id: code.id });
    fillingCode = false;
    // when filled, the content script closes the menu
    if (result !== "filled") await showCodes(fillError(result));
  } catch (e) {
    // chosen again (say, after dismissing Touch ID): that newer choice carries on
    if ((e as { code?: string }).code === "superseded") return;
    fillingCode = false;
    await showCodes(messageOf(e));
  }
}

// --- payment cards -------------------------------------------------------------------------------

/** A card is being filled: its rows stay on screen, not redrawn. */
let fillingCard = false;

async function showCards(error?: string) {
  view = "unlocked";
  let cards: CardRef[];
  try {
    cards = await send({ type: "list-cards" });
  } catch (e) {
    return render(message(messageOf(e), true));
  }
  // gone since the menu was asked for (deleted in a sync, say): nothing to offer
  if (cards.length === 0) return error ? render(message(error, true)) : close();
  render(
    ...cards.map((card) =>
      asData(
        row(PAYMENT_CARD, cardTitle(card), cardDetail(card), () => void fillCard(card.ref)),
        "detail",
      ),
    ),
    error ? message(error, true) : null,
    footer(openAppRows()),
  );
}

/** What the user named the card, else its network. */
function cardTitle({ name, brand }: CardRef): string {
  return name || brand || t("card");
}

/** "Visa •••• 4242 · 08/27": enough to tell cards apart, the network only if the title isn't it. */
function cardDetail(card: CardRef): string {
  const { name, brand, last4, expiry } = card;
  const number = [name && brand ? brand : "", last4 ? `•••• ${last4}` : ""].filter(Boolean).join(" ");
  const expires = expiry
    ? `${String(expiry.month).padStart(2, "0")}/${String(expiry.year % 100).padStart(2, "0")}`
    : "";
  return [number, expires].filter(Boolean).join(" · ");
}

async function fillCard(ref: string) {
  if (fillingCard) return;
  fillingCard = true;
  try {
    const { result } = await carryOut(() => send({ type: "fill-card-from-menu", nonce, ref }));
    // when filled, the content script closes the menu
    if (result !== "filled") await showCards(fillError(result));
  } catch (e) {
    await showCards(messageOf(e));
  } finally {
    fillingCard = false;
  }
}

browser.runtime.onMessage.addListener((request: MenuMessage, sender) => {
  if (sender.id !== browser.runtime.id) return false;
  // sent straight here by our content script as the user types in the field
  // (an empty query, on a click or ↓ in the field: everything again, even over a typed password)
  if (request.type === "menu-filter" && nonce && request.nonce === nonce) {
    query = request.query;
    // asked for before the menu had anything to show: it shows, even with nothing saved
    if (request.asked) {
      quiet = false;
      heldEmpty?.();
    }
    if (typingOwn && !query) {
      typingOwn = false;
      reportSize();
    }
    renderLogins();
    // only our passkeys listed (no logins saved): they narrow down the same way
    if (!loginsView && ourPasskeys.length > 0 && listingLogins) redraw?.();
    // while iCloud is asked something, its answer redraws the menu, filtered by then
    if (mode === "email" && asking === 0) renderEmail(lastSuggestions);
  }
  // typing a password of one's own: out of the way, like Safari; back once the field is emptied
  if (request.type === "menu-typing" && nonce && request.nonce === nonce && onPasswordField) {
    if (typingOwn !== request.typing) {
      typingOwn = request.typing;
      reportSize();
    }
  }
  // the menu sits above its field: listed bottom-up, the first item nearest the field
  if (request.type === "menu-placement" && nonce && request.nonce === nonce) {
    document.documentElement.classList.toggle("above", request.above);
  }
  // the page tagged the field for passkeys after the menu opened (an autofocused field, say)
  if (request.type === "menu-passkeys" && nonce && request.nonce === nonce && !hiddenPasskeys) {
    hiddenPasskeys = true;
    redraw?.();
  }
  // the browser filled the form after the menu opened (the user picked one of its passwords)
  if (request.type === "menu-browser-filled" && nonce && request.nonce === nonce && !browserFilled) {
    browserFilled = true;
    redraw?.();
  }
  // unlocked or locked elsewhere, like the popup
  if (request.type === "accounts-changed") void accountsChanged(request.unlocked);
  // a sync brought logins added elsewhere (Bitwarden's web vault, say): list them again
  if (request.type === "logins-changed" && listingLogins) void (mode === "email" ? showEmail() : showLogins());
  // Hide My Email was turned on in the popup, or the user said no there: show what's offered now
  if (request.type === "hide-my-email-changed" && awaitingConsent) {
    awaitingConsent = false;
    void showEmail(justTurnedOn);
  }
  // a sync brought cards added (or removed) elsewhere: list them again, unless one is being filled
  if (request.type === "cards-changed" && kind === "card" && view === "unlocked" && !fillingCard) void showCards();
  // a new code arrived (by SMS, say): list them again, unless one is being filled
  if (request.type === "one-time-codes-changed" && kind === "one-time-code" && view === "unlocked") {
    if (!fillingCode) void showCodes();
  }
  return false;
});

async function showGenerate(error?: string) {
  view = "unlocked";
  let passwords: Awaited<ReturnType<typeof send<{ type: "generate-passwords"; nonce: string }>>>;
  try {
    passwords = await send({ type: "generate-passwords", nonce });
  } catch (e) {
    return render(message(messageOf(e), true));
  }
  // the site's rules leave nothing worth suggesting: say so quietly, the user types their own
  if ("unavailable" in passwords) {
    return render(message(t("menu_no_suggestion", { reason: passwords.unavailable })), footer(openAppRows()));
  }
  const { strong, alphanumeric } = passwords;
  render(
    // a form that doesn't say whose password this is (a reset): say who we'll save it for
    passwords.account ? message(t("menu_for_account", { account: passwords.account })) : null,
    ...passwordRow(
      strong.strength === "strong" ? t("menu_strong_password") : t("menu_suggested_password"),
      strong,
      () => void useGenerated("strong"),
    ),
    ...(alphanumeric
      ? passwordRow(t("menu_without_special"), alphanumeric, () => void useGenerated("alphanumeric"))
      : []),
    error ? message(error, true) : null,
    footer(openAppRows()),
  );
}

/** Shows the first characters only (and the hyphens), so a shared screen doesn't give it away; nothing of a weaker one. */
function masked(password: string, strength: Suggestion["strength"]): string {
  // a short password held back by the site's rules: any character shown would give too much away
  if (strength !== "strong") return "•".repeat(password.length);
  return [...password].map((c, i) => (i < 3 || c === "-" ? c : "•")).join("");
}

/** How long the copy button shows it copied. */
const COPIED_MS = 1_500;

/**
 * Copies `password`, for a form that doesn't take it in every field: the user pastes it there. It
 * sits inside a row, whose own click (choosing it) it keeps to itself.
 */
function copyButton(password: string): HTMLElement {
  const label = t("copy_password");
  const button = h("span", { class: "copy", title: label }, icon(COPY));
  button.setAttribute("role", "button");
  button.setAttribute("aria-label", label);
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    if (!deliberate(event) || !copyText(password)) return;
    void send({ type: "copied" }).catch(() => {});
    button.replaceChildren(icon(CHECK));
    button.title = t("copied");
    setTimeout(() => {
      button.replaceChildren(icon(COPY));
      button.title = label;
    }, COPIED_MS);
  });
  return button;
}

/**
 * A generated password, partly hidden. Hovering the eye shows it. The eye sits inside the row,
 * so a click on it is a click on the row.
 */
function passwordRow(title: string, { password, strength, limit }: Suggestion, onChoose: () => void): HTMLElement[] {
  const choice = row(KEY, title, masked(password, strength), onChoose, "detail password");
  const detail = choice.querySelector(".password") as HTMLElement;
  const eye = h("span", { class: "reveal", title: t("show_password") }, icon(EYE));
  // every move over the eye shows it (sturdier than relying on a single enter event)
  eye.addEventListener("pointermove", () => {
    if (detail.textContent !== password) detail.textContent = password;
  });
  eye.addEventListener("pointerleave", () => {
    detail.textContent = masked(password, strength);
  });
  if (strength === "strong") {
    choice.append(eye, copyButton(password));
    return [choice];
  }
  // weaker than usual because of the site's rules: a badge says why, on hover or click
  const why = limit ?? t("menu_weaker");
  const note = h("div", { class: "message", textContent: why, id: `why-${++notes}`, hidden: true });
  choice.setAttribute("aria-describedby", note.id);
  const badge = h("span", { class: `badge ${strength}`, title: why }, icon(WARNING));
  badge.setAttribute("role", "button");
  badge.setAttribute("aria-label", t("menu_why_weaker"));
  badge.addEventListener("click", (event) => {
    // the badge sits inside the row: don't let the click choose the row
    event.stopPropagation();
    note.hidden = !note.hidden;
    reportSize();
  });
  choice.append(badge, eye, copyButton(password));
  return [choice, note];
}

/** Numbers the notes under password rows, for aria-describedby. */
let notes = 0;

/** Fills the password in now; Apple Passwords asks to save it when the form is submitted. */
async function useGenerated(style: "strong" | "alphanumeric") {
  try {
    const { result } = await carryOut(() => send({ type: "use-generated-password", nonce, style }));
    // when filled, the content script closes the menu
    if (result === "filled") return;
    await showGenerate(fillError(result));
  } catch (e) {
    await showGenerate(messageOf(e));
  }
}

/** The field already holds a password we generated: it can still be copied, for a field it didn't go into. */
async function showGeneratedDone(saved: boolean) {
  const filled = await send({ type: "filled-password", nonce }).catch(() => undefined);
  const done = saved
    ? row(
        CHECK,
        weaker ? t("menu_password_saved") : t("menu_strong_password_saved"),
        t("menu_in_apple_passwords"),
        () => close(),
      )
    : row(KEY, weaker ? t("menu_suggested_password") : t("menu_strong_password"), t("menu_asked_to_save"), () =>
        close(),
      );
  if (filled?.password) done.append(copyButton(filled.password));
  render(
    done,
    row(KEY, t("menu_choose_different"), "", () => void showGenerate()),
    footer(openAppRows()),
  );
}

// --- email fields: Hide My Email --------------------------------------------------------------

/** How many requests to iCloud are under way; typing in the field waits for their answers. */
let asking = 0;

async function whileAsking<T>(request: Promise<T>): Promise<T> {
  asking++;
  try {
    return await request;
  } finally {
    asking--;
  }
}

async function showEmail(then: (suggestions: EmailSuggestions) => unknown = renderEmail) {
  // asking iCloud can take a second or two: show that something is happening, unless it's quick
  // (a wait, not an answer: the menu stays as quiet as it was)
  const loading = setTimeout(() => {
    const wasQuiet = quiet;
    render(loadingRow(ENVELOPE, t("hide_my_email")));
    quiet = wasQuiet;
  }, 150);
  try {
    const [suggestions, status] = await Promise.all([
      whileAsking(send({ type: "email-suggestions", nonce, logins: withLogins })),
      send({ type: "get-status" }).catch(() => undefined),
    ]);
    noteTouchId(status?.accounts);
    clearTimeout(loading);
    await then(suggestions);
  } catch (e) {
    render(message(messageOf(e), true));
  } finally {
    clearTimeout(loading);
  }
}

/** A row that can't be chosen yet, with a spinner. */
function loadingRow(svgPath: string, title: string): HTMLElement {
  return h(
    "div",
    { class: "row loading", attrs: { "aria-busy": "true" } },
    icon(svgPath),
    h(
      "span",
      { class: "text" },
      h("span", { class: "title", textContent: title }),
      h("span", { class: "detail", textContent: t("loading") }),
    ),
    h("span", { class: "spinner", attrs: { "aria-hidden": "true" } }),
  );
}

// the menu's last answer, so one part can be redrawn without asking again
/** Apple's sheet was closed without an address since this menu opened. */
let sheetClosed = false;
let lastSuggestions: EmailSuggestions = { hideMyEmail: { state: "off" }, contacts: { state: "off" } };

function renderEmail(suggestions: EmailSuggestions, error?: string) {
  lastSuggestions = suggestions;
  const offer = emailOffer(suggestions, query, sheetClosed);
  const { typing } = offer;
  const { logins } = suggestions;

  listingLogins = false;
  view = logins?.state === "ready" ? "unlocked" : logins?.state === "locked" ? "locked" : "other";
  const saved: Node[] = [];
  if (offer.logins) {
    const sources = sourceAccounts(offer.logins.logins);
    const mark = lastUsedMark(offer.logins.logins, logins?.state === "ready" ? logins.lastUsed : undefined);
    saved.push(
      ...loginRows(
        offer.logins.logins,
        { hostname: offer.logins.hostname, collapse: !typing, redraw: () => renderEmail(suggestions, error) },
        ({ ref, username, account }, site) =>
          withLastUsed(
            asData(
              row(
                KEY,
                username || t("no_username"),
                site,
                () => void fillSavedLogin(ref),
                "detail",
                sources.get(account),
              ),
            ),
            ref === mark,
          ),
      ),
    );
    // accounts still locked: their logins aren't among these
    if (offer.logins.withLocked) saved.push(...lockedRows());
  } else if (offer.unlock) {
    saved.push(...unlockRows());
  }

  const own: Node[] = [];
  const { contacts, hideMyEmail: hme } = offer;
  if (contacts === "hint") own.push(companionHintRow());
  else if (contacts === "needs-contacts") own.push(message(t("menu_allow_contacts")));
  else if (contacts) {
    for (const email of contacts.emails) {
      own.push(asData(row(PERSON, email, t("menu_from_contact_card"), () => void fillOwnEmail(email))));
    }
  }

  const rows: Node[] = [];
  if (hme === "hint") rows.push(hintRow());
  else if (hme === "needs-icloud-plus") {
    rows.push(
      row(ENVELOPE, t("menu_hme_needs_plus"), t("menu_learn_icloud_plus"), async () => {
        await send({ type: "open-icloud-plus" }).catch(() => {});
        close();
      }),
    );
  } else if (hme) {
    for (const address of hme.addresses) {
      rows.push(asData(row(ENVELOPE, address, t("menu_hme_for_site"), () => void useAddress(address, false))));
    }
    if (hme.create) rows.push(createRow(hme.another === true, CREATE[hme.create]));
    if (hme.signIn) rows.push(signInRow(hme.signIn));
    if (hme.suggestApp) rows.push(companionHintRow(t("menu_hme_without_sign_in"), ENVELOPE));
  }
  if (error) rows.push(message(error, true));
  // while typing, the addresses it starts come first (nearest the field, first on ↓), Hide My Email after
  const [first, then] = typing ? [own, rows] : [rows, own];
  const all = [saved, first, then]
    .filter((section) => section.length > 0)
    .flatMap((section, i) => (i === 0 ? section : [h("hr", { class: "separator" }), ...section]));

  // an email field may carry the passkey list too (the separator only below other rows)
  const passkeys = typing ? [] : passkeyRows();
  // nothing to offer at all: closed; nothing left for what's typed: hidden until it's emptied.
  // A sign-in's field with nothing saved says so, like a login field (on a click, not on focus alone).
  if (all.length === 0 && passkeys.length === 0) {
    if (logins?.state !== "ready") return typing ? hide() : close();
    if (typing || quiet) return hide();
    render(message(noneSaved(logins.hostname)), ...openAppRows(), footer([browserFillLine()]));
    redraw = () => renderEmail(suggestions, error);
    listingLogins = true;
    return;
  }
  render(...all, ...(all.length === 0 ? passkeys.slice(1) : passkeys), footer([browserFillLine()]));
  redraw = () => renderEmail(suggestions, error);
  listingLogins = logins?.state === "ready";
}

/** A row with a ✕ that dismisses it for good (without choosing the row). */
function dismissible(hint: HTMLButtonElement, label: string, onDismiss: () => Promise<unknown>): HTMLButtonElement {
  const dismiss = h("span", { class: "dismiss", title: t("dont_show_again") }, icon(CANCEL));
  dismiss.setAttribute("role", "button");
  dismiss.setAttribute("aria-label", label);
  dismiss.addEventListener("click", (event) => {
    // the ✕ sits inside the row: don't let the click choose the row
    event.stopPropagation();
    if (deliberate(event))
      void onDismiss()
        .catch(() => {})
        .finally(close);
  });
  hint.append(dismiss);
  return hint;
}

/** Advertises the companion app, which lets the menu suggest the emails on the user's contact card. */
function companionHintRow(title = t("menu_suggest_emails"), glyph = PERSON): HTMLButtonElement {
  const hint = row(glyph, title, t("menu_suggest_emails_detail"), async () => {
    await send({ type: "open-companion-page" }).catch(() => {});
    close();
  });
  return dismissible(hint, t("pitch_dont_suggest"), () => send({ type: "dismiss-companion-emails-hint" }));
}

async function fillOwnEmail(email: string) {
  try {
    const { result } = await carryOut(() => send({ type: "fill-email", nonce, email }));
    if (result !== "filled") renderEmail(lastSuggestions, fillError(result));
  } catch (e) {
    renderEmail(lastSuggestions, messageOf(e));
  }
}

/** Fills a saved login in, as the logins menu does: the password too, if the form asks for one. */
async function fillSavedLogin(ref: string) {
  try {
    const { result } = await carryOut(() => send({ type: "fill-from-menu", nonce, ref }));
    if (result !== "filled") renderEmail(lastSuggestions, fillError(result));
  } catch (e) {
    // chosen again (say, after dismissing Touch ID): that newer choice carries on
    if ((e as { code?: string }).code === "superseded") return;
    renderEmail(lastSuggestions, messageOf(e));
  }
}

function fillError(result: string): string {
  nothingFilled = result === "menu-hidden" ? t("menu_hidden_nothing_filled") : t("menu_couldnt_fill");
  return nothingFilled;
}

/** Advertises Hide My Email until the user turns it on, or dismisses it for good with the ✕. */
function hintRow(): HTMLButtonElement {
  const hint = row(ENVELOPE, t("menu_use_hme"), t("menu_use_hme_detail"), () => void enableHideMyEmail());
  return dismissible(hint, t("menu_dont_suggest_hme"), () => send({ type: "dismiss-hide-my-email-hint" }));
}

/** Firefox: the popup is asking, and the background says once when there's an answer, or twice. */
let awaitingConsent = false;

async function enableHideMyEmail() {
  render(message(t("menu_turning_on_hme")));
  try {
    const result = await whileAsking(send({ type: "enable-hide-my-email", nonce }));
    // Firefox: the popup asks for its permission, and the background says when it's done
    if ("asking" in result) {
      awaitingConsent = true;
      render(message(t("menu_continue_in_window")));
      return;
    }
    const { logins } = lastSuggestions;
    await justTurnedOn({ ...result, ...(logins ? { logins } : {}) });
  } catch (e) {
    render(message(messageOf(e), true));
  }
}

/** Just turned on to get an address: on to making one, unless the site has one or it takes signing in. */
async function justTurnedOn(suggestions: EmailSuggestions) {
  lastSuggestions = suggestions;
  const { hideMyEmail: hme } = emailOffer(suggestions, "");
  if (typeof hme === "object" && hme.create && !hme.another) return CREATE[hme.create]();
  renderEmail(suggestions);
}

/** Creates an address with `create`. For a site that has one, that's the second choice, and says so. */
function createRow(another: boolean, create: () => Promise<void>): HTMLButtonElement {
  return another
    ? row(PLUS, t("menu_hme_create_another"), "", () => void create())
    : row(ENVELOPE, t("menu_hme_create"), t("menu_hme_create_detail"), () => void create());
}

/** The ways to make an address: which one is ours to know, so the row never says. */
const CREATE = { menu: showProposal, sheet: createInSheet };

function signInRow(why: "needed" | "needed-lasting" | "instead"): HTMLButtonElement {
  const detail = {
    needed: t("menu_hme_sign_in_detail"),
    "needed-lasting": t("menu_hme_keep_tip"),
    instead: t("menu_hme_sign_in_existing"),
  }[why];
  return row(ENVELOPE, t("menu_hme_sign_in"), detail, async () => {
    await send({ type: "open-icloud" }).catch(() => {});
    close();
  });
}

/** What the menu offered, with an address that's the site's now, whether or not it could be filled in. */
function withAddress(address: string): EmailSuggestions {
  const { hideMyEmail: hme } = lastSuggestions;
  if (hme.state !== "ready" && hme.state !== "signed-out" && hme.state !== "error") return lastSuggestions;
  const { addresses = [] } = hme;
  if (addresses.includes(address)) return lastSuggestions;
  return { ...lastSuggestions, hideMyEmail: { ...hme, addresses: [address, ...addresses] } };
}

/** Apple's Hide My Email sheet, over the browser: the menu waits for what the user does there. */
async function createInSheet() {
  render(message(t("menu_continue_in_window")));
  try {
    const { result, address } = await whileAsking(carryOut(() => send({ type: "create-hide-my-email", nonce })));
    // when filled, the content script closes the menu
    if (result === "filled") return;
    renderEmail(withAddress(address), fillError(result));
  } catch (e) {
    const { code } = e as { code?: string };
    // open for another page: nothing's wrong with it
    if (code !== "busy") sheetClosed = true;
    renderEmail(lastSuggestions, code === "cancelled" ? undefined : messageOf(e));
  }
}

async function showProposal() {
  render(message(t("menu_creating_address")));
  try {
    const { address } = await whileAsking(send({ type: "generate-hide-my-email", nonce }));
    render(
      asData(row(ENVELOPE, address, t("menu_use_address"), () => void useAddress(address, true))),
      row(REFRESH, t("menu_try_another"), "", () => void showProposal()),
    );
  } catch (e) {
    await afterICloudError(e);
  }
}

/** What the email menu shows after a Hide My Email call failed. */
async function afterICloudError(error: unknown) {
  const { code } = error as { code?: string };
  // the session ended since the menu opened: what's offered without one says it, no error needed
  if (code === "signed-out") return showEmail();
  if (code === "no-icloud-plus") renderEmail({ ...lastSuggestions, hideMyEmail: { state: "needs-icloud-plus" } });
  else renderEmail(lastSuggestions, messageOf(error));
}

async function useAddress(address: string, reserve: boolean) {
  render(message(reserve ? t("menu_setting_up_address") : t("menu_filling_in")));
  try {
    const { result } = await whileAsking(carryOut(() => send({ type: "use-hide-my-email", nonce, address, reserve })));
    // when filled, the content script closes the menu
    if (result !== "filled") {
      renderEmail(withAddress(address), fillError(result));
    }
  } catch (e) {
    await afterICloudError(e);
  }
}

/** After unlocking, here or elsewhere: the menu's real content, if it was waiting for that. */
async function unlocked() {
  if (view !== "locked" && !offeredUnlock) return;
  offeredUnlock = false;
  if (mode === "email") return showEmail();
  if (kind === "one-time-code") return showCodes();
  if (kind === "card") return showCards();
  await (kind === "new-password" ? showGenerate() : showLogins());
}

/** An account locked or unlocked elsewhere: what's listed may have gone, or grown. */
async function accountsChanged(anyUnlocked: boolean) {
  await loadAccounts();
  if (!anyUnlocked) {
    if (view === "unlocked") await (mode === "email" ? showEmail() : showLocked());
    return;
  }
  // one of several: the list again, without (or with) its logins
  if (view === "unlocked" && listingLogins) return mode === "email" ? showEmail() : showLogins();
  if (view === "unlocked" && kind === "one-time-code" && !fillingCode) return showCodes();
  if (view === "unlocked" && kind === "card" && !fillingCard) return showCards();
  await unlocked();
}

/** The accounts, as of the menu opening (or the last change): which to unlock, whether an app opens. */
let accountViews: AccountView[] = [];
const accountsLoaded = loadAccounts();

async function loadAccounts() {
  accountViews = await send({ type: "list-accounts" }).catch(() => accountViews);
}

function usableAccount(account: AccountView): boolean {
  return account.state !== "needs-setup" && account.state !== "unavailable";
}

/**
 * "Open Apple Passwords", "Open Bitwarden": a row per account with an app or web vault, which opens
 * at the page's site (Apple's at its entry, Bitwarden's searching for it).
 */
function openAppRows(): HTMLButtonElement[] {
  // a payment form: only the accounts that keep cards
  const accounts = accountViews.filter(
    (a) => usableAccount(a) && a.capabilities.openApp && (kind !== "card" || a.capabilities.cards),
  );
  return accounts.map((account) => {
    // two of one provider: told apart by their email
    const shared = accounts.some((b) => b !== account && b.label === account.label);
    const detail = shared ? (account.detail ?? "") : "";
    return row(OPEN, t("open_account", { account: account.label }), detail, async () => {
      await send({ type: "open-passwords-app", account: account.id }).catch(() => {});
      close();
    });
  });
}

async function fill(ref: string) {
  try {
    const { result } = await carryOut(() => send({ type: "fill-from-menu", nonce, ref }));
    if (result !== "filled") await showLogins(fillError(result));
  } catch (e) {
    // chosen again (say, after dismissing Touch ID): that newer choice carries on
    if ((e as { code?: string }).code === "superseded") return;
    await showLogins(messageOf(e));
  }
}

async function showLocked(error?: string) {
  view = "locked";
  const status = await send({ type: "get-status" }).catch(() => undefined);
  // unlocked meanwhile: the menu has moved on, or does now if that was before it listened
  if (view !== "locked") return;
  if (status) accountViews = status.accounts;
  noteTouchId(status?.accounts);
  if (!error && accountViews.some((a) => a.state === "unlocked" && (kind !== "card" || a.capabilities.cards))) {
    return unlocked();
  }
  const draw = () =>
    render(...unlockRows(), error ? message(error, true) : null, ...passkeyRows(), footer([browserFillLine()]));
  draw();
  redraw = draw;
}

/**
 * "Use a Passkey", last in the menu on a field where the browser's passkey list is hidden (see
 * browser-lists.ts). The page closes the menu, and the browser lists its passkeys on the next click
 * in the field. Mostly for keyboards and screen readers: a click on the icon in the field is quicker.
 */
/** Whether the logins listed are a local http page's, which the user allowed filling on (docs/local-http.md). */
let insecurePage = false;

/** On such a page, last: it isn't secure, and filling there can stop. */
function insecureRow(): HTMLButtonElement | null {
  if (!insecurePage) return null;
  return row(OPEN_LOCK, t("stop_filling_here"), t("page_not_secure"), async () => {
    await send({ type: "stop-insecure-host" }).catch(() => {});
    close();
  });
}

function passkeyRow(): HTMLButtonElement | null {
  if (!hiddenPasskeys) return null;
  // beside our own passkeys, the browser's are the other ones (as on the passkey card)
  return row(PASSKEY, ourPasskeys.length > 0 ? t("passkey_use_another") : t("menu_use_passkey"), "", () => {
    void send({ type: "menu-show-passkeys", nonce }).catch(() => {});
  });
}

/** A separator and passkeyRow, below other rows. */
function passkeyRows(): Node[] {
  const item = passkeyRow();
  return item ? [h("hr", { class: "separator" }), item] : [];
}

/**
 * Last, when the browser's own password manager filled the form too: turning it off, which the setup
 * page does (the browser asks for a permission, which this frame can't). Shown once: that or the ✕
 * ends it for good.
 */
function browserFillLine(): HTMLElement | null {
  if (!browserFilled) return null;
  const turnOff = h("button", { class: "link", type: "button", textContent: t("bp_turn_off_manager") });
  const dismiss = h("button", { class: "pitch-dismiss", type: "button", title: t("dont_show_again") }, icon(CANCEL));
  dismiss.setAttribute("aria-label", t("bp_dont_offer"));
  const line = h("div", { class: "pitch browser-fill" }, turnOff, dismiss);
  const done = () => {
    browserFilled = false;
    line.remove();
    void send({ type: "set-settings", settings: { browserFillHint: false } }).catch(() => {});
  };
  turnOff.addEventListener("click", (event) => {
    if (!deliberate(event)) return;
    done();
    void send({ type: "open-browser-passwords" })
      .catch(() => {})
      .finally(close);
  });
  dismiss.addEventListener("click", (event) => {
    if (!deliberate(event)) return;
    done();
    reportSize();
  });
  return line;
}

/** Whether the companion app can enter the code once macOS checked it's the user (as of the last status). */
let touchId = false;
/** What macOS will ask for then, if known. */
let touchIdBy: UnlockBy | undefined;
/** It enters the code without asking, as the user confirmed it before. */
let unasked = false;
/** Apple's helper is slow to start: unlocking waits for it first. */
let connecting = false;

function noteTouchId(accounts: AccountView[] | undefined) {
  const unlock = accounts?.find((a) => a.unlock.kind === "pairing-code")?.unlock;
  touchId = unlock?.kind === "pairing-code" && unlock.touchId === true;
  touchIdBy = unlock?.kind === "pairing-code" ? unlock.by : undefined;
  unasked = unlock?.kind === "pairing-code" && unlock.quiet === true;
  connecting = accounts?.some((a) => a.unlock.kind === "pairing-code" && a.connecting === true) ?? false;
}

/** What macOS will ask for, under a row that unlocks; the account instead where that isn't known. */
function unlockHint(by: UnlockBy | undefined, otherwise: string): string {
  if (by === "touch-id") return t("menu_with_touch_id");
  return by === "mac-password" ? t("menu_with_mac_password") : otherwise;
}

/**
 * One row per locked account. A code-unlocked one (Apple) unlocks here; one that takes a master
 * password opens the popup for it, so the password is never typed into this frame on a web page,
 * unless Touch ID can unlock it (through the companion app). Alone, a row says what unlocking is
 * for; with others (`named`), whose it is.
 */
/**
 * A row for an account its own app unlocks (Strongbox): it shows the app's unlock window, and the
 * menu lists the logins once the user is done there (the background says when).
 */
function appUnlockRow(account: AccountView, app: string, named: string, several: boolean): HTMLButtonElement {
  let title = named;
  const waiting = account.state === "unlocking";
  // the account is the app's (Strongbox) and its detail which one (a database): among others, named by that
  if (several && account.detail) title = t("unlock_account", { account: account.detail });
  const which = [account.label, account.detail].filter(Boolean).join(" · ");
  const detail = waiting ? t("menu_finish_in_app", { app }) : several ? t("in_app", { app }) : which;
  const button = row(LOCK, title, detail, async () => {
    try {
      await send({ type: "unlock-in-app", account: account.id });
    } catch (e) {
      return showLocked(messageOf(e));
    }
    const text = button.querySelector(".detail");
    if (text) text.textContent = t("menu_finish_in_app", { app });
  });
  return button;
}

function unlockRows(named = false, only?: { account: string; title: string }): HTMLButtonElement[] {
  // a payment form: only the accounts that keep cards
  const locked = accountViews.filter(
    (a) =>
      usableAccount(a) &&
      a.state !== "unlocked" &&
      (kind !== "card" || a.capabilities.cards) &&
      (!only || a.id === only.account),
  );
  if (only && locked.length === 0) return [];
  if (locked.length === 0) return kind === "card" ? [] : [appleUnlockRow(unlockTitle(), DISPLAY_NAME)];
  const several = named || locked.length > 1;
  return locked.map((account) => {
    const title = only?.title ?? (several ? t("unlock_account", { account: account.label }) : unlockTitle());
    // named among others, a row says whose it is: nothing more underneath (the Touch ID hint is
    // for the one way in, before anything's unlocked)
    if (account.unlock.kind === "pairing-code") return appleUnlockRow(title, several ? "" : account.label, !several);
    if (account.unlock.kind === "in-app") return appUnlockRow(account, account.unlock.app, title, several);
    const detail = several ? (account.detail ?? "") : [account.label, account.detail].filter(Boolean).join(" · ");
    if (account.unlock.touchId) {
      const hint = several ? detail : unlockHint(account.unlock.by, detail);
      return row(LOCK, title, hint, () => void passwordTouchIdUnlock(account.id));
    }
    return row(LOCK, title, detail, async () => {
      try {
        await send({ type: "open-unlock", account: account.id });
      } catch (e) {
        return showLocked(messageOf(e));
      }
      close();
    });
  });
}

/** Below the logins of the accounts unlocked: a row for each one still locked. */
function lockedRows(): HTMLButtonElement[] {
  const locked = accountViews.some((a) => usableAccount(a) && a.state !== "unlocked");
  offeredUnlock = locked;
  noteTouchId(accountViews);
  return locked ? unlockRows(true) : [];
}

function appleUnlockRow(title: string, detail: string, withHint = true): HTMLButtonElement {
  // with the companion app, nobody types the code; the row says what macOS asks for instead
  const hint = touchId && withHint ? unlockHint(touchIdBy, detail) : detail;
  return row(LOCK, title, hint, () => (touchId ? void unlockWithTouchId() : void startPairing()));
}

/** Before this browser can reach Apple Passwords: one row that opens the setup page. */
function showSetup() {
  // set up and unlocked from the popup or the setup page: this menu shows the logins then
  view = "locked";
  render(
    row(KEY, t("menu_set_up"), t("menu_choose_manager"), async () => {
      await send({ type: "open-setup-page" }).catch(() => {});
      close();
    }),
    ...passkeyRows(),
  );
  redraw = showSetup;
}

function unlockTitle() {
  if (kind === "one-time-code") return t("menu_unlock_codes");
  if (kind === "card") return t("menu_unlock_cards");
  return kind === "new-password" ? t("menu_unlock_suggest") : t("menu_unlock_passwords");
}

async function startPairing() {
  // from below the logins of another account too: once unlocked, the list again, with these
  view = "locked";
  // Apple's helper usually answers at once; when it's slow to start, say what the wait is for
  const slow = setTimeout(() => render(message(t("sb_connecting"))), 1_000);
  try {
    // fresh, like the popup: a code asked for earlier may be valid still, but its window closed
    await send({ type: "request-code", fresh: true });
  } catch (e) {
    return showLocked(messageOf(e));
  } finally {
    clearTimeout(slow);
  }
  showCodeEntry();
}

/**
 * Touch ID for an account that takes a master password. Dismissed ("Use Master Password"), the popup asks
 * for the password: it's never typed into this frame. Touch ID that stopped working (it turned
 * itself off, or the app isn't running) says why here first; the row then opens the popup.
 */
async function passwordTouchIdUnlock(account: string) {
  view = "locked";
  render(message(t("confirm_you_wait")));
  try {
    await send({ type: "unlock-with-touch-id", account });
    await unlocked();
    return;
  } catch (e) {
    const accounts = await send({ type: "list-accounts" }).catch(() => undefined);
    const still = accounts?.find((a) => a.id === account);
    if (still?.unlock.kind === "password" && still.unlock.touchId !== true) return showLocked(messageOf(e));
  }
  try {
    await send({ type: "open-unlock", account, typeInstead: true });
  } catch (e) {
    return showLocked(messageOf(e));
  }
  close();
}

async function unlockWithTouchId() {
  view = "locked";
  render(message(unasked || connecting ? t("sb_connecting") : t("confirm_you_wait")));
  try {
    await send({ type: "unlock-with-touch-id" });
    await unlocked();
  } catch (e) {
    // no helper to show a code: the row to unlock again, with what went wrong
    if ((e as { code?: string }).code === NOT_CONNECTED) return showLocked(messageOf(e));
    // otherwise the code is on screen, so typing it still works
    showCodeEntry(messageOf(e));
  }
}

function showCodeEntry(error?: string) {
  const input = h("input", {
    class: "code",
    inputMode: "numeric",
    autocomplete: "one-time-code",
    ariaLabel: t("verification_code_field"),
  });
  bindCodeInput(input, async (code) => {
    input.disabled = true;
    try {
      await send({ type: "verify-code", code });
      await unlocked();
    } catch (e) {
      // a wrong code burns the challenge; ask the Mac for a fresh one
      await send({ type: "request-code", fresh: true }).catch(() => {});
      showCodeEntry(messageOf(e));
    }
  });
  // closed Apple's code window? this brings a fresh one up
  const again = h("button", { class: "link", type: "button", textContent: t("show_code_again") });
  again.addEventListener("click", async () => {
    input.value = "";
    await send({ type: "request-code", fresh: true }).catch((e) => showCodeEntry(messageOf(e)));
    input.focus();
  });
  render(message(t("menu_enter_code", { computer })), input, error ? message(error, true) : null, again);
  void companionPitch(() => {
    void send({ type: "open-companion-page" }).catch(() => {});
    close();
  }).then((pitch) => {
    if (!pitch || !input.isConnected) return;
    panel.append(pitch);
    reportSize();
  });
  input.focus();
}

// --- keyboard ----------------------------------------------------------------------------------

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") return close();
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const items = Array.from(panel.querySelectorAll<HTMLElement>(".row, .code"));
  if (items.length === 0) return;
  event.preventDefault();
  const index = items.indexOf(document.activeElement as HTMLElement);
  // above its field, the list runs bottom-up: ↑ moves on, ↓ goes back
  const onward = document.documentElement.classList.contains("above") ? "ArrowUp" : "ArrowDown";
  if (event.key === onward) return items[Math.min(index + 1, items.length - 1)]?.focus();
  // back from the first item goes to the field on the page, keeping the menu open
  if (index <= 0) return returnToField();
  items[index - 1]?.focus();
});

function returnToField() {
  (document.activeElement as HTMLElement | null)?.blur();
  void send({ type: "menu-focus-field", nonce }).catch(() => {});
}

/** The mouse is down in the menu: focus then comes with the press, which gives it to what's pressed. */
let pressing = false;
for (const [type, down] of [
  ["mousedown", true],
  ["mouseup", false],
] as const) {
  window.addEventListener(type, () => (pressing = down), { capture: true });
}

// Focus arrives here when the user presses ↓ in the field: it goes to the first item. Not on a press:
// focusing the first item would scroll a long list back to the top under the pointer, and the press
// would end on another row, choosing nothing.
window.addEventListener("focus", () => {
  if (!pressing && !panel.contains(document.activeElement)) panel.querySelector<HTMLElement>(".row, .code")?.focus();
});

function messageOf(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error ?? "");
  return text || t("something_went_wrong");
}

// the accounts first: which rows the views below show depends on them
void accountsLoaded.then(() => {
  if (mode === "locked") void showLocked();
  else if (mode === "setup") showSetup();
  else if (mode === "generate") void showGenerate();
  else if (mode === "email") void showEmail();
  else if (mode === "codes") void showCodes();
  else if (mode === "cards") void showCards();
  else if (mode === "generated" || mode === "generated-unsaved") void showGeneratedDone(mode === "generated");
  else void showLogins();
});
