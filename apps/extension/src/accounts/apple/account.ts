// Apple Passwords as an Account: Apple's password helper, reached through its native host and kept
// open by Session. Everything Apple-specific about it stays in here: the 6-digit pairing code, the
// helper macOS may refuse to start, the stand-in tab its lookups use, the companion app entering
// the code after Touch ID, and macOS asking before a save, which then shows only in the logins.

import { type ApplePasswordsClient, ProtocolError, siteHost, type Transport } from "@app/protocol";
import { t } from "../../i18n.ts";
import { findOneTimeCodes, oneTimeCodeId } from "../../passwords/one-time-codes.ts";
import type { Platform } from "../../platform.ts";
import type { UnlockBy } from "../../user-check.ts";
import type {
  Account,
  AccountSettings,
  AccountState,
  AccountStatus,
  Credential,
  LoginItem,
  LoginSaving,
  LoginSearch,
  Logins,
  LoginToSave,
  OneTimeCodeItem,
  OneTimeCodes,
  PairingCodeUnlock,
  SaveChange,
  SaveOutcome,
  SettledSave,
  Tab,
} from "../types.ts";
import type { QuietConnect } from "./quiet.ts";
import { Session, type SessionState, type SessionStatus } from "./session.ts";
import { waitForLogin } from "./wait-for-login.ts";

export const APPLE_PROVIDER = "apple";

/** A login's id: its username and the first site it's saved for. */
function loginId(username: string, site: string | undefined): string {
  return JSON.stringify([username, site ?? ""]);
}

/** An id from loginId, or (from before ids had sites) a bare username. */
function parseLoginId(id: string): { username: string; site?: string } {
  try {
    const parsed: unknown = JSON.parse(id);
    if (Array.isArray(parsed) && parsed.length === 2 && parsed.every((part) => typeof part === "string")) {
      const [username, site] = parsed as [string, string];
      return site ? { username, site } : { username };
    }
  } catch {}
  return { username: id };
}

/**
 * A tab id for our own lookups. Around a save the helper sends the real tab unrequested updates
 * that list no logins; replies echo the tab id, so these can't be mistaken for ours.
 */
const PROBE_TAB = { tabId: 2 ** 31 - 1, frameId: 0 };

export interface AppleAccountDeps {
  openTransport: () => Transport;
  browserName?: string;
  /** See SessionDeps.blockedEarlier. */
  blockedEarlier?: () => Promise<string | undefined>;
  /** Whether this is Windows, where the helper lists codes per account only (see findOneTimeCodes). */
  windows?: () => Promise<boolean>;
  /** The code on Apple's window, read by the companion app after Touch ID. */
  readCode?: () => Promise<string>;
  /** Connecting without asking, with the companion app. */
  quiet?: {
    rules: QuietConnect;
    /** Has the app watch for the code window, before it's asked for. */
    watch: () => Promise<void>;
    readCode: () => Promise<string>;
  };
  /** Whether the companion app is ready to read the code. */
  touchIdReady?: () => Promise<boolean>;
  /** What macOS would ask for before the code is read. */
  asksFor?: () => Promise<UnlockBy | undefined>;
}

/**
 * The defaults on this platform. Apple's helper on Windows never asks before giving out a password,
 * so there the session ends when the PC locks unless the user says otherwise.
 */
export function appleDefaultSettings(platform: Platform): AccountSettings {
  return { lockOnScreenLock: platform === "windows", touchId: true, lockAfterMinutes: 0, passkeys: true };
}

const STATES: Record<SessionState, AccountState> = {
  "no-helper": "needs-setup",
  blocked: "unavailable",
  disconnected: "offline",
  closed: "offline",
  locked: "locked",
  "awaiting-code": "unlocking",
  unlocked: "unlocked",
};

function accountStatus({ state, error, remembered }: SessionStatus): AccountStatus {
  return { state: STATES[state], ...(error === undefined ? {} : { error }), ...(remembered ? { remembered } : {}) };
}

export class AppleAccount implements Account {
  readonly provider = APPLE_PROVIDER;
  readonly label = t("apple_passwords");
  readonly unlock: PairingCodeUnlock;
  readonly logins: Logins & { readonly saving: LoginSaving; readonly search: LoginSearch } = {
    forPage: (page, tab) => this.#logins(page, tab),
    get: (page, id) => this.#login(page, id),
    credential: (page, id, tab) => this.#credential(page, id, tab),
    // macOS asks before the helper saves anything
    saving: {
      asksFirst: true,
      // reading a password takes Touch ID; macOS skips one that's saved already
      comparesPasswords: false,
      change: (login) => this.#saveChange(login),
      save: (login, tab) => this.#save(login, tab),
    },
    // the helper lists logins by exact site only: nothing for part of a name (docs/view-all.md)
    search: {
      matches: "site",
      find: (hostname) => this.#logins(new URL(`https://${hostname}/`)),
      credential: (id, tab) => this.#foundCredential(id, tab),
    },
  };
  readonly oneTimeCodes: OneTimeCodes = {
    forPage: (url) => this.#oneTimeCodes(url),
    code: (url, id, tab) => this.#oneTimeCode(url, id, tab),
    onChanged: (listener) => {
      this.#codeListeners.add(listener);
      return () => this.#codeListeners.delete(listener);
    },
    adding: {
      kind: "in-app",
      // Windows' helper says it can too, but that hasn't been tried
      available: async () => {
        if (await this.deps.windows?.()) return false;
        return (await this.#session.connect()).canAddOneTimeCode;
      },
      open: async (uri, hostname) => (await this.#session.connect()).addOneTimeCode(uri, hostname),
      // a running helper doesn't notice a code added to a login it knew (docs/protocol.md)
      listedAfterUnlock: true,
    },
  };
  readonly #session: Session;
  /** Connected without asking the user. */
  #connectedQuietly = false;
  #connecting: Promise<void> | undefined;
  #codeListeners = new Set<() => void>();

  constructor(
    readonly id: string,
    private readonly deps: AppleAccountDeps,
  ) {
    this.#session = new Session({
      openTransport: deps.openTransport,
      ...(deps.browserName ? { browserName: deps.browserName } : {}),
      ...(deps.blockedEarlier ? { blockedEarlier: deps.blockedEarlier } : {}),
    });
    // each new connection announces its codes; listeners outlive connections
    const announcing = new WeakSet<object>();
    let wasUnlocked = false;
    this.#session.onChange(async ({ state }) => {
      // only an open session ending: pairing goes through other states on its way
      if (wasUnlocked && state !== "unlocked") this.#connectedQuietly = false;
      wasUnlocked = state === "unlocked";
      if (state !== "unlocked") return;
      void deps.quiet?.rules.locked(false).catch(() => {});
      const client = await this.#session.unlockedClient().catch(() => undefined);
      if (!client || announcing.has(client)) return;
      announcing.add(client);
      client.onOneTimeCodeAvailable(() => {
        for (const listener of this.#codeListeners) listener();
      });
    });
    this.unlock = this.#pairingCodeUnlock();
  }

  get status(): AccountStatus {
    return accountStatus(this.#session.status);
  }

  get isUnlocked(): boolean {
    return this.#session.isUnlocked;
  }

  onChange(listener: (status: AccountStatus) => void): () => void {
    return this.#session.onChange((status) => listener(accountStatus(status)));
  }

  async connect(options: { retry?: boolean } = {}): Promise<void> {
    await this.#session.connect(options);
  }

  /** Closing the port makes Apple's helper exit and forget the key. */
  lock(): void {
    this.#session.lock();
  }

  /** Locked by the user, or with the computer: unlocking asks again, however macOS fills. */
  stayLocked(): void {
    void this.deps.quiet?.rules.locked(true).catch(() => {});
  }

  /**
   * Apple names logins by username within a site, and offers a whole domain's: the same username
   * saved on two subdomains is two logins, so the id carries the site too.
   */
  async #logins({ hostname }: URL, tab: Tab = PROBE_TAB): Promise<LoginItem[]> {
    const client = await this.#session.unlockedClient();
    const logins = await client.getLogins(hostname, tab);
    await this.#noteAsking(client.asksBeforeFilling);
    return logins.map(({ username, sites }) => ({
      id: loginId(username, sites[0]),
      username,
      sites,
    }));
  }

  /**
   * What the helper says about macOS asking before each fill decides whether the next connection
   * asks. Connected unasked, and it doesn't any more (turned off since)? Then nobody was asked at
   * all: locked, before a password can be read.
   */
  async #noteAsking(asks: boolean | undefined): Promise<void> {
    const rules = this.deps.quiet?.rules;
    if (asks === undefined || !rules) return;
    await rules.asksAtFill(asks);
    if (asks || !this.#connectedQuietly) return;
    this.lock();
    throw new ProtocolError("not paired", "closed");
  }

  /** There's nothing to look up: the id says it all. */
  async #login(_page: URL, id: string): Promise<LoginItem | undefined> {
    const { username, site } = parseLoginId(id);
    return { id, username, ...(site ? { sites: [site] } : {}) };
  }

  async #credential({ hostname }: URL, id: string, tab: Tab): Promise<Credential | undefined> {
    const client = await this.#session.unlockedClient();
    const { username, site } = parseLoginId(id);
    return client.getPassword(hostname, username, tab, site);
  }

  /** A found login's password, read for the site its id names, where it's saved. */
  async #foundCredential(id: string, tab: Tab): Promise<Credential | undefined> {
    const { username, site } = parseLoginId(id);
    const hostname = site ? siteHost(site) : "";
    if (!hostname) return undefined;
    const client = await this.#session.unlockedClient();
    return client.getPassword(hostname, username, tab, site);
  }

  async #oneTimeCodes(url: URL): Promise<OneTimeCodeItem[]> {
    const client = await this.#session.unlockedClient();
    return (await this.#codes(client, url)).map((code) => ({
      id: oneTimeCodeId(code),
      username: code.username,
      domain: code.domain,
    }));
  }

  async #oneTimeCode(url: URL, id: string, tab: Tab): Promise<string | undefined> {
    const client = await this.#session.unlockedClient();
    const chosen = (await this.#codes(client, url)).find((code) => oneTimeCodeId(code) === id);
    if (!chosen) throw new Error(t("error_code_gone"));
    return client.currentOneTimeCode(chosen, [url.href], tab);
  }

  /**
   * A saved login's password can't be read without Touch ID, so a saved username is an "update":
   * macOS doesn't ask about a password it has already. Without a username macOS asks for one, so
   * it's a new login.
   */
  async #saveChange(login: LoginToSave): Promise<SaveChange> {
    const saved = this.#saved(await this.#usernames(login.hostname), login.username);
    return saved === undefined ? { kind: "new" } : { kind: "update", username: saved };
  }

  /**
   * Hands the login to Apple's helper; macOS asks the user, and the helper never says how that
   * went. A new login shows up in the site's logins once saved; a changed password doesn't show,
   * so it's assumed saved.
   */
  async #save(login: LoginToSave, { tabId }: Tab): Promise<SaveOutcome> {
    const before = await this.#usernames(login.hostname);
    const client = await this.#session.unlockedClient();
    await client.savePassword(login, { tabId, frameId: 0 });
    const saved = this.#saved(before, login.username);
    if (saved !== undefined) return { status: "saved", username: saved, confirmed: false };
    let settling: Promise<SettledSave> | undefined;
    const settle = async (): Promise<SettledSave> => {
      const lookup = () => this.#usernames(login.hostname);
      // without a username, it's the one the user typed into macOS's Save dialog
      const username = await waitForLogin(lookup, login.username, before);
      return username === undefined ? { status: "not-saved" } : { status: "saved", username, confirmed: true };
    };
    return {
      status: "asking",
      settle: () => {
        settling ??= settle();
        return settling;
      },
    };
  }

  async #usernames(hostname: string): Promise<string[]> {
    const client = await this.#session.unlockedClient();
    return (await client.getLogins(hostname, PROBE_TAB)).map((login) => login.username);
  }

  /** The saved login `username` names, as saved (any case); none for an empty one. */
  #saved(usernames: string[], username: string): string | undefined {
    if (username === "") return undefined;
    const lower = username.toLowerCase();
    return usernames.find((name) => name.toLowerCase() === lower);
  }

  async openApp(url?: string): Promise<void> {
    const client = await this.#session.connect();
    client.openPasswordsApp(url);
  }

  /** The codes for a page, asked for a stand-in tab, like logins (see PROBE_TAB). */
  async #codes(client: ApplePasswordsClient, url: URL) {
    const windows = (await this.deps.windows?.()) ?? false;
    const usernames = async () => (await this.#logins(url)).map((login) => login.username);
    return findOneTimeCodes(client, [url.href], PROBE_TAB, windows, usernames);
  }

  /** Pairs without asking the user. The popup and a menu asking at once share it. */
  #connectQuietly(): Promise<void> {
    this.#connecting ??= this.#pairQuietly().finally(() => {
      this.#connecting = undefined;
    });
    return this.#connecting;
  }

  async #pairQuietly(): Promise<void> {
    const { quiet } = this.deps;
    if (!quiet) return;
    // the app looks for the browser's helper, so that has to run first
    await this.#session.connect();
    try {
      await quiet.watch();
      await this.#session.requestNewCode();
      const code = await quiet.readCode();
      // before it's unlocked: what's listed right then counts already
      this.#connectedQuietly = true;
      await this.#session.verifyCode(code);
    } catch (error) {
      this.#connectedQuietly = false;
      // one to type instead, on screen this time
      await this.#session.requestNewCode().catch(() => {});
      throw error;
    }
  }

  #pairingCodeUnlock(): PairingCodeUnlock {
    const session = this.#session;
    const { readCode, touchIdReady, asksFor, quiet } = this.deps;
    return {
      kind: "pairing-code",
      digits: 6,
      requestCode: (fresh) => (fresh ? session.requestNewCode() : session.requestCode()),
      verifyCode: (code) => session.verifyCode(code),
      ...(touchIdReady ? { touchIdReady } : {}),
      ...(asksFor ? { asksFor } : {}),
      ...(quiet ? { quietly: () => quiet.rules.allowed() } : {}),
      ...(readCode
        ? {
            unlockWithTouchId: async () => {
              if (session.isUnlocked) return;
              if (await quiet?.rules.allowed()) return this.#connectQuietly();
              // fresh, like typing the code: one asked for earlier may be valid still, but its window closed
              await session.requestNewCode();
              const code = await readCode();
              try {
                await session.verifyCode(code);
              } catch (error) {
                // a wrong code burns the challenge; put a fresh one on screen for typing instead
                await session.requestNewCode().catch(() => {});
                throw error;
              }
            },
          }
        : {}),
    };
  }
}
