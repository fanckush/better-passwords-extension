import type { ScriptPublicPath } from "wxt/utils/inject-script";
import { APPLE_PROVIDER, appleDefaultSettings } from "@/src/accounts/apple/account.ts";
import { createAppleAccount } from "@/src/accounts/apple/index.ts";
import {
  BITWARDEN_PROVIDER,
  BitwardenAccount,
  createBitwardenAccount,
  type TouchIdKeeper,
} from "@/src/accounts/bitwarden/index.ts";
import { localizeBitwarden } from "@/src/accounts/bitwarden/words.ts";
import { type ProviderId, provider } from "@/src/accounts/providers.ts";
import {
  Accounts,
  type AccountsStore,
  type Entry,
  parseRef,
  type StoredAccount,
  siteUrl,
} from "@/src/accounts/registry.ts";
import { SAVE_KINDS, SAVE_TO_SETTING } from "@/src/accounts/save-to.ts";
import { createStrongboxLink, strongboxEntry, syncStrongboxAccounts } from "@/src/accounts/strongbox/index.ts";
import { type Account, type AccountSettings, type AccountState, NO_TAB, type Tab } from "@/src/accounts/types.ts";
import { HME_CONSENT_PORT, hasHideMyEmailConsent } from "@/src/aliases/icloud/consent.ts";
import { ICloudAliases } from "@/src/aliases/icloud/provider.ts";
import type { FieldKind } from "@/src/autofill/fields.ts";
import { type Caller, callerOf, mayAsk } from "@/src/background/access.ts";
import { BankConnections } from "@/src/background/bank-connections.ts";
import { CodeSetups, type CodeSetupsState } from "@/src/background/code-setups.ts";
import { injectContentScripts, manifestMatches, registerContentScripts } from "@/src/background/content-scripts.ts";
import { hostPattern, InsecureHosts } from "@/src/background/insecure-hosts.ts";
import { LastUsed } from "@/src/background/last-used.ts";
import { MenuNonces } from "@/src/background/menu-nonces.ts";
import { CANT_UNLOCK, MenuOffers, unlockable } from "@/src/background/menu-offers.ts";
import { TabMemory } from "@/src/background/tab-memory.ts";
import { addInsecurePageHint } from "@/src/background/toolbar-hint.ts";
import { applyBrowserPasswordsOff, browserPasswordsOff } from "@/src/browser-passwords.ts";
import { CLEAR_CLIPBOARD_ALARM, CLEAR_CLIPBOARD_MS, clearClipboard } from "@/src/clipboard.ts";
import type { PageSetups } from "@/src/codes/read-page.ts";
import { Companion } from "@/src/companion.ts";
import { fillCredentials } from "@/src/fill.ts";
import { t } from "@/src/i18n.ts";
import {
  type AutofillStatus,
  BANK_CONNECTION_NOW,
  type BitwardenSignInStep,
  type ContentMessage,
  DEFAULT_SETTINGS,
  type Envelope,
  type FromMenuOrPopup,
  LEGACY_ACCOUNT_SETTINGS,
  type MenuHostEvent,
  type MenuHostOp,
  type MenuMessage,
  type NewPasswordContext,
  type NewPasswordResult,
  POPUP_PORT,
  type ReportOpening,
  type Request,
  type Settings,
  type SignInFor,
  type SignInState,
  type Status,
} from "@/src/messages.ts";
import { PasskeyCards } from "@/src/passkeys/cards.ts";
import { PasskeyRequests } from "@/src/passkeys/requests.ts";
import { usePasskeyScripts } from "@/src/passkeys/scripts.ts";
import type { Suggestion } from "@/src/passwords/generate.ts";
import { platform } from "@/src/platform.ts";
import { reportConsent } from "@/src/report/consent.ts";
import { type StoredEvents, TabEvents } from "@/src/report/events.ts";
import { didNothing, fillOf, hiddenReasonIn, LastFills, resultOf, type StoredFills } from "@/src/report/last-fill.ts";
import { previewFrames, REPORT_FRAME_SCRIPT, type ReportDeps, sendReport } from "@/src/report/send.ts";
import { type SentReport, SentReports } from "@/src/report/sent.ts";
import { SessionEnds, type SessionLog } from "@/src/report/session-ends.ts";
import type { HiddenReason, ReportedFrame, SessionEndReason } from "@/src/report/types.ts";
import { isSameSiteFrame } from "@/src/same-site-frame.ts";
import { Saving } from "@/src/saving/plan.ts";
import { SaveCards } from "@/src/saving/save-cards.ts";
import { toolbarAction } from "@/src/toolbar.ts";
import { PendingUpdate } from "@/src/updates.ts";
import {
  allowableHost,
  covers,
  directFrameOrigin,
  fillableUrl,
  frameOriginToFill,
  isInsecure,
} from "@/src/url-policy.ts";
import { readWindowsCode } from "@/src/windows-code-reader.ts";

const KEEP_ALIVE = "keep-alive";
/** Reads the authenticator setups a frame shows (entrypoints/code-setups.ts). */
const CODE_SETUPS_SCRIPT = "/code-setups.js" as ScriptPublicPath;
/** Looks daily at whether the icloud.com sign-in is due a renewal (see ICloudAliases.renewIfDue). */
const RENEW_ICLOUD = "renew-icloud";

/** Apple Passwords' account, which every install starts with (see Accounts). */
const APPLE_ACCOUNT = "apple";

/**
 * A Bitwarden account's options until the user changes them. It gives out passwords without
 * asking once unlocked, so it locks with the computer. Touch ID is turned on in the popup, while
 * unlocked: it needs the account's key.
 */
const BITWARDEN_DEFAULTS: AccountSettings = {
  lockOnScreenLock: true,
  touchId: false,
  lockAfterMinutes: 0,
  passkeys: true,
};

/**
 * Tabs whose sign-in is in a frame on another host of the page's site (see isSameSiteFrame), with
 * the frame's address, from when the frame last asked until the page's own fields do. Those tabs are
 * filled for the frame: it's the frame that gets the password, and the frame's host it's saved for.
 */
const signInFrames = new Map<number, URL>();
/**
 * What says nothing about which frame the user fills: icons on its fields (the menu they open does), and
 * the notes for a report, which may come once the user is elsewhere on the page.
 */
const SAYS_NO_FRAME: ReadonlySet<Request["type"]> = new Set(["menu-icons", "menu-not-opened", "fill-settled"]);

export default defineBackground(() => {
  // Firefox stops the background after 30 s without an event or a call, and what it holds in memory
  // goes with it (unlocked accounts, open menus); a call now and then keeps it, as Manifest V2 did
  if (import.meta.env.FIREFOX) setInterval(() => void browser.runtime.getPlatformInfo().catch(() => {}), 20_000);
  localizeBitwarden();
  // the companion app is Mac only; elsewhere it's never asked, nor offered
  const companion = new Companion(undefined, undefined, async () => (await platform()) === "mac");
  /** What a Bitwarden account asks the companion app for Touch ID. */
  const touchIdKeeper: TouchIdKeeper = {
    ready: async () => (await companion.unlockKeysState()) === "ready",
    check: () => companion.userCheck(),
    keep: (account, key, macPassword) => companion.keepUnlockKey(account, key, macPassword),
    read: (account) => companion.unlockKey(account),
    forget: (account) => companion.forgetUnlockKey(account),
  };

  /** Each provider's adapter, wired into the browser (src/accounts/providers.ts lists them). */
  const strongbox = createStrongboxLink();
  const adapters: Record<ProviderId, (id: string) => Entry | undefined> = {
    apple: (id) => ({
      account: createAppleAccount(id, companion),
      defaults: async () => appleDefaultSettings(await platform()),
    }),
    bitwarden: (id) => {
      const account = createBitwardenAccount(
        id,
        async () => (await accounts.settings(id)).lockAfterMinutes,
        touchIdKeeper,
      );
      // only reads storage: a new worker finds an unlocked vault unlocked still
      void account.connect().catch(() => {});
      return { account, defaults: async () => BITWARDEN_DEFAULTS };
    },
    // one account per database, which come and go as Strongbox lists them (syncStrongboxAccounts)
    strongbox: (id) => strongboxEntry(id, strongbox),
  };

  /** Makes the account a stored entry names (undefined for a provider this version doesn't know). */
  function accountEntry({ id, provider: name }: Pick<StoredAccount, "id" | "provider">): Entry | undefined {
    const known = provider(name);
    return known && adapters[known.id](id);
  }

  const accounts = new Accounts([], accountsStore(), {
    create: accountEntry,
    initial: [{ id: APPLE_ACCOUNT, provider: APPLE_PROVIDER }],
  });
  // Strongbox's databases as accounts, kept in step with what Strongbox lists, one sync at a time
  let strongboxSync = Promise.resolve();
  const syncStrongbox = () => {
    strongboxSync = strongboxSync.then(() => syncStrongboxAccounts(accounts, strongbox)).catch(() => {});
    return strongboxSync;
  };
  strongbox.onChange(() => void syncStrongbox());
  void accounts.ready.then(() => strongbox.refresh(true));
  // where saves go (see plan.ts): the default account per kind of item is the user's pick
  const saving = new Saving(
    accounts,
    async (kind) => (await getSettings())[SAVE_TO_SETTING[kind]] || undefined,
    // an account whose passkeys the user turned off takes no new ones
    async (account, kind) => kind !== "passkey" || (await accounts.settings(account.id)).passkeys,
  );
  // moves options kept from before accounts existed to the account now, before anything changes them
  void accounts.views().catch(() => {});

  // An open native port keeps the worker alive in Chrome 105+; the alarm is a fallback that
  // wakes it if the browser suspends it anyway. Nothing to do on wake: state lives in memory.
  accounts.onChange(() => {
    if (accounts.anyUnlocked) void browser.alarms.create(KEEP_ALIVE, { periodInMinutes: 0.5 });
    else if (!accounts.busy) void browser.alarms.clear(KEEP_ALIVE);
  });
  // also when accounts the extension unlocks lock for sitting unused (see AccountSettings.lockAfterMinutes)
  browser.alarms.onAlarm.addListener(({ name }) => {
    if (name === CLEAR_CLIPBOARD_ALARM) return void clearClipboard().catch(() => {});
    if (name === RENEW_ICLOUD) return void aliases.renewIfDue().catch(() => {});
    for (const account of accounts.unlocked) void account.lockIfIdle?.().catch(() => {});
  });

  /** A username or password was just copied: clear it in a while (a newer copy starts over). */
  function clearClipboardLater() {
    void browser.alarms.create(CLEAR_CLIPBOARD_ALARM, { when: Date.now() + CLEAR_CLIPBOARD_MS });
  }

  // An account unlocked or locked. Locking forgets every generated and sent password, like the
  // session key. Open menus asked before an unlock (or a lock) elsewhere, e.g. the code typed into
  // the popup: tell them, so they show what they would now.
  const unlockedAccounts = new Set<string>();
  // Why sessions ended, for a report about unlocking too often (docs/reports.md)
  const SESSION_LOG = "sessionLog";
  const STARTED = "startedBefore";
  const sessionEnds = new SessionEnds(
    {
      load: async () => (await browser.storage.local.get(SESSION_LOG))[SESSION_LOG] as SessionLog | undefined,
      save: (log) => browser.storage.local.set({ [SESSION_LOG]: log }),
    },
    // (the session's storage goes with the browser, and with an update)
    browser.storage.session.get(STARTED).then(async ({ [STARTED]: before }) => {
      await browser.storage.session.set({ [STARTED]: true });
      return { version: browser.runtime.getManifest().version, sameBrowserSession: before === true };
    }),
  );
  /** Locks the account named, or all that the extension locks itself, and notes why. */
  function lockFor(why: SessionEndReason, id?: string) {
    for (const account of id === undefined ? accounts.unlocked : [accounts.get(id)])
      sessionEnds.locking(account.id, why);
    if (id !== undefined && (why === "user" || why === "screen-lock")) accounts.get(id).stayLocked?.();
    accounts.lock(id);
  }
  accounts.onChange((account, { state }) => {
    // only an account that was unlocked locking counts: one that is still locked (or not set up)
    // reports its state again on every attempt to reach it, which mustn't wipe the passwords
    // another account just generated
    if ((state === "unlocked") === unlockedAccounts.has(account.id)) return;
    if (state === "unlocked") {
      unlockedAccounts.add(account.id);
      void sessionEnds.unlocked(account.id, account.provider as ProviderId).catch(() => {});
    } else {
      unlockedAccounts.delete(account.id);
      // Apple's helper closed the connection, or kept it and forgot us; the others lock on their own
      const pairing = account.unlock.kind === "pairing-code";
      const why = pairing ? (state === "offline" ? "helper-quit" : "helper-locked") : "itself";
      void sessionEnds.locked(account.id, why).catch(() => {});
      memory.forgetAll();
      void codeSetups.locked(account.id);
    }
    tellMenus({ type: "accounts-changed", unlocked: accounts.anyUnlocked });
  });

  // A new verification code (one that just arrived by SMS, say): open menus and the popup list again
  accounts.onOneTimeCodesChanged(() => tellMenus({ type: "one-time-codes-changed" }));
  accounts.onLoginsChanged(() => tellMenus({ type: "logins-changed" }));
  accounts.onCardsChanged(() => tellMenus({ type: "cards-changed" }));

  // Remembered while this browser can't reach an account, so the first connection after setup is
  // announced once (by the popup or the setup page), even if the popup closed in between.
  const SETUP_PENDING = "setupPending";
  // Only Apple's (set up on the computer, by its helper) counts: one signed in to (Bitwarden) or
  // added from the setup page (Strongbox) has no setup to announce.
  accounts.onChange((account, { state }) => {
    if (account.unlock.kind !== "pairing-code") return;
    if (state === "needs-setup") void browser.storage.local.set({ [SETUP_PENDING]: true });
    else if (state === "unlocked") void browser.storage.local.remove(SETUP_PENDING);
  });

  // An account that can't be used in this browser (for Apple, macOS blocks its helper here) marks
  // the toolbar button; the popup explains
  const action = toolbarAction();
  let unavailable = false;
  // a page the user reported is fixed in this version, which the popup hasn't said yet
  let fixedNews = false;
  let badge = "";
  const showBadge = () => {
    const text = unavailable ? "!" : fixedNews ? "✓" : "";
    if (text === badge) return;
    badge = text;
    void action?.setBadgeText({ text });
    if (text) void action?.setBadgeBackgroundColor({ color: unavailable ? "#e8a33d" : "#30a14e" });
  };
  accounts.onChange(() => {
    unavailable = accounts.all.some(({ status }) => status.state === "unavailable");
    showBadge();
  });

  // The reports sent from here, to say when an update fixes one (docs/reports.md)
  const SENT_REPORTS = "sentReports";
  const sentReports = new SentReports({
    load: async () => (await browser.storage.local.get(SENT_REPORTS))[SENT_REPORTS] as SentReport[] | undefined,
    save: (sent) => browser.storage.local.set({ [SENT_REPORTS]: sent }),
  });
  void sentReports
    .news()
    .then((news) => {
      fixedNews = news;
      showBadge();
    })
    .catch(() => {});

  // A fresh install that can't reach an account yet opens the setup page (where the user picks a
  // password manager), so nobody has to find the toolbar button first; so does one that can't be
  // used here, which explains it. A computer that is set up already (a reinstall) sees nothing.
  browser.runtime.onInstalled.addListener(async ({ reason }) => {
    if (reason !== "install") return;
    await accounts.connect(["offline", "needs-setup"]);
    if (!accounts.all.every(unlockable)) await openSetupPage();
  });

  function openSetupPage(step: "" | "#browser-passwords" = "") {
    return browser.tabs.create({ url: browser.runtime.getURL(`/setup.html${step}`) });
  }

  // A downloaded version installs when that loses nothing: right away while locked, else once the
  // session ends, or when the user asks in the popup. One waiting a day takes the user's next break
  // (Firefox on macOS reports no screen lock, so an hour away counts too).
  const updates = new PendingUpdate({
    busy: () => accounts.busy,
    restart: () => browser.runtime.reload(),
  });
  browser.runtime.onUpdateAvailable.addListener(({ version }) => updates.available(version));
  accounts.onChange(() => updates.applyIfHarmless());
  browser.idle.setDetectionInterval(60 * 60);

  browser.idle.onStateChanged.addListener(async (state) => {
    if (state === "active") return;
    // this event may be what started the worker: the accounts to lock aren't there yet
    await accounts.ready;
    if (updates.overdue) return lockFor("update");
    if (state !== "locked") return;
    for (const account of accounts.all) {
      if (account.locksOnItsOwn) continue;
      if ((await accounts.settings(account.id)).lockOnScreenLock) lockFor("screen-lock", account.id);
    }
  });

  // Chromium leaves open tabs without the content script after an update; Firefox injects it itself.
  // The old copy notices the new one and gets out of the way (WXT's ContentScriptContext).
  // Chromium: the toolbar icon points to the popup on local http sign-in pages (docs/local-http.md)
  if (!import.meta.env.FIREFOX) {
    browser.runtime.onInstalled.addListener(() => void addInsecurePageHint().catch(() => {}));
  }

  browser.runtime.onInstalled.addListener(async ({ reason }) => {
    if (reason !== "update" || import.meta.env.FIREFOX) return;
    await insecureHosts.ready;
    await injectContentScripts([...manifestMatches(), ...insecureHosts.patterns()]);
  });

  // Local http hosts the user allowed filling on, from the popup (docs/local-http.md)
  const insecureHosts = new InsecureHosts({
    load: async () => {
      const { insecureHosts: stored } = await browser.storage.local.get("insecureHosts");
      return Array.isArray(stored) ? stored.filter((host): host is string => typeof host === "string") : [];
    },
    save: (hosts) => browser.storage.local.set({ insecureHosts: hosts }),
    granted: (pattern) => browser.permissions.contains({ origins: [pattern] }).catch(() => false),
    removePermission: async (pattern) => {
      await browser.permissions.remove({ origins: [pattern] }).catch(() => {});
    },
    // a self-hosted Bitwarden server on the host was granted the same permission when signing in
    neededElsewhere: async (host) => {
      for (const account of accounts.all) {
        if (!(account instanceof BitwardenAccount)) continue;
        const server = await account.server().catch(() => undefined);
        if (server && typeof server === "object" && hostnameOf(server.url) === host) return true;
      }
      return false;
    },
    register: (hosts) => registerContentScripts(hosts.map(hostPattern)),
    inject: (host) => injectContentScripts([hostPattern(host)]),
  });
  browser.permissions.onAdded.addListener(({ origins = [] }) => {
    void insecureHosts.permissionsAdded();
    // a site the user just allowed (in the popup or the browser's own menu) gets the content scripts
    // in its open tabs, as it would have had them on load
    const sites = origins.filter((origin) => manifestMatches().some((match) => covers(match, origin)));
    if (sites.length > 0) void injectContentScripts(sites).catch(() => {});
  });
  browser.permissions.onRemoved.addListener(() => void insecureHosts.permissionsRemoved());
  // "privacy" is asked for only to turn the browser's own password manager off: done here too, as the
  // popup that asked may have closed under the browser's prompt
  browser.permissions.onAdded.addListener(({ permissions = [] }) => {
    if ((permissions as string[]).includes("privacy")) {
      void applyBrowserPasswordsOff().then(syncBrowserPasswords);
    }
  });
  browser.permissions.onRemoved.addListener(({ permissions = [] }) => {
    if ((permissions as string[]).includes("privacy")) void syncBrowserPasswords();
  });
  void syncBrowserPasswords();

  // For trying the update flow in a local build: WXT_SIMULATE_UPDATE=9.9.9 announces that version
  // on the first unlock, once per profile; "installing" it restarts the extension as it is.
  const simulated = import.meta.env.WXT_SIMULATE_UPDATE as string | undefined;
  if (simulated) {
    accounts.onChange(async (_, { state }) => {
      if (state !== "unlocked" || updates.version) return;
      if ((await browser.storage.local.get("simulatedUpdate")).simulatedUpdate) return;
      await browser.storage.local.set({ simulatedUpdate: true });
      updates.available(simulated);
    });
  }

  const status = async (): Promise<Status> => {
    const views = await accounts.views();
    // asked by views() just now: Strongbox's databases that could be added here
    const notAdded = strongbox.linked
      ? strongbox.databases.filter((db) => !strongbox.added.includes(db.uuid)).length
      : 0;
    return { accounts: views, ...(notAdded > 0 ? { strongboxNotAdded: notAdded } : {}) };
  };

  /** Status plus the companion app's, and what the popup should say about setup and updates. */
  async function fullStatus(): Promise<Status> {
    const base = await status();
    // before setup, the companion isn't asked
    if (!base.accounts.some(unlockableView)) return base;
    const state = await companion.state();
    const update = await companion.update();
    const check = await companion.userCheck();
    // the keys it keeps are for accounts unlocked with a password (Touch ID instead)
    const passwords = base.accounts.some((a) => a.unlock.kind === "password" && unlockableView(a));
    const unlockKeys = passwords ? await companion.unlockKeysState() : undefined;
    const connected = base.accounts.some(
      (a) => a.unlock.kind === "pairing-code" && (a.state === "locked" || a.state === "unlocking"),
    );
    const justConnected = connected && (await browser.storage.local.get(SETUP_PENDING))[SETUP_PENDING];
    return {
      ...base,
      companion: state,
      ...(check ? { userCheck: check } : {}),
      ...(unlockKeys ? { companionUnlockKeys: unlockKeys } : {}),
      ...(update ? { companionUpdate: update } : {}),
      ...(updates.version ? { extensionUpdate: updates.version } : {}),
      ...(justConnected === true ? { justConnected } : {}),
    };
  }

  function tabOf(caller: Caller, requested?: number): number {
    const tabId = caller.tabId ?? requested;
    if (tabId === undefined) throw new Error("no tab to act on");
    return tabId;
  }

  /** Sends a message to one frame: by default the one whose menu it's for, else the page itself. */
  async function relay(tabId: number, message: ContentMessage, frameId = menuFrame(tabId, message)) {
    const reply = await browser.tabs.sendMessage(tabId, message, { frameId });
    const why = message.type.startsWith("menu-") ? hiddenReasonIn(reply) : undefined;
    if (why) hiddenWhy.set(tabId, why);
    return reply;
  }
  /** Why a tab's menu was last refused a fill, until the fill is noted (see noteFill). */
  const hiddenWhy = new Map<number, HiddenReason>();

  function menuFrame(tabId: number, message: ContentMessage): number {
    const nonce = "nonce" in message ? message.nonce : undefined;
    return nonces.fieldFrame(tabId, nonce);
  }

  // The menus each tab's content scripts may show (see MenuNonces)
  const nonces = new MenuNonces();

  /**
   * Tells every open menu, and the popup. Firefox runs the menu like a content script: it hears
   * only what's sent to its own frame, never a runtime broadcast.
   */
  function tellMenus(message: MenuMessage) {
    void browser.runtime.sendMessage(message).catch(() => {});
    if (!import.meta.env.FIREFOX) return;
    for (const [tabId, frameId] of nonces.menuFrames()) {
      void browser.tabs.sendMessage(tabId, message, { frameId }).catch(() => {});
    }
  }

  /**
   * A frame inside the page asks the page's content script to draw its menu (see HostedMenus): only
   * for a menu issued to that frame. The page's answer comes back; none (no content script in the
   * page yet) has the frame draw the menu itself.
   */
  async function hostMenu(
    caller: Caller & { kind: "content-script" },
    nonce: string,
    op: MenuHostOp,
  ): Promise<boolean | HiddenReason | null> {
    if (!nonces.host(caller.tabId, nonce, caller.frameId)) throw new Error("no such menu");
    const message: ContentMessage = { type: "menu-host", nonce, op };
    const reply = (await browser.tabs.sendMessage(caller.tabId, message, { frameId: 0 }).catch(() => null)) as
      | boolean
      | HiddenReason
      | null
      | undefined;
    return reply ?? null;
  }

  /** The page's content script tells a frame what happened to the menu it draws for it. */
  function hostedMenuEvent(caller: Caller & { kind: "content-script" }, nonce: string, event: MenuHostEvent) {
    const frameId = nonces.hostedFor(caller.tabId, nonce, caller.frameId);
    if (frameId === undefined) return;
    const message: ContentMessage = { type: "menu-host-event", nonce, event };
    void browser.tabs.sendMessage(caller.tabId, message, { frameId }).catch(() => {});
  }

  async function autofillStatus(
    caller: Caller & { kind: "content-script" },
    kind: FieldKind,
    unsure = false,
    signIn = false,
    setup = false,
  ): Promise<AutofillStatus> {
    if (kind === "one-time-code" && setup) await readCodeSetups(caller);
    const { why, ...status } = await offers.forField(caller.tabId, caller.url, kind, unsure, signIn);
    if (status.show === "none") {
      if (why)
        noteOnPage(caller.tabId, (origin) => tabEvents.note(caller.tabId, origin, { what: "menu", kind, result: why }));
      return status;
    }
    const nonce = nonces.issue(caller.tabId, caller.frameId);
    const menu = { nonce, kind, offered: status.show };
    noteOnPage(caller.tabId, (origin) => tabEvents.menuAsked(caller.tabId, origin, menu));
    return { ...status, nonce };
  }

  // The authenticator setups pages show (docs/adding-codes.md), in memory only
  const CODE_SETUPS = "codeSetups";
  const codeSetups = new CodeSetups({
    accounts,
    load: async () => (await browser.storage.session.get(CODE_SETUPS))[CODE_SETUPS] as CodeSetupsState | undefined,
    save: (state) => browser.storage.session.set({ [CODE_SETUPS]: state }),
  });

  /** What these frames of the tab show, read by a script put in them for it. */
  async function pageSetups(tabId: number, frameIds: number[]): Promise<PageSetups[]> {
    if (frameIds.length === 0) return [];
    const results = await browser.scripting.executeScript({
      target: { tabId, frameIds },
      files: [CODE_SETUPS_SCRIPT],
    });
    return results.map((frame) => frame.result as PageSetups | null | undefined).filter((found) => found != null);
  }

  /**
   * Looks for setups in the frame whose code field the user is in: only a frame of the site the
   * tab's fills are for. Another site's could offer its own code for this one's logins.
   */
  async function readCodeSetups({ tabId, frameId, url }: Caller & { kind: "content-script" }) {
    if (!(await getSettings()).oneTimeCodes) return;
    const page = await tabUrl(tabId);
    if (!page || fillableUrl(url)?.origin !== page.origin) return;
    await codeSetups.found(tabId, page, await pageSetups(tabId, [frameId]).catch(() => []));
  }

  /** Puts a code's digits in the field: the menu's, or from the popup the page's. */
  async function fillDigits(tabId: number, nonce: string | undefined, origin: string, code: string): Promise<string> {
    if (nonce !== undefined) {
      const reply = (await relay(tabId, { type: "menu-fill-one-time-code", nonce, origin, code }).catch(
        () => undefined,
      )) as { result: string } | undefined;
      return reply?.result ?? "menu-hidden";
    }
    for (const frameId of await pageFrames(tabId)) {
      const reply = (await relay(tabId, { type: "fill-one-time-code", origin, code }, frameId).catch(
        () => undefined,
      )) as { result: string } | undefined;
      if (reply && reply.result !== "no-fields") return reply.result;
    }
    return "no-fields";
  }

  /** Whether the menu `nonce` is really there to be seen. A hidden or covered one was never chosen from. */
  async function menuVisible(tabId: number, nonce: string): Promise<boolean> {
    return (await relay(tabId, { type: "menu-visible", nonce }).catch(() => false)) === true;
  }

  /** For a request about a setup: its tab and page, once the menu it's from (if any) is known to be seen. */
  async function setupRequest(caller: Caller, request: FromMenuOrPopup) {
    const tabId = tabOf(caller, request.tabId);
    // the menu always says which it is: only the popup may leave it out
    const nonce = caller.kind === "page" && caller.menu ? (request.nonce ?? "") : undefined;
    if (nonce !== undefined && !(await menuVisible(tabId, nonce))) throw new Error(t("menu_hidden_nothing_filled"));
    const url = await tabUrl(tabId);
    if (!url) throw new Error(t("menu_couldnt_fill"));
    return { tabId, url, nonce };
  }

  // What each tab's pages sent, filled and chose, until the page moves on (see TabMemory)
  const memory = new TabMemory({
    saving,
    usernames: (hostname) => accounts.usernames(siteUrl(hostname)),
    cardsOn: async () => (await getSettings()).cards,
    prompt: (tabId) => saveCards.prompt(tabId),
    // the frame that sent it may have gone with its page: then the page that loaded answers
    signInState: (tabId, frameId) => {
      const ask = { type: "sign-in-state" } as const;
      return relay(tabId, ask, frameId).catch(() => relay(tabId, ask, 0)) as Promise<SignInState | undefined>;
    },
    // a page without that password answers nothing, which may come as null
    formUsername: async (tabId, frameId, password) => {
      const answer = await relay(tabId, { type: "generated-username-now", password }, frameId);
      return typeof answer === "string" ? answer : undefined;
    },
    tellSaved: (tabId, frameId, password) =>
      void relay(tabId, { type: "generated-password-saved", password }, frameId).catch(() => {}),
  });
  browser.tabs.onRemoved.addListener((tabId) => {
    memory.tabClosed(tabId);
    nonces.tabClosed(tabId);
    signInFrames.delete(tabId);
    void codeSetups.tabMoved(tabId);
  });
  browser.tabs.onUpdated.addListener((tabId, change) => {
    void memory.tabUpdated(tabId, change);
    if (change.url) {
      signInFrames.delete(tabId);
      void codeSetups.tabMoved(tabId, change.url);
    }
  });

  async function newPasswordContext(tabId: number, nonce: string): Promise<NewPasswordContext> {
    const context = (await relay(tabId, { type: "menu-new-password-context", nonce })) as
      | NewPasswordContext
      | undefined;
    if (!context) throw new Error(t("page_changed"));
    return context;
  }

  /**
   * Fills a generated password right away, like Safari. The password manager is asked to save it
   * when the form is submitted (see saveGenerated); until it has it, the popup keeps it.
   */
  async function fillGenerated(
    tabId: number,
    nonce: string,
    { password, strength }: Suggestion,
    account: string | undefined,
  ): Promise<NewPasswordResult> {
    const context = await newPasswordContext(tabId, nonce);
    if (!context.visible) return "menu-hidden";
    const url = await tabUrl(tabId);
    if (!url) throw new Error(t("menu_couldnt_fill"));
    const fill = { type: "menu-fill-new-password", nonce, origin: url.origin, password, strength } as const;
    const reply = (await relay(tabId, fill).catch(() => undefined)) as { result: NewPasswordResult } | undefined;
    const result = reply?.result ?? "no-fields";
    if (result !== "filled") return result;
    memory.generatedFilled(tabId, {
      hostname: url.hostname,
      password,
      account,
      username: context.username,
      frameId: menuFrame(tabId, fill),
    });
    return result;
  }

  // Email aliases: iCloud's Hide My Email, set up only while the user has it turned on
  const aliases = new ICloudAliases({
    allowed: async () => (await getSettings()).hideMyEmail && (await hasHideMyEmailConsent()),
    withoutICloudPlus,
  });
  // The tab the menu opened to sign in to iCloud, whose sign-in form may show our hint for a while
  const ICLOUD_TAB = "icloudTab";
  const ICLOUD_TAB_MS = 10 * 60_000;
  let openingICloud: Promise<void> = Promise.resolve();
  async function openICloud(): Promise<void> {
    const { id } = await browser.tabs.create({ url: "https://www.icloud.com/" });
    await browser.storage.session.set({ [ICLOUD_TAB]: { id, at: Date.now() } });
  }
  async function isICloudTab(tabId: number): Promise<boolean> {
    // the form may ask before the tab it's in has been noted
    await openingICloud.catch(() => {});
    const opened = (await browser.storage.session.get(ICLOUD_TAB))[ICLOUD_TAB] as
      | { id?: number; at: number }
      | undefined;
    return opened?.id === tabId && Date.now() - opened.at < ICLOUD_TAB_MS;
  }
  async function syncHideMyEmail(on: boolean) {
    const enabled = on && (await hasHideMyEmailConsent());
    await aliases.setEnabled(enabled);
    if (!enabled) await browser.alarms.clear(RENEW_ICLOUD);
    // one already set stays: this runs on every start of the worker, which would put it off each time
    else if (!(await browser.alarms.get(RENEW_ICLOUD))) {
      await browser.alarms.create(RENEW_ICLOUD, { delayInMinutes: 5, periodInMinutes: 24 * 60 });
    }
  }
  void getSettings().then((settings) => syncHideMyEmail(settings.hideMyEmail));

  // The login last filled on each site, listed first (docs/last-used.md)
  const lastUsed = new LastUsed({
    load: async () => (await browser.storage.local.get("lastUsedLogins")).lastUsedLogins,
    save: (entries) => browser.storage.local.set({ lastUsedLogins: entries }),
  });

  // What fields' menus offer (see MenuOffers)
  const offers = new MenuOffers({
    accounts,
    memory,
    lastUsed,
    setups: codeSetups,
    settings: getSettings,
    companion,
    aliases,
    hideMyEmailConsent: hasHideMyEmailConsent,
    tabUrl,
  });

  // A bank's sign-in in a service's frame, such as Plaid's (docs/bank-connections.md)
  const bankConnections = new BankConnections({
    frames: async (tabId) =>
      (await browser.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => location.origin })).map(
        (frame) => ({ frameId: frame.frameId, origin: String(frame.result) }),
      ),
    ask: (tabId, frameId) => browser.tabs.sendMessage(tabId, { type: BANK_CONNECTION_NOW }, { frameId }),
    pageHostname: async (tabId) => hostnameOf((await browser.tabs.get(tabId)).url ?? ""),
    logins: (site) => accounts.searchLogins(site),
    credential: (ref, tabId) => accounts.foundCredential(ref, { tabId }),
    fill: async (tabId, { frameId, origin }, { smallestField }, username, password) => {
      const [injection] = await browser.scripting.executeScript({
        target: { tabId, frameIds: [frameId] },
        func: fillCredentials,
        args: [origin, username, password, null, smallestField ?? 2],
      });
      return String(injection?.result ?? "no-fields");
    },
  });

  // "Report this page" in the popup (docs/reports.md)
  // How each tab's last fill ended, for a report of its page (see last-fill.ts)
  const LAST_FILLS = "lastFills";
  const lastFills = new LastFills({
    load: async () => (await browser.storage.session.get(LAST_FILLS))[LAST_FILLS] as StoredFills | undefined,
    save: (fills) => browser.storage.session.set({ [LAST_FILLS]: fills }),
  });
  // What else we did on each tab's page, for the same (see events.ts)
  const TAB_EVENTS = "tabEvents";
  const tabEvents = new TabEvents({
    load: async () => (await browser.storage.session.get(TAB_EVENTS))[TAB_EVENTS] as StoredEvents | undefined,
    save: (events) => browser.storage.session.set({ [TAB_EVENTS]: events }),
  });
  browser.tabs.onRemoved.addListener((tabId) => {
    hiddenWhy.delete(tabId);
    void lastFills.tabClosed(tabId).catch(() => {});
    void tabEvents.tabClosed(tabId).catch(() => {});
  });

  /** The page a report of the tab would be about, even while its sign-in is in a frame of another host. */
  async function pageOrigin(tabId: number): Promise<string | undefined> {
    const { url } = await browser.tabs.get(tabId);
    return url && URL.canParse(url) ? new URL(url).origin : undefined;
  }

  /** Notes something about the tab's page with `note`, never holding anything up. */
  function noteOnPage(tabId: number, note: (origin: string) => Promise<void>) {
    void pageOrigin(tabId)
      .then((origin) => (origin ? note(origin) : undefined))
      .catch(() => {});
  }

  /** Notes how a request that fills something ended, in the tab it filled. */
  async function noteFill(request: Request, caller: Caller, outcome: { value: unknown } | { error: unknown }) {
    const fill = fillOf(request as { type: string; nonce?: unknown });
    const tabId = caller.tabId ?? (request as { tabId?: unknown }).tabId;
    if (!fill || typeof tabId !== "number") return;
    const result = resultOf(outcome);
    const why = result === "menu-hidden" ? { why: hiddenWhy.get(tabId) ?? "menu-gone" } : {};
    hiddenWhy.delete(tabId);
    const origin = await pageOrigin(tabId).catch(() => undefined);
    if (origin) await lastFills.record(tabId, origin, { ...fill, result, ...why });
  }

  const reports: ReportDeps = {
    address: async (tabId) => (await browser.tabs.get(tabId)).url,
    frames: async (tabId) =>
      (await browser.scripting.executeScript({ target: { tabId, allFrames: true }, files: [REPORT_FRAME_SCRIPT] }))
        .map((frame) => frame.result as ReportedFrame | null | undefined)
        .filter((frame) => frame != null),
    state: async () => {
      const { inlineMenu, minimalMode } = await getSettings();
      return {
        suggestions: inlineMenu ? (minimalMode ? "icon" : "on") : "off",
        unlocked: (await accounts.views()).some((account) => account.state === "unlocked"),
      };
    },
    lastFill: (tabId, address) => lastFills.forReport(tabId, address),
    events: (tabId, address) => tabEvents.forReport(tabId, address),
    sessions: (of) => sessionEnds.forReport(of),
    // (text/plain: no preflight where the user took our access to sites away)
    post: async (url, body, signal) => {
      const headers = { "Content-Type": "text/plain" };
      const response = await fetch(url, { method: "POST", body, signal, credentials: "omit", headers });
      // (arrived all the same, if its answer can't be read)
      return { ok: response.ok, status: response.status, answer: await response.text().catch(() => "") };
    },
  };

  /** Sends a report and remembers it here. True if the popup will be able to say when it's fixed. */
  async function report(ask: Parameters<typeof sendReport>[1]): Promise<boolean> {
    const { url } = await browser.tabs.get(ask.tabId);
    // (not about the page: kept without its site)
    const site = ask.problem === "unlock" ? "" : url && URL.canParse(url) ? new URL(url).hostname : undefined;
    const again = site !== undefined && (await sentReports.hasEnded(site).catch(() => false));
    const id = await sendReport(reports, { ...ask, again });
    if (!id || site === undefined) return false;
    return sentReports.add(id, site).then(
      () => true,
      () => false,
    );
  }

  // Right-clicking a field offers to report it: the click puts the user in it, which the report says
  const REPORT_FIELD = "report-field";
  browser.runtime.onInstalled.addListener(() => {
    void browser.contextMenus
      .removeAll()
      .then(() =>
        browser.contextMenus.create({
          id: REPORT_FIELD,
          title: t("report_field"),
          contexts: ["editable"],
          documentUrlPatterns: ["https://*/*", "http://*/*"],
        }),
      )
      .catch(() => {});
  });
  // (right in the click: Firefox opens the popup only while handling one)
  browser.contextMenus.onClicked.addListener(({ menuItemId }, tab) => {
    if (menuItemId === REPORT_FIELD && tab?.id !== undefined) void askToReport({ tabId: tab.id }).catch(() => {});
  });

  // Hide My Email goes off with what it needs: Firefox's data permissions, or access to icloud.com
  browser.permissions.onRemoved.addListener(() => {
    void hasHideMyEmailConsent().then(async (allowed) => {
      if (!allowed && (await getSettings()).hideMyEmail) return saveSettings({ hideMyEmail: false });
    });
  });
  if (import.meta.env.FIREFOX) {
    // The data permissions are only for Hide My Email, so allowing them turns it on: from our popup
    // (which Firefox may close as its prompt opens, before it hears the answer) or about:addons.
    // Not any other permission: a site allowed, or the clipboard, leaves it as the user set it.
    browser.permissions.onAdded.addListener((added) => {
      if (!(added as { data_collection?: string[] }).data_collection?.length) return;
      void hasHideMyEmailConsent().then(async (allowed) => {
        if (!allowed) return;
        await saveSettings({ hideMyEmail: true });
        if (consentAsk) tellConsentMenu(consentAsk);
      });
    });
  }
  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== HME_CONSENT_PORT || port.sender?.url?.split("?")[0] !== browser.runtime.getURL("/popup.html")) {
      return;
    }
    const ask = consentAsk;
    // closed: allowed, declined or dismissed, the menu shows what it now can
    port.onDisconnect.addListener(() => {
      if (!ask) return;
      if (consentAsk === ask) consentAsk = undefined;
      tellConsentMenu(ask);
    });
  });

  /**
   * The inline menu that asked to turn Hide My Email on, while the popup asks for the
   * permissions (a page's frame can't ask itself). Kept a minute for the popup to pick up.
   */
  let consentAsk: { tabId: number; frameId: number; at: number } | undefined;
  const CONSENT_ASK_MS = 60_000;

  function tellConsentMenu({ tabId, frameId }: { tabId: number; frameId: number }) {
    const message: MenuMessage = { type: "hide-my-email-changed" };
    // the menu runs like a content script in Firefox, so it hears only messages sent to its tab
    void browser.tabs.sendMessage(tabId, message, { frameId }).catch(() => {});
  }

  // The save card on the page (see SaveCards); "Never for This Site" is kept for logins and cards
  // apart: a shop the user never saves cards on may still have a login worth saving)
  const NEVER_SAVE = { login: "neverSaveSites", card: "neverSaveCardSites", passkey: "neverSavePasskeySites" } as const;
  const neverSites = async (kind: keyof typeof NEVER_SAVE) =>
    ((await browser.storage.local.get(NEVER_SAVE[kind]))[NEVER_SAVE[kind]] as string[] | undefined) ?? [];
  const saveCards = new SaveCards({
    tell: (tabId, message) => relay(tabId, message, 0),
    loaded: async (tabId) => (await browser.tabs.get(tabId)).status === "complete",
    unlock: (account) => askToUnlock(account, false, false, true),
    onAccountsChanged: (listener) => accounts.onChange(listener),
    neverSites: {
      get: neverSites,
      add: async (kind, hostname) => {
        const sites = [...new Set([...(await neverSites(kind)), hostname])];
        await browser.storage.local.set({ [NEVER_SAVE[kind]]: sites });
      },
    },
  });

  // Passkeys (docs/passkeys.md): the card on the page, and the requests pages make
  const passkeyCards = new PasskeyCards({
    tell: (tabId, message) => relay(tabId, message, 0),
    loaded: async (tabId) => (await browser.tabs.get(tabId)).status === "complete",
    unlock: (account) => askToUnlock(account, false, false, true),
    onAccountsChanged: (listener) => {
      const stops = [accounts.onChange(listener), accounts.onPasskeysChanged(listener)];
      return () => {
        for (const stop of stops) stop();
      };
    },
  });
  const passkeys = new PasskeyRequests({
    accounts,
    saving,
    savePrompt: (tabId, signal) => saveCards.prompt(tabId, signal),
    cards: passkeyCards,
    reply: (tabId, frameId, id, reply) =>
      void browser.tabs
        .sendMessage(tabId, { type: "passkey-reply", id, reply } satisfies ContentMessage, { frameId })
        .catch(() => {}),
    verifyUser,
    neverSave: async (hostname) => (await neverSites("passkey")).includes(hostname),
    unlockable,
    name: (account) => saving.destination(account, "passkey").name,
    note: (tabId, result) => noteOnPage(tabId, (origin) => tabEvents.note(tabId, origin, { what: "passkey", result })),
  });
  browser.tabs.onRemoved.addListener((tabId) => passkeys.tabGone(tabId));
  browser.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.url) passkeys.tabGone(tabId);
    // a sign-in that redirects again after the card showed: the card comes along (see SaveCards)
    if (change.status === "complete") saveCards.pageLoaded(tabId, tab.url);
  });

  // The page script is in pages only while an account's passkeys are used (see usePasskeyScripts)
  async function syncPasskeyScripts() {
    const used = (await accounts.passkeyAccounts()).some(({ status }) => !CANT_UNLOCK.includes(status.state));
    await usePasskeyScripts(used);
  }
  void accounts.ready.then(syncPasskeyScripts).catch(() => {});
  accounts.onChange(() => void syncPasskeyScripts().catch(() => {}));

  /**
   * Checks it's the user, for a site that wants a verified user before a passkey is used: Touch ID
   * where it's on, else the master password, asked in the popup. False when they cancel.
   */
  async function verifyUser(account: Account): Promise<boolean> {
    const { unlock } = account;
    if (unlock.kind !== "password") return false;
    if (unlock.touchId?.isOn() && (await unlock.touchId.ready().catch(() => false))) {
      try {
        await unlock.touchId.check();
        return true;
      } catch {
        // dismissed, or the app couldn't: the master password instead
      }
    }
    return confirmWithPassword(account.id);
  }

  /** The master password asked in the popup before a passkey is used (see verifyUser). */
  let confirmAsk: { account: string; at: number; shown: boolean; done(ok: boolean): void } | undefined;

  function confirmWithPassword(account: string): Promise<boolean> {
    confirmAsk?.done(false);
    return new Promise<boolean>((resolve) => {
      const ask = {
        account,
        at: Date.now(),
        shown: false,
        done: (ok: boolean) => {
          if (confirmAsk === ask) confirmAsk = undefined;
          resolve(ok);
        },
      };
      confirmAsk = ask;
      void openPopupFor(`confirm=${encodeURIComponent(account)}`).catch(() => ask.done(false));
    });
  }

  /** What the popup is about to open for (see popup-intent). */
  let reportAsk: (ReportOpening & { at: number }) | undefined;

  /** Opens the popup to report a page, or to say how a report ended whose popup closed under it. */
  async function askToReport(opening: ReportOpening) {
    reportAsk = { ...opening, at: Date.now() };
    // (a small window is given it in its address, and may be opened again later)
    const query = new URLSearchParams({ report: JSON.stringify(opening) });
    await openPopupFor(String(query), 560, () => {
      reportAsk = undefined;
    });
  }

  /** Opens the popup; where it can't open by itself (Firefox, no click), a small window with `query`. */
  async function openPopupFor(query: string, height = 300, asWindow = () => {}) {
    try {
      const action = toolbarAction() as { openPopup?: () => Promise<void> } | undefined;
      if (!action?.openPopup) throw new Error("no openPopup");
      await action.openPopup();
    } catch {
      asWindow();
      await browser.windows.create({
        type: "popup",
        url: browser.runtime.getURL(`/popup.html?${query}`),
        width: 360,
        height,
      });
    }
  }

  /** The account the inline menu asked to unlock, for the popup to open to (see popup-intent). */
  let unlockAsk: { account: string; at: number; only: boolean; typeInstead: boolean; closeAfter: boolean } | undefined;

  /**
   * Opens the popup to unlock `account`; where it can't open (Firefox, no click), a small window.
   * `only`: just the unlock, closing once done (asked by the setup page). `typeInstead`: Touch ID
   * was just dismissed, so not again. `closeAfter`: just the unlock, closing once done, Touch ID
   * included (asked by the save card, which the popup would cover: it says how the save went).
   */
  async function askToUnlock(account: string, only = false, typeInstead = false, closeAfter = false) {
    unlockAsk = { account, at: Date.now(), only, typeInstead, closeAfter };
    try {
      const action = toolbarAction() as { openPopup?: () => Promise<void> } | undefined;
      if (!action?.openPopup) throw new Error("no openPopup");
      await action.openPopup();
    } catch {
      unlockAsk = undefined;
      await browser.windows.create({
        type: "popup",
        url: browser.runtime.getURL(
          `/popup.html?unlock=${encodeURIComponent(account)}${only ? "&only=1" : ""}${typeInstead ? "&type=1" : ""}`,
        ),
        width: 360,
        height: 440,
      });
    }
  }

  let openPopups = 0;
  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== POPUP_PORT || port.sender?.id !== browser.runtime.id) return;
    openPopups++;
    port.onDisconnect.addListener(() => {
      openPopups--;
      // closed without the master password: the passkey isn't used
      if (confirmAsk?.shown) confirmAsk.done(false);
    });
  });

  /**
   * The Touch ID dialog closes the popup that asked for it, so dismissing it ("Type the Code
   * Instead", Esc) would leave a code on screen and nowhere to type it: the popup comes back.
   */
  async function reopenToType(account: Account, only: boolean, typeInstead = false) {
    // the browser gets the keyboard back a moment after the dialog goes
    await new Promise((resolve) => setTimeout(resolve, 400));
    if (openPopups > 0) return;
    // a code on screen (Apple), or a master password to type (Bitwarden)
    if (account.status.state === "unlocking") await askToUnlock(account.id, only, typeInstead);
    else if (account.unlock.kind === "password" && account.status.state === "locked") {
      await askToUnlock(account.id, only, true);
    }
  }

  let enteringCode: Promise<boolean> | undefined;

  /**
   * Enters the code Apple shows, after Windows Hello; whether that unlocked the account. Here rather than
   * in the popup, since Windows Hello's prompt closes it. When it fails, the popup comes back to type in.
   */
  async function enterShownCode(account: ReturnType<typeof accounts.pairingCode>): Promise<boolean> {
    const shown = await readWindowsCode(t("unlock_account", { account: account.label }));
    // typed meanwhile
    if (account.status.state === "unlocked") return true;
    if (!shown) return false;
    if (!("code" in shown)) {
      if (shown.asked) void reopenToType(account, false, true);
      return false;
    }
    try {
      await account.unlock.verifyCode(shown.code);
      return true;
    } catch (error) {
      // a wrong code burns the challenge; put a fresh one on screen for typing instead
      await account.unlock.requestCode(true).catch(() => {});
      void reopenToType(account, false, true);
      throw error;
    }
  }

  async function askHideMyEmailConsent(tabId: number, frameId: number) {
    consentAsk = { tabId, frameId, at: Date.now() };
    try {
      const action = toolbarAction() as { openPopup?: () => Promise<void> } | undefined;
      if (!action?.openPopup) throw new Error("no openPopup");
      await action.openPopup();
    } catch {
      // another panel is open, or the window lost focus meanwhile
      await browser.windows.create({
        type: "popup",
        url: browser.runtime.getURL("/popup.html?consent=1"),
        width: 360,
        height: 280,
      });
    }
  }

  /** No iCloud+: turn Hide My Email and its hint off, so email fields stop offering it. */
  async function withoutICloudPlus() {
    await saveSettings({ hideMyEmail: false, hideMyEmailHint: false });
  }

  /** Tells the content scripts whether the browser's own password manager is off; then the menu needn't offer it. */
  async function syncBrowserPasswords() {
    const off = await browserPasswordsOff().catch(() => false);
    if (off === (await getSettings()).browserPasswordsOff) return;
    await saveSettings({ browserPasswordsOff: off, ...(off ? { browserFillHint: false } : {}) });
  }

  async function saveSettings(changes: Partial<Settings>): Promise<Settings> {
    if (changes.hideMyEmail && !(await hasHideMyEmailConsent())) {
      throw new Error(t("error_hme_permissions"));
    }
    const before = await getSettings();
    const settings = { ...before, ...changes };
    // what older versions kept here stays, for the accounts to start from (see accountsStore)
    const { settings: stored } = await browser.storage.local.get("settings");
    await browser.storage.local.set({ settings: { ...(stored as object | undefined), ...settings } });
    if (settings.hideMyEmail !== before.hideMyEmail) await syncHideMyEmail(settings.hideMyEmail);
    return settings;
  }

  /**
   * Where a form of ours asks for an account's password (see SignInFor and docs/sign-in-fill.md):
   * the site the form names, else the account's own. Asked only by our own pages, never the inline
   * menu, which sits on a website. Undefined: no site to look at (nothing is offered).
   */
  async function signInTarget(
    caller: Caller,
    target: SignInFor,
  ): Promise<{ site: URL; except?: string; tab: Tab } | undefined> {
    const except = target.account;
    const site =
      target.site !== undefined
        ? fillableUrl(target.site)
        : except !== undefined
          ? await accounts.get(except).signInSite?.()
          : undefined;
    if (!site) return undefined;
    const tab = caller.tabId === undefined ? NO_TAB : { tabId: caller.tabId };
    return { site, ...(except !== undefined ? { except } : {}), tab };
  }

  /** The accounts items come from, for their badges. */
  function sourcesOf(items: { account: string }[]) {
    const ids = new Set(items.map((item) => item.account));
    return accounts.all
      .filter((account) => ids.has(account.id))
      .map(({ id, provider, label }) => ({ id, provider, label }));
  }

  /**
   * Signs in to Bitwarden, as a new account or `request.account` again. Each step is the same
   * request plus a code; nothing is kept between steps, so an account is added only once signed in.
   */
  async function bitwardenSignIn(
    request: Extract<Request, { type: "bitwarden-sign-in" }>,
  ): Promise<BitwardenSignInStep> {
    const { type: _, account: existing, ...signIn } = request;
    const id = existing ?? `bitwarden-${crypto.randomUUID().slice(0, 8)}`;
    const entry = existing ? undefined : accountEntry({ id, provider: BITWARDEN_PROVIDER });
    const account = existing ? accounts.get(existing) : entry?.account;
    if (!(account instanceof BitwardenAccount)) throw new Error(t("error_not_bitwarden"));
    const step = await account.signIn(signIn);
    if (step.status !== "signed-in") {
      // a new account that didn't finish keeps nothing (signing in stored its record only at the end)
      return step;
    }
    if (entry) await accounts.add(entry);
    return { status: "signed-in", account: id };
  }

  async function handle(request: Request, caller: Caller): Promise<unknown> {
    // who may ask what: see ACCESS
    if (!mayAsk(caller, request.type)) throw new Error("not allowed");
    // Apple's sign-in form on icloud.com: its one question
    if (caller.kind === "icloud-sign-in") return isICloudTab(caller.tabId);
    if (caller.kind === "content-script") {
      if (request.type === "autofill-status")
        return autofillStatus(caller, request.kind, request.unsure, request.signIn, request.setup);
      if (request.type === "menu-icons") {
        const { fields } = request;
        if (fields.some(({ kind, setup }) => kind === "one-time-code" && setup) && (await getSettings()).minimalMode) {
          await readCodeSetups(caller);
        }
        return offers.icons(caller.tabId, caller.url, fields);
      }
      const { tabId } = caller;
      const hostname = fillableUrl(caller.url)?.hostname;
      if (request.type === "generated-username") {
        memory.generatedUsername(tabId, hostname, request.username);
        return null;
      }
      if (request.type === "generated-form-gone") {
        void memory.generatedFormGone(tabId, hostname, request.username);
        return null;
      }
      if (request.type === "login-sent") {
        memory.loginSent(tabId, caller.frameId, hostname, request.username, request.password);
        return null;
      }
      if (request.type === "login-edited") {
        memory.loginEdited(tabId);
        return null;
      }
      if (request.type === "login-form-gone") {
        void memory.loginFormGone(tabId);
        return null;
      }
      if (request.type === "card-sent") {
        // a card never goes over plain http (docs/local-http.md)
        const url = fillableUrl(caller.url);
        if (url && !isInsecure(url)) memory.cardSent(tabId, hostname, request.card);
        return null;
      }
      if (request.type === "card-form-gone") {
        void memory.cardFormGone(tabId);
        return null;
      }
      if (request.type === "passkey-request") {
        const { type: _, ...message } = request;
        return passkeys.request(caller, message);
      }
      if (request.type === "passkey-done") {
        passkeys.done(caller, request.id);
        return null;
      }
      if (request.type === "menu-not-opened") {
        const { tabId } = caller;
        const { kind, why, nonce } = request;
        noteOnPage(tabId, (origin) =>
          nonce === undefined
            ? tabEvents.note(tabId, origin, { what: "menu", kind, result: why })
            : tabEvents.menuNotOpened(tabId, nonce, why),
        );
        return null;
      }
      if (request.type === "fill-settled") {
        void lastFills.settled(caller.tabId, request.after).catch(() => {});
        return null;
      }
      if (request.type === "menu-host") return hostMenu(caller, request.nonce, request.op);
      if (request.type === "menu-host-event") {
        hostedMenuEvent(caller, request.nonce, request.event);
        return null;
      }
      throw new Error("not allowed");
    }
    switch (request.type) {
      case "get-status":
        // retrying "needs-setup" is how the popup and setup page notice that setup just finished;
        // "unavailable" waits for the user to ask (retry-connection)
        await accounts.connect(["offline", "needs-setup"]);
        return fullStatus();
      case "unlock-with-touch-id": {
        const account = request.account ? accounts.get(request.account) : accounts.pairingCode();
        const { unlock } = account;
        const unlockWithTouchId =
          unlock.kind === "password"
            ? unlock.touchId?.unlock
            : unlock.kind === "pairing-code"
              ? unlock.unlockWithTouchId
              : undefined;
        if (!unlockWithTouchId) throw new Error(t("error_no_touch_id_unlock"));
        try {
          await unlockWithTouchId();
        } catch (error) {
          // asked from the popup (or its small window), or the setup page (in a tab: there, just the
          // code box); the inline menu shows its own code box
          if (caller.kind === "page" && !caller.menu) void reopenToType(account, caller.tabId !== undefined);
          throw error;
        }
        return status();
      }
      case "request-code":
        await accounts.pairingCode(request.account).unlock.requestCode(request.fresh ?? false);
        return status();
      case "verify-code":
        await accounts.pairingCode(request.account).unlock.verifyCode(request.code);
        return status();
      case "enter-shown-code": {
        if ((await platform()) !== "windows") return false;
        // a popup opened again meanwhile waits for the same Windows Hello prompt
        enteringCode ??= enterShownCode(accounts.pairingCode(request.account)).finally(() => {
          enteringCode = undefined;
        });
        return enteringCode;
      }
      case "link-strongbox": {
        const state = await companion.linkStrongbox();
        if (state !== "linked") return { state };
        await strongbox.setLinked(true);
        await syncStrongbox();
        return { state, setup: await strongbox.setup() };
      }
      case "strongbox-setup": {
        const setup = await strongbox.setup();
        await syncStrongbox();
        return setup;
      }
      case "open-strongbox": {
        const setup = await strongbox.open();
        await syncStrongbox();
        return setup;
      }
      case "add-strongbox-databases": {
        const ids = request.accounts.flatMap((id) =>
          id.startsWith("strongbox-") ? [id.slice("strongbox-".length)] : [],
        );
        await strongbox.add(ids);
        await syncStrongbox();
        return strongbox.setup();
      }
      case "unlock-in-app": {
        const { unlock } = accounts.get(request.account);
        if (unlock.kind !== "in-app") throw new Error(t("error_no_app_unlock"));
        await unlock.unlock();
        return status();
      }
      case "lock":
        // the user's Lock (All): every account, Strongbox's databases too (which locking by
        // itself, on screen lock say, leaves to Strongbox)
        if (request.account !== undefined) lockFor("user", request.account);
        else for (const account of accounts.all) lockFor("user", account.id);
        return status();
      case "unlock-with-password": {
        const account = accounts.get(request.account);
        if (account.unlock.kind !== "password") throw new Error(t("error_no_password_unlock"));
        await account.unlock.unlock(request.password);
        // unlocked either way: Touch ID dismissed, the switch stays off and says so
        if (request.turnOnTouchId) await account.unlock.touchId?.turnOn(request.macPassword).catch(() => {});
        return status();
      }
      case "bitwarden-sign-in":
        return bitwardenSignIn(request);
      case "bitwarden-server": {
        const account = accounts.get(request.account);
        if (!(account instanceof BitwardenAccount)) throw new Error(t("error_not_bitwarden"));
        return (await account.server()) ?? null;
      }
      case "bitwarden-send-email-code": {
        const account = createBitwardenAccount("sign-in", async () => 0);
        await account.sendEmailCode(request);
        return null;
      }
      case "sign-in-logins": {
        const target = await signInTarget(caller, request.for);
        if (!target) return { logins: [], sources: [] };
        const logins = await accounts.signInLogins(target.site, target.except);
        return { hostname: target.site.hostname, logins, sources: sourcesOf(logins) };
      }
      case "sign-in-credential": {
        const target = await signInTarget(caller, request.for);
        if (!target) throw new Error(t("error_login_gone"));
        return accounts.signInCredential(target.site, request.ref, target.tab, target.except);
      }
      case "sign-in-codes": {
        const target = await signInTarget(caller, request.for);
        return { codes: target ? await accounts.signInCodes(target.site, target.except) : [] };
      }
      case "sign-in-code": {
        const target = await signInTarget(caller, request.for);
        const code = target && (await accounts.signInCode(target.site, request.ref, target.tab, target.except));
        if (!code) throw new Error(t("error_code_gone"));
        return { code };
      }
      case "remove-account":
        sessionEnds.locking(request.account, "user");
        await accounts.remove(request.account);
        await lastUsed.forget(request.account).catch(() => {});
        {
          // its kinds go back to the first account in order, which the save card names
          const settings = await getSettings();
          const picked = SAVE_KINDS.map((kind) => SAVE_TO_SETTING[kind]).filter(
            (key) => settings[key] === request.account,
          );
          if (picked.length > 0) await saveSettings(Object.fromEntries(picked.map((key) => [key, ""])));
        }
        return status();
      case "order-accounts":
        await accounts.order(request.accounts);
        return status();
      case "install-update":
        // restarting locks every account anyway
        updates.apply();
        return status();
      case "list-logins": {
        const tabId = tabOf(caller, request.tabId);
        const result = await offers.logins(tabId);
        const { menuNonce } = request as { menuNonce?: unknown };
        if (caller.menu && typeof menuNonce === "string") {
          void tabEvents.menuListed(tabId, menuNonce, result.logins.length > 0).catch(() => {});
        }
        // the inline menu on the page's own username field, while the page asks for a passkey there
        if (!caller.menu || typeof menuNonce !== "string" || nonces.fieldFrame(tabId, menuNonce) !== 0) return result;
        const offered = await passkeys.menuPasskeys(tabId).catch(() => []);
        if (offered.length === 0) return result;
        // an item with only a passkey is listed once, as its passkey (as a login it fills just a username)
        const only = new Set(offered.filter((p) => p.passwordless).map((p) => p.ref));
        return { ...result, logins: result.logins.filter((login) => !only.has(login.ref)), passkeys: offered };
      }
      case "insecure-page": {
        const tab = await browser.tabs.get(request.tabId);
        const host = allowableHost(tab.url);
        return host ? { host, allowed: insecureHosts.has(host) } : null;
      }
      case "allow-insecure-host": {
        const host = allowableHost((await browser.tabs.get(request.tabId)).url);
        if (!host) throw new Error(t("menu_couldnt_fill"));
        return insecureHosts.allow(host);
      }
      case "stop-insecure-host": {
        const tabId = tabOf(caller, request.tabId);
        const host = allowableHost((await browser.tabs.get(tabId)).url);
        if (host && insecureHosts.has(host)) await insecureHosts.stop(host);
        return null;
      }
      case "fill": {
        const tabId = tabOf(caller, request.tabId);
        return { result: await fillFromPopup(tabId, request.ref) };
      }
      case "search-logins": {
        const url = request.tabId === undefined ? undefined : await tabUrl(request.tabId).catch(() => undefined);
        const logins = await accounts.searchLogins(request.query, url);
        return { ...(url ? { hostname: url.hostname } : {}), logins };
      }
      case "fill-found": {
        const { tabId, login } = request;
        const url = await tabUrl(tabId);
        // the question named this page: nothing goes anywhere else
        if (!url || url.hostname !== request.hostname) return { result: "origin-mismatch" };
        if (login.thisSite) return { result: await fillFromPopup(tabId, login.ref) };
        const unlink = memory.link(tabId, url.hostname, login);
        const result = await fillFromPopup(tabId, login.ref, true).catch((error: unknown) => {
          unlink();
          throw error;
        });
        if (result !== "filled") unlink();
        return { result };
      }
      case "report-page": {
        const { tabId, problem, note, details, frames } = request;
        // without the page there's nothing to ask for in Firefox, so nothing it would ask for goes
        const allowed = frames ? await reportConsent() : "already";
        if (!allowed) throw new Error(t("report_failed"));
        const bare = import.meta.env.FIREFOX && !frames;
        // Firefox may have closed the popup to ask: the user still hears how it went
        const tellAnyway = (outcome: "sent" | "failed", followed = false) => {
          if (allowed === "now" && openPopups === 0) void askToReport({ tabId, outcome, followed }).catch(() => {});
        };
        try {
          const followed = await report({ tabId, problem, note, details, frames, bare });
          tellAnyway("sent", followed);
          return { followed };
        } catch (error) {
          tellAnyway("failed");
          throw error;
        }
      }
      case "report-preview":
        return previewFrames(reports, request.tabId);
      case "report-news": {
        const { tabId } = request;
        const address = tabId === undefined ? undefined : (await browser.tabs.get(tabId)).url;
        const site = address && URL.canParse(address) ? new URL(address).hostname : undefined;
        const [fixed, answers, waiting, lastFill] = await Promise.all([
          sentReports.fixed(),
          Promise.all((site ? [site, ""] : [""]).map((about) => sentReports.answered(about))),
          site ? sentReports.waiting(site) : undefined,
          tabId === undefined ? undefined : lastFills.forReport(tabId, address),
        ]);
        if (fixed.length > 0) {
          await sentReports.seen();
          fixedNews = false;
          showBadge();
        }
        return {
          fixed,
          answers: answers.filter((answer) => answer !== undefined),
          ...(waiting ? { waiting } : {}),
          failedFill: didNothing(lastFill),
        };
      }
      case "dismiss-fixed-report":
        await sentReports.dismiss(request.site);
        return null;
      case "dismiss-report-answer":
        await sentReports.dismissAnswer(request.site);
        return null;
      case "menu-click-ignored": {
        const tabId = tabOf(caller);
        // (the kind of field is the menu's, which is noted already)
        noteOnPage(tabId, (origin) => tabEvents.clickIgnored(tabId, origin, request.nonce));
        return null;
      }
      case "open-report":
        // (the menu's own tab, whatever it says)
        if (caller.tabId !== undefined) await askToReport({ tabId: caller.tabId, problem: "no-fill" });
        return null;
      case "bank-connections":
        return bankConnections.views(request.tabId);
      case "fill-bank-connection":
        return { result: await bankConnections.fill(request.tabId, request.frameId, request.ref) };
      case "found-password": {
        const tab = request.tabId === undefined ? NO_TAB : { tabId: request.tabId };
        return { password: (await accounts.foundCredential(request.ref, tab)).password };
      }
      case "copied":
        clearClipboardLater();
        return null;
      case "list-one-time-codes":
        return offers.oneTimeCodes(tabOf(caller, request.tabId));
      case "fill-one-time-code": {
        const tabId = tabOf(caller, request.tabId);
        const { origin, code } = await offers.oneTimeCodeDigits(tabId, request.id);
        return { result: await fillDigits(tabId, undefined, origin, code) };
      }
      case "copy-one-time-code": {
        return { code: (await offers.oneTimeCodeDigits(request.tabId, request.id)).code };
      }
      case "fill-one-time-code-from-menu": {
        const tabId = tabOf(caller);
        // no Touch ID for a menu nobody sees
        if (!(await menuVisible(tabId, request.nonce))) return { result: "menu-hidden" };
        const { origin, code } = await offers.oneTimeCodeDigits(tabId, request.id);
        return { result: await fillDigits(tabId, request.nonce, origin, code) };
      }
      case "add-code": {
        const { tabId, url, nonce } = await setupRequest(caller, request);
        const digits = await codeSetups.add(tabId, url, request);
        const result = await fillDigits(tabId, nonce, url.origin, digits);
        await codeSetups.filled(tabId, request.setup);
        return { result };
      }
      case "add-code-in-app": {
        const { tabId, url } = await setupRequest(caller, request);
        await codeSetups.handOver(tabId, url, request);
        return null;
      }
      case "fill-added-code": {
        const { tabId, url, nonce } = await setupRequest(caller, request);
        const digits = await codeSetups.confirmed(tabId, url, request.setup);
        return { result: await fillDigits(tabId, nonce, url.origin, digits) };
      }
      case "copy-setup-key": {
        const { tabId, url } = await setupRequest(caller, request);
        return { key: await codeSetups.copyable(tabId, url, request) };
      }
      case "find-code-setups": {
        const { tabId } = request;
        const page = await tabUrl(tabId);
        if (!page || !(await getSettings()).oneTimeCodes) return { unreadable: false };
        const found = await pageSetups(tabId, await pageFrames(tabId)).catch(() => []);
        await codeSetups.found(tabId, page, found);
        const none = found.every(({ uris }) => uris.length === 0);
        return { unreadable: none && found.some((frame) => frame.unreadable) };
      }
      case "give-code-setup": {
        const page = await tabUrl(request.tabId);
        return page !== undefined && codeSetups.given(request.tabId, page, request.text);
      }
      case "list-cards":
        tabOf(caller);
        return accounts.cards();
      case "fill-card-from-menu": {
        const tabId = tabOf(caller);
        // a hidden or covered menu was never really chosen from: nothing is read for it
        if (!(await menuVisible(tabId, request.nonce))) return { result: "menu-hidden" };
        const url = await tabUrl(tabId);
        if (!url || isInsecure(url)) throw new Error(t("menu_couldnt_fill"));
        const card = await accounts.card(request.ref, { tabId });
        memory.cardFilled(tabId, parseRef(request.ref).account);
        const reply = (await relay(tabId, {
          type: "menu-fill-card",
          nonce: request.nonce,
          origin: url.origin,
          card,
        })) as { result: string } | undefined;
        return { result: reply?.result ?? "menu-hidden" };
      }
      case "generate-passwords": {
        const tabId = tabOf(caller);
        const context = await newPasswordContext(tabId, request.nonce);
        const passwords = await offers.passwords(context, await tabUrl(tabId));
        if (!("unavailable" in passwords)) memory.generatedForMenu(tabId, request.nonce, passwords);
        return passwords;
      }
      case "use-generated-password": {
        const tabId = tabOf(caller);
        const passwords = memory.menuPasswords(tabId, request.nonce);
        const chosen = passwords?.[request.style];
        if (!passwords || !chosen) throw new Error(t("error_password_expired"));
        return { result: await fillGenerated(tabId, request.nonce, chosen, passwords.account) };
      }
      case "filled-password": {
        const tabId = tabOf(caller);
        const password = memory.filledPassword(tabId, (await tabUrl(tabId))?.hostname);
        return password === undefined ? {} : { password };
      }
      case "unconfirmed-passwords": {
        const url = await tabUrl(request.tabId);
        return memory.unconfirmed(url?.hostname);
      }
      case "save-unconfirmed-password": {
        const url = await tabUrl(request.tabId);
        return memory.saveUnconfirmed(request.tabId, request.id, url?.hostname);
      }
      case "fill-from-menu": {
        const tabId = tabOf(caller);
        const result = await fillLogin(tabId, request.ref, async (origin, username, password) => {
          const reply = (await relay(tabId, {
            type: "menu-fill",
            nonce: request.nonce,
            origin,
            username,
            password,
          })) as { result: string } | undefined;
          return reply?.result ?? "menu-hidden";
        });
        return { result };
      }
      case "open-passwords-app": {
        const tabId = caller.tabId ?? request.tabId;
        const url = tabId === undefined || request.plain ? undefined : await tabUrl(tabId).catch(() => undefined);
        const account = request.account === undefined ? accounts.appAccount() : accounts.get(request.account);
        if (!account?.openApp) throw new Error(t("error_no_app"));
        await account.openApp(url?.origin);
        return null;
      }
      case "menu-resize":
        void tabEvents.menuDrew(tabOf(caller), request.nonce, request.height).catch(() => {});
        await relay(tabOf(caller), request).catch(() => {});
        return null;
      case "menu-close":
      case "menu-focus-field":
      case "menu-show-passkeys":
        await relay(tabOf(caller), request).catch(() => {});
        return null;
      case "get-settings":
        return getSettings();
      case "set-settings":
        return saveSettings(request.settings);
      case "set-account-settings": {
        // Bitwarden's Touch ID is more than a setting: the companion app keeps a key for it
        const { unlock } = accounts.get(request.account);
        const on = request.settings.touchId;
        if (on !== undefined && unlock.kind === "password") {
          if (!unlock.touchId) throw new Error(t("error_touch_id_needs_app"));
          await (on ? unlock.touchId.turnOn() : unlock.touchId.turnOff());
        }
        const { macPassword } = request.settings;
        if (macPassword !== undefined && unlock.kind === "password") {
          if (!unlock.touchId) throw new Error(t("error_touch_id_needs_app"));
          // off: back to Touch ID alone, where there is one now; else nothing is left to unlock with
          if (macPassword || (await unlock.touchId.asksFor()) === "touch-id") await unlock.touchId.turnOn(macPassword);
          else await unlock.touchId.turnOff();
        }
        const settings = await accounts.setSettings(request.account, request.settings);
        // its passkeys turned on or off: pages get the passkey script, or stop getting it
        if (request.settings.passkeys !== undefined) await syncPasskeyScripts().catch(() => {});
        return settings;
      }
      case "email-suggestions":
        return offers.emailSuggestions(tabOf(caller), request.logins);
      case "enable-hide-my-email": {
        const tabId = tabOf(caller);
        if (!(await hasHideMyEmailConsent())) {
          if (caller.kind !== "page" || caller.frameId === undefined) throw new Error("no menu to answer");
          await askHideMyEmailConsent(tabId, caller.frameId);
          return { asking: true };
        }
        await saveSettings({ hideMyEmail: true });
        return offers.emailSuggestions(tabId);
      }
      case "popup-intent": {
        // the popup is opening: a lid may have closed since, or a keyboard been connected
        companion.askAgain();
        const ask = consentAsk;
        const hideMyEmailConsent = ask !== undefined && Date.now() - ask.at < CONSENT_ASK_MS;
        // asked once: opened again later, the popup is its usual self
        if (ask) ask.at = 0;
        const asked = unlockAsk && Date.now() - unlockAsk.at < CONSENT_ASK_MS ? unlockAsk : undefined;
        unlockAsk = undefined;
        const confirm = confirmAsk && !confirmAsk.shown ? confirmAsk : undefined;
        if (confirm) confirm.shown = true;
        const opening = reportAsk && Date.now() - reportAsk.at < CONSENT_ASK_MS ? reportAsk : undefined;
        reportAsk = undefined;
        const { at: _, ...report } = opening ?? { at: 0 };
        return {
          hideMyEmailConsent,
          ...(opening ? { report: report as ReportOpening } : {}),
          ...(confirm ? { confirm: confirm.account } : {}),
          ...(asked
            ? {
                unlock: asked.account,
                ...(asked.only ? { only: true } : {}),
                ...(asked.typeInstead ? { typeInstead: true } : {}),
                ...(asked.closeAfter ? { closeAfter: true } : {}),
              }
            : {}),
        };
      }
      // the card's page, framed in its tab (content scripts never get here)
      case "save-card":
        return saveCards.details(caller.tabId, request.nonce);
      case "save-card-resize":
        await saveCards.resize(caller.tabId, request.nonce, request.height);
        return null;
      case "save-card-answer":
        return saveCards.answer(caller.tabId, request.nonce, request.answer);
      case "passkey-card":
        return passkeyCards.details(caller.tabId, request.nonce);
      case "passkey-card-resize":
        await passkeyCards.resize(caller.tabId, request.nonce, request.height);
        return null;
      case "passkey-card-answer":
        return passkeyCards.answer(caller.tabId, request.nonce, request.answer);
      case "use-passkey-from-menu": {
        const tabId = tabOf(caller);
        if (nonces.fieldFrame(tabId, request.nonce) !== 0) throw new Error(t("error_passkey_gone"));
        await passkeys.useFromMenu(tabId, request.ref);
        return null;
      }
      case "confirm-user": {
        const ask = confirmAsk;
        if (!ask || ask.account !== request.account) throw new Error(t("error_passkey_not_verified"));
        const { unlock } = accounts.get(request.account);
        if (unlock.kind !== "password") throw new Error(t("error_passkey_not_verified"));
        await unlock.check(request.password);
        ask.done(true);
        return null;
      }
      case "confirm-user-cancel":
        if (confirmAsk?.account === request.account) confirmAsk.done(false);
        return null;
      case "open-unlock":
        await askToUnlock(accounts.get(request.account).id, request.only === true, request.typeInstead === true);
        return null;
      case "list-accounts":
        return accounts.views();
      case "add-account": {
        if (request.provider !== APPLE_PROVIDER) throw new Error(t("error_added_by_signing_in"));
        const entry = accountEntry({ id: APPLE_ACCOUNT, provider: APPLE_PROVIDER });
        if (entry && !accounts.all.some((a) => a.id === APPLE_ACCOUNT)) await accounts.add(entry);
        await accounts.connect(["offline", "needs-setup"]);
        return fullStatus();
      }
      case "dismiss-hide-my-email-hint":
        await saveSettings({ hideMyEmailHint: false });
        return null;
      case "generate-hide-my-email":
        tabOf(caller);
        return { address: await aliases.generate() };
      case "use-hide-my-email": {
        const tabId = tabOf(caller);
        const url = await tabUrl(tabId);
        if (!url) throw new Error(t("menu_couldnt_fill"));
        let email = request.address;
        if (request.reserve) email = await aliases.reserve(request.address, url.hostname);
        const reply = (await relay(tabId, {
          type: "menu-fill-email",
          nonce: request.nonce,
          origin: url.origin,
          email,
        })) as { result: string } | undefined;
        return { result: reply?.result ?? "no-fields" };
      }
      case "create-hide-my-email": {
        const tabId = tabOf(caller);
        const url = await tabUrl(tabId);
        if (!url) throw new Error(t("menu_couldnt_fill"));
        if (!(await getSettings()).hideMyEmail) throw new Error(t("error_hme_turn_on"));
        const address = await companion.createHideMyEmail(url.hostname);
        // first: it exists now, whatever became of the page while the sheet was open
        await aliases.created(address, url.hostname);
        const fill = { type: "menu-fill-email", nonce: request.nonce, origin: url.origin, email: address } as const;
        const reply = (await relay(tabId, fill).catch(() => undefined)) as { result: string } | undefined;
        return { result: reply?.result ?? "no-fields", address };
      }
      case "fill-email": {
        const tabId = tabOf(caller);
        const url = await tabUrl(tabId);
        if (!url) throw new Error(t("menu_couldnt_fill"));
        const fill = {
          type: "menu-fill-email",
          nonce: request.nonce,
          origin: url.origin,
          email: request.email,
        } as const;
        const reply = (await relay(tabId, fill)) as { result: string } | undefined;
        return { result: reply?.result ?? "no-fields" };
      }
      case "dismiss-companion-emails-hint":
        await saveSettings({ companionEmailsHint: false });
        return null;
      case "open-companion-app":
        await companion.openApp();
        return null;
      case "check-unlock-keys": {
        const keys = await companion.unlockKeysState(true);
        const check = await companion.userCheck();
        return { keys, ...(check ? { check } : {}) };
      }
      case "retry-connection": {
        const retrying = request.account === undefined ? accounts.all : [accounts.get(request.account)];
        await Promise.all(retrying.map((account) => account.connect({ retry: true }).catch(() => {})));
        return fullStatus();
      }
      case "open-companion-page":
        // our own page about the app, which links to its download
        await browser.tabs.create({ url: browser.runtime.getURL("/companion.html") });
        return null;
      case "open-browser-passwords":
        await openSetupPage("#browser-passwords");
        return null;
      case "browser-passwords-changed":
        await syncBrowserPasswords();
        return null;
      case "open-setup-page":
        await openSetupPage();
        return null;
      case "setup-seen":
        await browser.storage.local.remove(SETUP_PENDING);
        return null;
      case "open-icloud-plus":
        await browser.tabs.create({ url: "https://www.apple.com/icloud/" });
        return null;
      case "icloud-signed-out":
        return (await getSettings()).hideMyEmail && (await aliases.signedOut());
      case "open-icloud":
        openingICloud = openICloud();
        await openingICloud;
        return null;
    }
  }

  /**
   * Fills a login into the tab's page and its own-origin frames, from the popup, then into a sign-in
   * frame on another host of the page's site (see isSameSiteFrame), which the inline menu already
   * fills: a bank's form served from its login host inside its portal. A login the user chose for
   * another site on purpose (`deliberate`) also fills a frame of any other site right inside the page:
   * a portal that shows another site's sign-in.
   */
  async function fillFromPopup(tabId: number, ref: string, deliberate = false): Promise<string> {
    const frames = await pageFrames(tabId);
    return fillLogin(tabId, ref, async (origin, username, password) => {
      const attempts = [
        ...frames.map((frameId) => ({ frameId, expected: origin })),
        // looked up again at each step: the page may have moved on since the login was chosen
        ...(await sameSiteFrames(tabId, deliberate)).map(({ frameId, origin: expected }) => ({ frameId, expected })),
      ];
      for (const { frameId, expected } of attempts) {
        const [injection] = await browser.scripting.executeScript({
          target: { tabId, frameIds: [frameId] },
          func: fillCredentials,
          args: [expected, username, password],
        });
        const filled = String(injection?.result ?? "no-fields");
        if (filled !== "no-fields") return filled;
      }
      return "no-fields";
    });
  }

  /**
   * The tab's sign-in frames on another host of the page's site, with each one's origin: HTTPS, right
   * inside the page (directFrameOrigin), the same site by the page's real address (isSameSiteFrame).
   * With `anySite`, those of other sites too. The fill checks the frame's origin again from inside it.
   */
  async function sameSiteFrames(tabId: number, anySite = false): Promise<{ frameId: number; origin: string }[]> {
    const tab = await browser.tabs.get(tabId);
    const page = fillableUrl(tab.url);
    const frames = await browser.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: directFrameOrigin,
    });
    return frames.flatMap(({ frameId, result }) => {
      if (frameId === 0 || typeof result !== "string" || !page || result === page.origin) return [];
      return anySite || isSameSiteFrame(result, tab.url) ? [{ frameId, origin: result }] : [];
    });
  }

  /** The frames that may be filled for the tab, the page's own first. */
  async function pageFrames(tabId: number): Promise<number[]> {
    const url = await tabUrl(tabId);
    const frames = await browser.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: frameOriginToFill,
    });
    return frames
      .filter((frame) => url !== undefined && frame.result === url.origin)
      .map((frame) => frame.frameId)
      .sort((a, b) => a - b);
  }

  /**
   * Fills the login `ref` names with `fill`. A username-only step (a multi-step sign-in) gets just
   * the username, and the choice is remembered for the next step; the password is read (macOS may
   * ask for Touch ID) only for a form with a password field.
   */
  async function fillLogin(
    tabId: number,
    ref: string,
    fill: (origin: string, username: string, password: string | null) => Promise<string>,
  ): Promise<string> {
    const url = await tabUrl(tabId);
    if (!url) throw new Error(t("menu_couldnt_fill"));
    const linked = memory.linkedLogin(tabId, url.hostname);
    const isLinked = linked?.ref === ref;
    const { username } = isLinked ? linked : await accounts.login(url, ref);
    // listed first on the site next time; a login of another site linked to the tab isn't the site's
    const used = (hostname: string) => {
      if (!isLinked) void lastUsed.used(hostname, parseRef(ref).account, ref).catch(() => {});
    };
    const result = await fill(url.origin, username, null);
    if (result === "filled") {
      memory.loginChosen(tabId, url.hostname, username, ref);
      used(url.hostname);
    }
    if (result !== "needs-password") return result;
    // the tab may have moved on meanwhile: the password is for the site it's on now, and only fills there
    const { url: now, credential } = await credentialFor(tabId, ref);
    const filled = await fill(now.origin, username, credential.password);
    // signed in: no reset to save for, but maybe a verification code to fill next
    if (filled === "filled") {
      memory.signedInWith(tabId, now.hostname, username);
      used(now.hostname);
    }
    return filled;
  }

  /** The login's password, for the site the tab is on now: its own login, or the one linked to the tab. */
  async function credentialFor(tabId: number, ref: string) {
    const url = await tabUrl(tabId);
    if (!url) throw new Error(t("menu_couldnt_fill"));
    const credential =
      memory.linkedLogin(tabId, url.hostname)?.ref === ref
        ? await accounts.foundCredential(ref, { tabId })
        : await accounts.credential(url, ref, { tabId });
    return { url, credential };
  }

  browser.runtime.onMessage.addListener((request: Request & { menuNonce?: unknown }, sender, sendResponse) => {
    if (sender.id !== browser.runtime.id) return false;
    const tabId = sender.tab?.id;
    const ours = sender.url?.startsWith(browser.runtime.getURL("/"));
    if (import.meta.env.FIREFOX && !ours && CONTENT_TO_MENU.has(request.type) && tabId !== undefined) {
      // Firefox: what our content script tells its menu (see tellMenu) comes here instead, and
      // goes on to the menu whose nonce that same frame was issued
      const { nonce } = request as unknown as MenuMessage & { nonce: string };
      const frameId = nonces.menuFrameFor(tabId, nonce, sender.frameId ?? -1);
      if (frameId !== undefined) void browser.tabs.sendMessage(tabId, request, { frameId }).catch(() => {});
      return false;
    }
    const found = callerOf(sender, request, {
      id: browser.runtime.id,
      base: browser.runtime.getURL("/"),
      isMenuNonce: (tab, nonce) => nonces.isMenu(tab, nonce),
    });
    if (!found) return false;
    if ("refused" in found) {
      sendResponse({ ok: false, error: t("error_menu_not_ours") } satisfies Envelope<never>);
      return false;
    }
    const { caller } = found;
    if (caller.kind === "page" && caller.menu && caller.tabId !== undefined && caller.frameId !== undefined) {
      nonces.menuAsked(caller.tabId, request.menuNonce, caller.frameId);
    }
    if (caller.kind === "content-script") {
      if (!SAYS_NO_FRAME.has(request.type) && caller.frameId !== 0 && isSameSiteFrame(caller.url, sender.tab?.url)) {
        signInFrames.set(caller.tabId, new URL(caller.url));
      } else if (request.type === "autofill-status") {
        // a field of the page's own origin has focus now
        signInFrames.delete(caller.tabId);
      }
    }
    // the stored accounts are made first (a worker that just started is reading them)
    Promise.all([accounts.ready, insecureHosts.ready])
      .then(() => handle(request, caller))
      // how a fill ended, for a report of the page (never holding up the answer)
      .then(
        (value) => {
          void noteFill(request, caller, { value }).catch(() => {});
          return value;
        },
        (error: unknown) => {
          void noteFill(request, caller, { error }).catch(() => {});
          throw error;
        },
      )
      .then(
        (value) => sendResponse({ ok: true, value } satisfies Envelope<unknown>),
        (error: unknown) =>
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            code: (error as { code?: string })?.code,
          } as Envelope<unknown>),
      );
    return true;
  });
});

/** What the content script sends its menu straight (see MenuMessage); Firefox relays it (see tellMenus). */
const CONTENT_TO_MENU: ReadonlySet<string> = new Set([
  "menu-filter",
  "menu-typing",
  "menu-placement",
  "menu-browser-filled",
]);

function hostnameOf(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

async function tabUrl(tabId: number): Promise<URL | undefined> {
  const tab = await browser.tabs.get(tabId);
  return signInFrames.get(tabId) ?? fillableUrl(tab.url);
}

const unlockableView = ({ state }: { state: AccountState }) => !CANT_UNLOCK.includes(state);

async function getSettings(): Promise<Settings> {
  const { settings } = await browser.storage.local.get("settings");
  const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS, ...(settings as Partial<Settings> | undefined) };
  // kept per account now (see accountsStore)
  for (const key of LEGACY_ACCOUNT_SETTINGS) delete merged[key];
  return merged as unknown as Settings;
}

/** Accounts are kept in local storage; their settings start from what older versions kept in Settings. */
function accountsStore(): AccountsStore {
  return {
    load: async () => (await browser.storage.local.get("accounts")).accounts as StoredAccount[] | undefined,
    save: (list) => browser.storage.local.set({ accounts: list }),
    legacy: async () => {
      const { settings } = await browser.storage.local.get("settings");
      const legacy: Partial<AccountSettings> = {};
      for (const key of LEGACY_ACCOUNT_SETTINGS) {
        const value = (settings as Record<string, unknown> | undefined)?.[key];
        if (typeof value === "boolean") legacy[key] = value;
      }
      return legacy;
    },
  };
}
