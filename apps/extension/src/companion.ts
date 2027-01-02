// The optional Mac companion app (apps/companion). After Touch ID it reads the pairing code off
// Apple's window, so the user doesn't have to type it, and it keeps the keys that unlock Bitwarden
// with Touch ID. It is a separate native host, and the extension works the same without it. There
// is none for Windows.

import { COMPANION_HOST } from "./config.ts";
import { t } from "./i18n.ts";
import { isUserCheck, type UserCheck } from "./user-check.ts";

/**
 * "ready": installed and allowed; "needs-setup": installed but Accessibility is off;
 * "unavailable": not on a Mac, so there's no app to offer.
 */
export type CompanionState = "ready" | "needs-setup" | "not-installed" | "unavailable";

/**
 * Whether the companion app can keep a key that unlocks an account (Bitwarden) once macOS checked it's the user. That
 * needs only its agent, not Accessibility. "ready": it can, with Touch ID or the Mac's password
 * (Companion.userCheck says which); "cant-check": this Mac has no password, so macOS can't check
 * it's the user; "unsupported-browser": the app
 * won't give keys to this browser (one it doesn't know, or not validly signed); "outdated": an app
 * from before this, or before the Mac's password would do, on a Mac without Touch ID; "needs-setup": installed, but its agent isn't on; "not-installed";
 * "unavailable": not a Mac.
 */
export type UnlockKeysState =
  | "ready"
  | "cant-check"
  | "unsupported-browser"
  | "outdated"
  | "needs-setup"
  | "not-installed"
  | "unavailable";

/** Whether it can keep keys, and how this Mac checks it's the user. */
export interface UnlockKeysView {
  keys: UnlockKeysState;
  check?: UserCheck;
}

/**
 * Linking Strongbox for this browser (docs/strongbox.md): "linked", its host registered under our
 * name; "not-installed": no Strongbox on this Mac; "autofill-off": Strongbox's Browser AutoFill is
 * off (a Strongbox Pro feature), so it has no host to link.
 */
export type StrongboxLinkState = "linked" | "not-installed" | "autofill-off";

const STRONGBOX_LINK_STATES: readonly string[] = ["linked", "not-installed", "autofill-off"];

/**
 * A newer companion app to get. "app": one it found itself, and installs once opened. "download":
 * the app is too old for this extension (OLDEST_WORKING_VERSION), and the new one is downloaded.
 */
export interface CompanionUpdate {
  how: "app" | "download";
  /** Unknown for "download". */
  version?: string;
}

/**
 * The oldest app (by protocol version) this extension still works with. Everyone on an older one is
 * asked to update, on the popup's home, until they do. Raise it only when older apps are broken or
 * unsafe with this extension. An app that merely lacks something new isn't: give that its own
 * version below, and do without it. Most apps update themselves within a day.
 */
const OLDEST_WORKING_VERSION = 4;
/** The first protocol version that keeps unlock keys. */
const UNLOCK_KEYS_VERSION = 6;
/** The first protocol version that links Strongbox. */
const STRONGBOX_VERSION = 7;
/** The first protocol version that reads the code without asking (watchCode). */
const QUIET_VERSION = 12;
/** An email address, loosely: something Apple's sheet could have given. */
const ADDRESS = /^[^\s@]{1,64}@[^\s@]{1,190}$/;
/** An unlock key's length, in bytes: Bitwarden's symmetric keys (an AES key and an HMAC key). */
const UNLOCK_KEY_BYTES = 64;

interface HostResponse {
  ok: boolean;
  version?: number;
  /** On hello: a newer app version that's out. */
  update?: string;
  code?: string;
  emails?: string[];
  accessibility?: boolean;
  /** On hello: whether Touch ID is set up on this Mac. */
  biometrics?: boolean;
  /** On hello: how this Mac checks it's the user now (protocol version 11). */
  userCheck?: string;
  /** On hello: whether this browser may use unlock keys. */
  browserSupported?: boolean;
  /** On unlock-key: the key, base64. */
  key?: string;
  /** On link-strongbox: how it went (StrongboxLinkState). */
  strongbox?: string;
  /** On hello: whether the app can show Apple's Hide My Email sheet (protocol version 8). */
  hideMyEmail?: boolean;
  /** On create-hide-my-email: the new address. */
  address?: string;
  error?: string;
  message?: string;
}

export class CompanionError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

type SendNative = (host: string, message: unknown) => Promise<unknown>;

const STATE_TTL_MS = 30_000;
/**
 * Not ready yet (not installed, not set up, outdated): asked again sooner, since the user may be
 * setting it up right now, and the popup should show it as soon as it reopens.
 */
const PENDING_TTL_MS = 3_000;
/** Quick questions (status, emails) get this long; a stuck agent must not hold a menu up. */
const QUICK_MS = 3_500;

/** Rejects if `promise` takes longer than `ms`. */
function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new CompanionError(t("error_app_no_answer"), "timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export class Companion {
  #cached:
    | {
        state: CompanionState;
        unlockKeys: UnlockKeysState;
        update: CompanionUpdate | undefined;
        hideMyEmail: boolean;
        userCheck: UserCheck | undefined;
        /** Whether its keys can take the Mac's password too. */
        macPasswordKeys: boolean;
        /** Whether it can read the code without asking the user. */
        quiet: boolean;
        at: number;
      }
    | undefined;

  constructor(
    private readonly sendNative: SendNative = (host, message) =>
      browser.runtime.sendNativeMessage(host, message as object),
    private readonly now: () => number = Date.now,
    /** Whether the app can exist here at all (it is Mac only). */
    private readonly available: () => Promise<boolean> = async () => true,
  ) {}

  /** Whether the companion can unlock. Cached briefly: each check starts the host and the agent. */
  async state(): Promise<CompanionState> {
    return (await this.#hello()).state;
  }

  /**
   * Whether it can keep keys that unlock accounts with Touch ID. Shares state()'s cache; `fresh`
   * asks again (a page waiting for the app to be installed or set up).
   */
  async unlockKeysState(fresh = false): Promise<UnlockKeysState> {
    if (fresh) this.#cached = undefined;
    return (await this.#hello()).unlockKeys;
  }

  /**
   * How this Mac checks it's the user now; undefined when the app isn't there or doesn't say.
   * Shares state()'s cache.
   */
  async userCheck(): Promise<UserCheck | undefined> {
    return (await this.#hello()).userCheck;
  }

  /** Asks the app anew next time: a lid may have closed since, or a keyboard been connected. */
  askAgain() {
    this.#cached = undefined;
  }

  /** A newer app that's out, as the agent last saw (it looks once a day). Shares state()'s cache. */
  async update(): Promise<CompanionUpdate | undefined> {
    return (await this.#hello()).update;
  }

  /** Whether it can show Apple's Hide My Email sheet, which needs no setup. Shares state()'s cache. */
  async canCreateHideMyEmail(): Promise<boolean> {
    return (await this.#hello()).hideMyEmail;
  }

  async #hello() {
    const cached = this.#cached;
    if (cached) {
      const settled =
        cached.state === "ready" || !["needs-setup", "not-installed", "outdated"].includes(cached.unlockKeys);
      if (this.now() - cached.at < (settled ? STATE_TTL_MS : PENDING_TTL_MS)) return cached;
    }
    let state: CompanionState;
    let unlockKeys: UnlockKeysState;
    let update: CompanionUpdate | undefined;
    let hideMyEmail = false;
    let userCheck: UserCheck | undefined;
    let macPasswordKeys = false;
    let quiet = false;
    if (!(await this.available())) {
      this.#cached = {
        state: "unavailable",
        unlockKeys: "unavailable",
        update: undefined,
        hideMyEmail,
        userCheck,
        macPasswordKeys,
        quiet,
        at: this.now(),
      };
      return this.#cached;
    }
    try {
      const reply = (await within(this.sendNative(COMPANION_HOST, { type: "hello" }), QUICK_MS)) as
        | HostResponse
        | undefined;
      state = reply?.ok ? (reply.accessibility ? "ready" : "needs-setup") : "needs-setup";
      // not ok: the host answered, but its agent didn't (it isn't turned on)
      if (!reply?.ok) unlockKeys = "needs-setup";
      else if ((reply.version ?? 1) < UNLOCK_KEYS_VERSION) unlockKeys = "outdated";
      else if (reply.browserSupported === false) unlockKeys = "unsupported-browser";
      else if (isUserCheck(reply.userCheck)) unlockKeys = reply.userCheck === "none" ? "cant-check" : "ready";
      // an app that only takes Touch ID: a newer one takes the Mac's password too
      else unlockKeys = reply.biometrics ? "ready" : "outdated";
      if (reply?.ok) {
        macPasswordKeys = isUserCheck(reply.userCheck);
        if (isUserCheck(reply.userCheck)) userCheck = reply.userCheck;
        else if (reply.biometrics) userCheck = "touch-id";
      }
      quiet = state === "ready" && (reply?.version ?? 1) >= QUIET_VERSION && reply?.browserSupported === true;
      hideMyEmail = reply?.ok === true && reply.hideMyEmail === true;
      if (reply?.ok && (reply.version ?? 1) < OLDEST_WORKING_VERSION) update = { how: "download" };
      else if (reply?.ok && typeof reply.update === "string") update = { how: "app", version: reply.update };
    } catch (error) {
      // no answer in time: installed, but its agent isn't running properly
      // otherwise the host isn't registered: the app isn't installed, or its setup didn't run
      state = (error as { code?: string }).code === "timeout" ? "needs-setup" : "not-installed";
      unlockKeys = state;
    }
    this.#cached = { state, unlockKeys, update, hideMyEmail, userCheck, macPasswordKeys, quiet, at: this.now() };
    return this.#cached;
  }

  /** Whether it can read the code without asking the user. Shares state()'s cache. */
  async canReadQuietly(): Promise<boolean> {
    return (await this.#hello()).quiet;
  }

  /**
   * Has the app watch for the code window about to appear, to hide it and read it unasked
   * (readCode with `quiet`). Only once the user confirmed it before: see QuietConnect.
   */
  async watchCode(): Promise<void> {
    const reply = await this.#ask({ type: "watch-code" });
    if (!reply?.ok) throw this.#failure(reply, t("error_touch_id_failed"));
  }

  /**
   * The code Apple's helper shows, once macOS checked it's the user; with `quiet`, the one the
   * watch finds (watchCode), unasked.
   */
  async readCode(quiet = false): Promise<string> {
    let reply: HostResponse | undefined;
    try {
      reply = (await this.sendNative(COMPANION_HOST, { type: "read-code", ...(quiet ? { quiet } : {}) })) as
        | HostResponse
        | undefined;
    } catch (error) {
      this.#cached = undefined;
      throw new CompanionError(error instanceof Error ? error.message : String(error), "not-installed");
    }
    if (reply?.ok && typeof reply.code === "string" && /^\d{6}$/.test(reply.code)) return reply.code;
    if (reply?.error === "needs-accessibility" || reply?.error === "agent-unavailable") this.#cached = undefined;
    throw new CompanionError(reply?.message ?? t("error_touch_id_failed"), reply?.error ?? "failed");
  }

  /**
   * Asks for Touch ID, then has the app keep `key` (base64) for unlocking `account` in this
   * browser. With `macPassword`, the Mac's password will do as well, now and to unlock. Throws
   * "cancelled" when the user dismisses it.
   */
  async keepUnlockKey(account: string, key: string, macPassword = false): Promise<void> {
    // an app from before it would keep the key for Touch ID alone, without a word
    if (macPassword && !(await this.#hello()).macPasswordKeys) {
      throw new CompanionError(t("error_update_app"), "outdated");
    }
    const reply = await this.#ask({ type: "keep-unlock-key", account, key, ...(macPassword ? { macPassword } : {}) });
    if (!reply?.ok) throw this.#failure(reply, t("error_touch_id_failed"));
  }

  /**
   * Has macOS check it's the user, then returns the key (base64) kept for `account` in this browser. Throws
   * "no-unlock-key" when there's none, and "touch-id-changed" when fingerprints changed since (the
   * app forgot it then).
   */
  async unlockKey(account: string): Promise<string> {
    const reply = await this.#ask({ type: "unlock-key", account });
    if (reply?.ok && typeof reply.key === "string" && base64Length(reply.key) === UNLOCK_KEY_BYTES) return reply.key;
    throw this.#failure(reply, t("error_touch_id_failed"));
  }

  /** Has the app forget the key kept for `account`. Best effort: without the app, nothing happens. */
  async forgetUnlockKey(account: string): Promise<void> {
    if (!(await this.available())) return;
    await within(this.sendNative(COMPANION_HOST, { type: "forget-unlock-key", account }), QUICK_MS).catch(() => {});
  }

  /**
   * Has the app register Strongbox's AutoFill host for this browser, under our name, after
   * checking it's Strongbox's own program. Throws "not-installed" without the app, "outdated" for
   * one from before this.
   */
  async linkStrongbox(): Promise<StrongboxLinkState> {
    const reply = await this.#ask({ type: "link-strongbox" });
    if (reply?.ok && typeof reply.strongbox === "string" && STRONGBOX_LINK_STATES.includes(reply.strongbox)) {
      return reply.strongbox as StrongboxLinkState;
    }
    if (reply && (reply.version ?? 1) < STRONGBOX_VERSION) {
      throw new CompanionError(t("error_update_app"), "outdated");
    }
    throw new CompanionError(reply?.message ?? t("error_strongbox_link_failed"), reply?.error ?? "failed");
  }

  /**
   * Shows Apple's Hide My Email sheet for a site, on the Mac, and returns the address the user chose
   * to use. Throws "cancelled" when they dismiss it, and "busy" while one is open already.
   */
  async createHideMyEmail(hostname: string): Promise<string> {
    const reply = await this.#ask({ type: "create-hide-my-email", hostname });
    if (reply?.ok && typeof reply.address === "string" && ADDRESS.test(reply.address)) return reply.address;
    if (reply?.error === "agent-unavailable") this.#cached = undefined;
    const message = reply?.error === "busy" ? t("error_hme_sheet_busy") : t("error_hme_sheet");
    throw new CompanionError(message, reply?.error ?? "failed");
  }

  /** A request that may wait for the user (Touch ID, Apple's sheet): no time limit. */
  async #ask(message: object): Promise<HostResponse | undefined> {
    try {
      return (await this.sendNative(COMPANION_HOST, message)) as HostResponse | undefined;
    } catch (error) {
      this.#cached = undefined;
      throw new CompanionError(error instanceof Error ? error.message : String(error), "not-installed");
    }
  }

  #failure(reply: HostResponse | undefined, fallback: string): CompanionError {
    if (reply?.error === "agent-unavailable" || reply?.error === "no-biometrics") this.#cached = undefined;
    if (reply && (reply.version ?? 1) < UNLOCK_KEYS_VERSION) {
      return new CompanionError(t("error_update_app"), "outdated");
    }
    return new CompanionError(reply?.message ?? fallback, reply?.error ?? "failed");
  }

  #emails: { value: string[]; at: number } | undefined;

  /**
   * The emails on the user's contact card, for email fields. Cached for ten minutes: the card
   * rarely changes, and each call starts the host. Throws "needs-contacts" while the app may not
   * read Contacts, "not-installed" without the app, and "outdated" for an app from before this.
   */
  async myEmails(): Promise<string[]> {
    if (this.#emails && this.now() - this.#emails.at < 10 * 60_000) return this.#emails.value;
    let reply: HostResponse | undefined;
    try {
      reply = (await within(this.sendNative(COMPANION_HOST, { type: "my-emails" }), QUICK_MS)) as
        | HostResponse
        | undefined;
    } catch (error) {
      if (error instanceof CompanionError) throw error;
      throw new CompanionError(error instanceof Error ? error.message : String(error), "not-installed");
    }
    if (reply?.ok && Array.isArray(reply.emails)) {
      const value = reply.emails.filter((email): email is string => typeof email === "string" && email.includes("@"));
      this.#emails = { value, at: this.now() };
      return value;
    }
    if ((reply?.version ?? 1) < 2) throw new CompanionError(t("error_update_app"), "outdated");
    throw new CompanionError(reply?.message ?? t("error_contact_card"), reply?.error ?? "failed");
  }

  /** Brings the Mac app's window up, e.g. to finish its setup. */
  async openApp(): Promise<void> {
    const reply = (await within(this.sendNative(COMPANION_HOST, { type: "open-app" }), QUICK_MS)) as
      | HostResponse
      | undefined;
    if (!reply?.ok) throw new CompanionError(t("error_open_app"), "failed");
  }

  /**
   * Tells the app whether macOS lets Apple's helper start in this browser, for its list of
   * browsers. Best effort: without the app, or with one from before this, nothing happens.
   */
  async reportHelper(blocked: boolean): Promise<void> {
    if (!(await this.available())) return;
    await within(this.sendNative(COMPANION_HOST, { type: "helper-status", blocked }), QUICK_MS).catch(() => {});
  }
}

/** How many bytes a base64 string holds; -1 if it isn't base64. */
function base64Length(text: string): number {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) return -1;
  return (text.length / 4) * 3 - (text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0);
}
