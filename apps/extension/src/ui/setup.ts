// The first thing a new user sees: a welcome, the one step that connects this browser to Apple's
// helper, and a confirmation that it worked. Shown in the popup and on the setup page (setup.html),
// which opens on install and from the inline menu.

import { unlockWith } from "./bitwarden-unlock.ts";
import "./setup.css";
import type { AccountStatus } from "../accounts/types.ts";
import {
  COMPANION_CONNECT_URL,
  COMPANION_DOWNLOAD_URL,
  ICLOUD_FOR_WINDOWS_URL,
  REPO_URL,
  SECURITY_URL,
  SETUP_COMMAND,
  SETUP_PREVIEW_COMMAND,
  WINDOWS_SETUP_COMMAND,
} from "../config.ts";
import { t, tNodes } from "../i18n.ts";
import { appleAccount, type Status, send } from "../messages.ts";
import { computerName, type Platform, platform } from "../platform.ts";
import { connectDiagram } from "./connect-diagram.ts";
import { h } from "./h.ts";
import { CHECK, icon } from "./icons.ts";
import { browserName, reportProblem } from "./report.ts";

/** How the user chose to connect. Remembered because the popup closes while they do it. */
type Route = "app" | "terminal";
const ROUTE_KEY = "setupRoute";
/** How often to look for the connection while the welcome is on screen. */
const POLL_MS = 1_500;
/** Where this flow runs, as found by setupFlow: setup differs between a Mac and Windows. */
let os: Platform = "mac";

export interface SetupAction {
  label: string;
  run: (button: HTMLButtonElement) => void;
}

export interface SetupOptions {
  /**
   * Once connected: what moves the user on to unlocking (the popup's own code box). On the setup
   * page (with `done`), Touch ID, where the companion app offers it, unlocks right there instead.
   */
  next: SetupAction;
  /** Once unlocked, where the flow can still be on screen (the setup page): what shows instead. */
  done?: () => void;
}

export interface SetupFlow {
  element: HTMLElement;
  /**
   * Goes back a step within the setup; false at its first step, where Back leaves it. Leaving
   * forgets the route chosen, so a reopened popup offers the choice again instead of coming back.
   */
  back: () => boolean;
}

/** Apple's Passwords app icon, at the top of each of its setup's screens, as in the diagram. */
function passwordsIcon(): HTMLElement {
  return h("img", { class: "passwords-icon", src: "/passwords.png", alt: "" });
}

/** The step to go back to from what each flow shows now, while it has one. */
const backSteps = new WeakMap<HTMLElement, () => void>();

/**
 * Renders the step the user is at: the welcome while this browser can't reach the helper, then
 * "connected", then (on the setup page) whatever `done` shows. It moves on by itself as setup completes. When
 * the helper can't be reached although setup is done, it says why instead of "connected".
 */
export async function setupFlow(full: Status | undefined, options: SetupOptions): Promise<SetupFlow> {
  const status = appleAccount(full);
  const root = h("div", { class: "setup" });
  const back = () => {
    const step = backSteps.get(root);
    if (step) {
      step();
      return true;
    }
    forgetRoute();
    return false;
  };
  os = await platform();
  if (os === "other") {
    root.append(
      passwordsIcon(),
      h("h1", { textContent: t("setup_needs_mac_or_pc") }),
      h("p", { class: "lead", textContent: t("setup_needs_mac_or_pc_lead") }),
    );
    return { element: root, back };
  }
  await showStep(root, status, options);
  return { element: root, back };
}

type Step = "welcome" | "connecting" | "blocked" | "unreachable" | "connected" | "done";

function stepOf(status: AccountStatus): Step {
  if (status.state === "needs-setup") return "welcome";
  if (status.state === "unavailable") return "blocked";
  if (status.connecting) return "connecting";
  if (status.state === "offline" && status.error) return "unreachable";
  return status.state === "unlocked" ? "done" : "connected";
}

async function showStep(root: HTMLElement, status: AccountStatus, options: SetupOptions) {
  switch (stepOf(status)) {
    case "welcome":
      return showWelcome(root, status, options);
    case "connecting":
      return showConnecting(root, options);
    case "blocked":
      return showBlocked(root, status, options);
    case "unreachable":
      return showUnreachable(root, status, options);
    case "done":
      return showDone(root, options);
    case "connected":
      return showConnected(root, options);
  }
}

function connected(status: AccountStatus | undefined): boolean {
  return status?.state === "locked" || status?.state === "unlocking" || status?.state === "unlocked";
}

/** Calls `check` every few seconds until it returns true, or `root` leaves the page. */
export function poll(root: HTMLElement, check: () => Promise<boolean>) {
  let shown = false;
  let busy = false;
  const timer = setInterval(async () => {
    if (!root.isConnected) {
      // not on the page yet is fine; gone again means another screen replaced it
      if (shown) clearInterval(timer);
      return;
    }
    shown = true;
    if (busy) return;
    busy = true;
    try {
      if (await check()) clearInterval(timer);
    } finally {
      busy = false;
    }
  }, POLL_MS);
}

function showWelcome(root: HTMLElement, status: AccountStatus, options: SetupOptions) {
  // The route last acted on, so a reopened popup is still waiting; one route is shown at a time,
  // so nobody thinks they need both
  let acted = savedRoute();
  let view: Route = acted ?? "app";
  const route = h("div", { class: "route" });
  const waiting = h(
    "p",
    { class: "waiting", attrs: { role: "status" } },
    h("span", { class: "spinner", attrs: { "aria-hidden": "true" } }),
    t("setup_waiting"),
  );

  function act(chosen: Route) {
    acted = chosen;
    try {
      localStorage.setItem(ROUTE_KEY, chosen);
    } catch {
      // storage can be unavailable; the popup then just forgets the choice when it closes
    }
    waiting.hidden = false;
  }

  function switchTo(next: Route) {
    view = next;
    // Windows has no companion app: its one route is the PowerShell command
    if (os === "windows") route.replaceChildren(...windowsRoute(act));
    else route.replaceChildren(...(view === "app" ? appRoute(act, switchTo) : terminalRoute(act, switchTo)));
  }
  // "forbidden": a registration with our name exists but leaves this extension out
  const repair = /forbidden/i.test(status.error ?? "");
  // The explanation comes first, before the app or command is asked for: someone who acted
  // already (and reopened the popup) or is repairing has seen it, and goes straight to the routes
  const explainFirst = acted === undefined && !repair;

  function showExplainer() {
    const next = h("button", { class: "button primary", type: "button", textContent: t("continue") });
    next.addEventListener("click", showRoutes);
    show(
      root,
      connectDiagram(os),
      h("h1", { textContent: t("setup_how_it_connects") }),
      h("p", { class: "lead", textContent: os === "windows" ? t("setup_connects_windows") : t("setup_connects_mac") }),
      h(
        "div",
        { class: "route" },
        next,
        h(
          "p",
          { class: "links" },
          h("a", {
            href: `${SECURITY_URL}#apple`,
            target: "_blank",
            rel: "noopener",
            textContent: t("setup_privacy"),
          }),
        ),
      ),
    );
  }

  function showRoutes() {
    switchTo(view);
    waiting.hidden = acted === undefined;
    show(
      root,
      passwordsIcon(),
      h("h1", { textContent: repair ? t("setup_reconnect") : t("setup_set_up") }),
      repair ? h("p", { class: "lead", textContent: t("setup_repair_lead") }) : null,
      route,
      waiting,
      repair ? details(status.error) : null,
      // setup is where people get stuck, so the way to say so is right there
      reportProblem(),
    );
    if (explainFirst) backSteps.set(root, showExplainer);
  }

  if (explainFirst) showExplainer();
  else showRoutes();

  poll(root, async () => {
    const answer = await send({ type: "get-status" }).catch(() => undefined);
    if (!answer) return false;
    const latest = appleAccount(answer);
    if (!connected(latest) && latest.state !== "unavailable") return false;
    await showStep(root, latest, options);
    return true;
  });
}

/**
 * Set up, but macOS kills Apple's helper as this browser starts it: only browsers Apple allows may
 * (the helper's launch constraints). Nothing on our side can change that, so say so plainly.
 */
async function showBlocked(root: HTMLElement, status: AccountStatus, options: SetupOptions) {
  if (os === "windows") return showHelperMissing(root, status, options);
  // Forks often present themselves as Chrome (Ardia does), and Chrome itself is one Apple allows, so
  // a blocked "Google Chrome" or "Chromium" is some other browser
  const name = await browserName();
  const named = name && !/^(google chrome|chromium)$/i.test(name) ? name : undefined;
  show(
    root,
    passwordsIcon(),
    h("h1", {
      textContent: named ? t("setup_blocked_title", { browser: named }) : t("setup_blocked_title_unnamed"),
    }),
    h("p", {
      class: "lead",
      textContent: named ? t("setup_blocked_lead", { browser: named }) : t("setup_blocked_lead_unnamed"),
    }),
    h("p", { class: "note" }, named ? t("setup_blocked_note", { browser: named }) : t("setup_blocked_note_unnamed")),
    retryRoute(
      root,
      status,
      options,
      named ? t("setup_still_blocked", { browser: named }) : t("setup_still_blocked_unnamed"),
    ),
    details(status.error),
    reportProblem(),
  );
}

/**
 * Windows doesn't block browsers. Set up, but the helper quits as it starts: iCloud for Windows was
 * removed, or its helper alias was turned off.
 */
function showHelperMissing(root: HTMLElement, status: AccountStatus, options: SetupOptions) {
  show(
    root,
    passwordsIcon(),
    h("h1", { textContent: t("setup_helper_didnt_start") }),
    h("p", { class: "lead", textContent: t("setup_helper_didnt_start_lead") }),
    h("p", { class: "note" }, ...tNodes("setup_need_icloud", { link: storeLink(t("setup_get_icloud")) })),
    retryRoute(root, status, options, t("setup_still_no_answer")),
    details(status.error),
    reportProblem(),
  );
}

/** Set up, and the helper is slow to start: says so at once, then shows how it went. */
function showConnecting(root: HTMLElement, options: SetupOptions) {
  const waiting = h("p", { class: "lead", attrs: { role: "status" }, textContent: t("sb_connecting") });
  show(root, passwordsIcon(), waiting);
  void send({ type: "retry-connection" })
    .catch(() => undefined)
    .then((answer) => {
      if (!waiting.isConnected) return;
      const unreachable: AccountStatus = { state: "offline", error: t("error_helper_timeout") };
      return showStep(root, answer ? appleAccount(answer) : unreachable, options);
    });
}

/** Set up, but the helper didn't answer for some other reason (it usually does next time). */
function showUnreachable(root: HTMLElement, status: AccountStatus, options: SetupOptions) {
  show(
    root,
    passwordsIcon(),
    h("h1", { textContent: t("setup_couldnt_reach") }),
    h("p", { class: "lead", textContent: t("setup_didnt_answer", { computer: computerName(os) }) }),
    retryRoute(root, status, options, t("setup_still_no_answer")),
    details(status.error),
    reportProblem(),
  );
}

/**
 * "Try Again", which tries the helper once more. Whatever it finds that's different (connected,
 * blocked, or no answer) gets its own screen; the same again says `same` under the button.
 */
function retryRoute(root: HTMLElement, status: AccountStatus, options: SetupOptions, same: string) {
  const button = h("button", { class: "button primary", type: "button", textContent: t("try_again") });
  const outcome = h("p", { class: "note", attrs: { role: "status" } });
  outcome.hidden = true;
  button.addEventListener("click", async () => {
    button.disabled = true;
    button.textContent = t("setup_trying");
    const answer = await send({ type: "retry-connection" }).catch(() => undefined);
    const latest = answer && appleAccount(answer);
    if (latest && stepOf(latest) !== stepOf(status)) return showStep(root, latest, options);
    button.disabled = false;
    button.textContent = t("try_again");
    outcome.textContent = same;
    outcome.hidden = false;
  });
  return h("div", { class: "route" }, button, outcome);
}

/** The raw error, for a bug report; kept out of the way. */
function details(error: string | undefined) {
  return error ? h("details", { class: "details" }, h("summary", { textContent: t("details") }), error) : null;
}

/**
 * Opens the companion app through its link. Chromium browsers ignore a link no app handles;
 * Firefox would show an error page in its place, so there it opens in a hidden frame.
 */
/** Opens the app through its link; Firefox needs a frame for links to other apps. */
export function openCompanionLink(event: Event) {
  if (!import.meta.env.FIREFOX) return;
  event.preventDefault();
  const href = (event.currentTarget as HTMLAnchorElement | null)?.href || COMPANION_CONNECT_URL;
  const frame = h("iframe", { src: href, hidden: true });
  document.body.append(frame);
  setTimeout(() => frame.remove(), 5_000);
}

function appRoute(act: (route: Route) => void, switchTo: (route: Route) => void): Node[] {
  const download = h("a", {
    class: "button primary",
    href: COMPANION_DOWNLOAD_URL,
    target: "_blank",
    rel: "noopener",
    textContent: t("download_mac_app"),
  });
  download.addEventListener("click", () => act("app"));
  // someone adding another browser may have the app already; it connects the browser that opens it
  const open = h("a", { href: COMPANION_CONNECT_URL, textContent: t("open_better_passwords") });
  open.addEventListener("click", (event) => {
    openCompanionLink(event);
    act("app");
  });
  const other = h("button", { class: "link", type: "button", textContent: t("setup_rather_not_install") });
  other.addEventListener("click", () => switchTo("terminal"));
  return [
    download,
    h("p", { class: "note", textContent: t("setup_app_note") }),
    h("p", { class: "note" }, ...tNodes("setup_already_have", { link: open })),
    other,
  ];
}

/**
 * Makes `button` copy `text`, then say `copied`. Returns the text as a box to select by hand,
 * shown only if copying fails.
 */
function copyOnClick(button: HTMLButtonElement, text: string, copied: string, onClick?: () => void): HTMLElement {
  const command = h("code", { class: "command", textContent: text });
  command.hidden = true;
  button.addEventListener("click", async () => {
    onClick?.();
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = copied;
    } catch {
      command.hidden = false;
      getSelection()?.selectAllChildren(command);
    }
  });
  return command;
}

function terminalRoute(act: (route: Route) => void, switchTo: (route: Route) => void): Node[] {
  const copy = h("button", { class: "button primary", type: "button", textContent: t("setup_copy_terminal") });
  const command = copyOnClick(copy, SETUP_COMMAND, t("copied"), () => act("terminal"));
  // the same script with --dry-run, for anyone who wants to see what it writes before it does
  const preview = h("button", { class: "link", type: "button", textContent: t("setup_preview") });
  const previewCommand = copyOnClick(preview, SETUP_PREVIEW_COMMAND, t("setup_preview_copied"));
  const other = h("button", { class: "link", type: "button", textContent: t("setup_use_app") });
  other.addEventListener("click", () => switchTo("app"));
  return [
    copy,
    command,
    h("p", { class: "note", textContent: t("setup_paste_terminal") }),
    preview,
    previewCommand,
    h(
      "p",
      { class: "links" },
      other,
      h("a", {
        href: `${REPO_URL}/blob/main/scripts/setup-mac.sh`,
        target: "_blank",
        rel: "noopener",
        textContent: t("setup_read_script"),
      }),
    ),
  ];
}

/** The setup on Windows: iCloud for Windows, then one PowerShell command. */
function windowsRoute(act: (route: Route) => void): Node[] {
  const copy = h("button", { class: "button primary", type: "button", textContent: t("setup_copy_powershell") });
  const command = copyOnClick(copy, WINDOWS_SETUP_COMMAND, t("copied"), () => act("terminal"));
  return [
    h("p", { class: "note" }, ...tNodes("setup_windows_needs", { link: storeLink(t("setup_icloud_for_windows")) })),
    copy,
    command,
    h("p", { class: "note", textContent: t("setup_paste_powershell") }),
    h(
      "p",
      { class: "links" },
      h("a", {
        href: `${REPO_URL}/blob/main/scripts/setup-windows.ps1`,
        target: "_blank",
        rel: "noopener",
        textContent: t("setup_read_script"),
      }),
    ),
  ];
}

function storeLink(text: string) {
  return h("a", { href: ICLOUD_FOR_WINDOWS_URL, target: "_blank", rel: "noopener", textContent: text });
}

/**
 * Connected: unlocking is next, and starts only when asked (it brings up macOS's code window). On
 * the setup page, Touch ID through the companion app finishes it right there; the code is typed in
 * the popup, which macOS's window, centred on the screen, doesn't cover.
 */
async function showConnected(root: HTMLElement, options: SetupOptions) {
  void send({ type: "setup-seen" }).catch(() => {});
  forgetRoute();
  const account = appleAccount(await send({ type: "get-status" }).catch(() => undefined));
  const touchId =
    options.done !== undefined &&
    "unlock" in account &&
    account.unlock.kind === "pairing-code" &&
    account.unlock.touchId === true;

  // connected before, it unlocks without asking first
  const quiet = "unlock" in account && account.unlock.kind === "pairing-code" && account.unlock.quiet === true;
  // what macOS will ask for, if the app says
  const by =
    touchId && !quiet && "unlock" in account && account.unlock.kind === "pairing-code" ? account.unlock.by : undefined;
  const unlockLabel = unlockWith(by, t("unlock"));
  const following = by === "touch-id" ? t("setup_next_touch_id") : by ? t("setup_next_mac_password") : t("confirm_you");

  const next = h("button", {
    class: "button primary",
    type: "button",
    textContent: touchId ? unlockLabel : options.next.label,
  });
  const problem = h("p", { class: "error", attrs: { role: "alert" } });
  problem.hidden = true;
  let typeInstead = !touchId;
  next.addEventListener("click", async () => {
    if (typeInstead) return options.next.run(next);
    next.disabled = true;
    next.textContent = t("confirm_you_wait");
    problem.hidden = true;
    try {
      await send({ type: "unlock-with-touch-id" });
      showDone(root, options);
    } catch (e) {
      // cancelled or failed: the code is on screen anyway, to type in the popup
      typeInstead = true;
      next.disabled = false;
      next.textContent = t("setup_type_code");
      problem.textContent = e instanceof Error && e.message ? e.message : t("setup_unlock_failed");
      problem.hidden = false;
    }
  });

  show(
    root,
    h("div", { class: "badge" }, icon(CHECK)),
    h("h1", { textContent: t("setup_connected") }),
    !(touchId && quiet) &&
      h("p", {
        class: "lead",
        textContent: touchId ? following : t("setup_next_code", { computer: computerName(os) }),
      }),
    h("div", { class: "route" }, next, problem, h("p", { class: "note", textContent: t("setup_once_per_browser") })),
  );

  if (!options.done) return;
  poll(root, async () => {
    const latest = await send({ type: "get-status" }).catch(() => undefined);
    if (!latest || appleAccount(latest).state !== "unlocked") return false;
    showDone(root, options);
    return true;
  });
}

function showDone(root: HTMLElement, options: SetupOptions) {
  forgetRoute();
  if (options.done) return options.done();
  show(
    root,
    h("div", { class: "badge" }, icon(CHECK)),
    h("h1", { textContent: t("setup_all_set") }),
    h("p", { class: "lead", textContent: t("setup_all_set_lead") }),
  );
}

function show(root: HTMLElement, ...children: (Node | false | null)[]) {
  // a new screen has nothing to go back to unless it says so (after this call)
  backSteps.delete(root);
  root.replaceChildren(...children.filter((child): child is Node => Boolean(child)));
}

/** Whether the user started connecting Apple Passwords (the popup closes while they do it). */
export function appleSetupStarted(): boolean {
  return savedRoute() !== undefined;
}

function savedRoute(): Route | undefined {
  try {
    const route = localStorage.getItem(ROUTE_KEY);
    return route === "app" || route === "terminal" ? route : undefined;
  } catch {
    return undefined;
  }
}

function forgetRoute() {
  try {
    localStorage.removeItem(ROUTE_KEY);
  } catch {
    // nothing remembered then
  }
}
