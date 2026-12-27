// What a field's inline menu (and the popup's list for a tab) offers: logins, a new password,
// verification codes, cards, email suggestions, or unlocking or setting up first. Decided from the
// settings, the accounts' state and what the tab remembers (see TabMemory); the background asks
// here and hands the answer on.

import { type Accounts, type LoginRef, parseRef, siteUrl } from "../accounts/registry.ts";
import type { Account, AccountState } from "../accounts/types.ts";
import type { ICloudAliases } from "../aliases/icloud/provider.ts";
import type { FieldKind } from "../autofill/fields.ts";
import type { Companion } from "../companion.ts";
import { t } from "../i18n.ts";
import type {
  AutofillStatus,
  ContactEmailsState,
  EmailSuggestions,
  GeneratedPasswords,
  HideMyEmailState,
  NewPasswordContext,
  OneTimeCodesResult,
  Settings,
} from "../messages.ts";
import {
  allowsSpecialCharacters,
  generatePassword,
  PasswordRulesError,
  type Suggestion,
} from "../passwords/generate.ts";
import { oneTimeCodeViews } from "../passwords/one-time-codes.ts";
import { withSiteRules } from "../passwords/site-rules.ts";
import { fillableUrl, isInsecure } from "../url-policy.ts";
import type { CodeSetups } from "./code-setups.ts";
import type { LastUsed } from "./last-used.ts";
import type { TabMemory } from "./tab-memory.ts";

/** States in which an account can't be unlocked: not set up, or not allowed here. */
export const CANT_UNLOCK: readonly AccountState[] = ["needs-setup", "unavailable"];

/** Accounts that can be unlocked here (set up, and not refused by the system). */
export const unlockable = ({ status }: Pick<Account, "status">) => !CANT_UNLOCK.includes(status.state);

export interface MenuOffersDeps {
  accounts: Accounts;
  memory: Pick<TabMemory, "linkedLogin" | "chosenLogin" | "signedInAs" | "accountFor">;
  /** The login last filled on each site, listed first. */
  lastUsed: Pick<LastUsed, "lastOf">;
  /** The authenticator setups the tab's page showed (docs/adding-codes.md). */
  setups: Pick<CodeSetups, "views" | "unlistedAccount">;
  settings(): Promise<Settings>;
  companion: Pick<Companion, "state" | "myEmails" | "canCreateHideMyEmail">;
  aliases: Pick<ICloudAliases, "state">;
  /** Whether the user allowed what Hide My Email needs (Firefox asks for permissions). */
  hideMyEmailConsent(): Promise<boolean>;
  /** The address a tab's fills are for: its page's, or its sign-in frame's (undefined: not fillable). */
  tabUrl(tabId: number): Promise<URL | undefined>;
}

/**
 * The logins of the first of `accounts` that's saved: under that username, or else the only one it
 * can be short for ("me" for me@gmail.com, or the other way around).
 */
function loginsNamed(logins: LoginRef[], accounts: readonly string[]): LoginRef[] {
  const name = (username: string) => username.trim().toLowerCase();
  const local = (username: string) => username.split("@")[0];
  for (const account of accounts.map(name)) {
    if (!account) continue;
    const same = logins.filter(({ username }) => name(username) === account);
    if (same.length > 0) return same;
    const short = logins.filter(({ username }) => {
      const saved = name(username);
      return saved.includes("@") !== account.includes("@") && local(saved) === local(account);
    });
    if (new Set(short.map(({ username }) => name(username))).size === 1) return short;
  }
  return [];
}

export class MenuOffers {
  constructor(private readonly deps: MenuOffersDeps) {}

  /**
   * What the field gets, on the page at `pageUrl` in `tabId`. `unsure`: a password field that may
   * be a sign-up's (it may offer a new password too). `signIn`: an email field that may sign in.
   */
  async forField(
    tabId: number,
    pageUrl: string,
    kind: FieldKind,
    unsure = false,
    signIn = false,
  ): Promise<Pick<AutofillStatus, "show" | "orGenerate">> {
    const { show } = await this.#menuToShow(tabId, pageUrl, kind, signIn);
    if (show === "none") return { show };
    const orGenerate = kind === "login" && unsure && (await this.deps.settings()).generatePasswords;
    return { show, ...(orGenerate ? { orGenerate } : {}) };
  }

  /** Minimal mode: whether each field would get a menu, so it gets the icon that opens one. */
  async icons(tabId: number, pageUrl: string, fields: { kind: FieldKind; signIn: boolean }[]): Promise<boolean[]> {
    if (!(await this.deps.settings()).minimalMode) return fields.map(() => false);
    // a page has a few kinds of fields: ask once for each
    const answers = new Map<string, Promise<boolean>>();
    return Promise.all(
      fields.map(({ kind, signIn }) => {
        const key = `${kind} ${signIn}`;
        let answer = answers.get(key);
        if (!answer) {
          answer = this.#menuToShow(tabId, pageUrl, kind, signIn).then(({ show }) => show !== "none");
          answers.set(key, answer);
        }
        return answer;
      }),
    );
  }

  async #menuToShow(tabId: number, pageUrl: string, kind: FieldKind, signIn: boolean): Promise<AutofillStatus> {
    const { accounts, companion } = this.deps;
    const url = fillableUrl(pageUrl);
    const settings = await this.deps.settings();
    if (!url) return { show: "none" };
    // "when signing in" covers login fields, "when signing up" new-password and email fields
    // (an email field that may sign in lists the site's saved logins too, "when signing in")
    const enabled =
      kind === "login"
        ? settings.inlineMenu
        : kind === "one-time-code"
          ? settings.oneTimeCodes
          : kind === "card"
            ? settings.cards
            : kind === "email"
              ? settings.generatePasswords || (signIn && settings.inlineMenu)
              : settings.generatePasswords;
    if (!enabled) return { show: "none" };
    // a card never goes over plain http (docs/local-http.md)
    if (kind === "card") return isInsecure(url) ? { show: "none" } : this.#cardsToShow();
    if (kind === "email") {
      // Hide My Email works without a password manager, so it's offered even while locked
      const suggests =
        settings.generatePasswords &&
        (settings.hideMyEmail ||
          settings.hideMyEmailHint ||
          (settings.companionEmailsHint && (await companion.state()) !== "unavailable") ||
          ["ready", "needs-setup"].includes(await companion.state()));
      // a menu with nothing to offer closes itself
      const fills = signIn && settings.inlineMenu && ((await this.#connectedUnlocked()) || this.#canUnlock());
      return { show: suggests || fills ? "email" : "none" };
    }
    // "needs-setup" too: the user may have just run the setup. Never "unavailable": only the user
    // retries those (for Apple, each try leaves a crash report on the Mac)
    await accounts.connect(["offline", "needs-setup"]);
    // an authenticator setup on the page: what can be done with it, unlocking included
    // (with no account to add it to, the field offers setting one up, below)
    const canAdd = accounts.anyUnlocked || accounts.all.some(unlockable);
    if (kind === "one-time-code" && canAdd && (await this.#setups(tabId)).length > 0) return { show: "codes" };
    if (!accounts.anyUnlocked) {
      if (accounts.all.some(unlockable)) return { show: "locked" };
      // an unlock button that can't work helps nobody; the toolbar badge and popup explain it
      const toSetUp =
        accounts.all.length === 0 || accounts.all.some((account) => account.status.state === "needs-setup");
      if (!toSetUp) return { show: "none" };
      return { show: "setup" };
    }
    // saving needs the session, so new passwords are offered only once unlocked
    if (kind === "new-password") return { show: "generate" };
    // many code fields want a code sent by SMS or email: offer only codes an account has
    if (kind === "one-time-code") {
      const codes = await this.oneTimeCodes(tabId).catch(() => undefined);
      return { show: codes && (codes.codes.length > 0 || codes.unlockAgain) ? "codes" : "none" };
    }
    // shown even without saved logins: the menu then says so, every time, not only after unlocking
    return { show: "logins" };
  }

  /**
   * What a payment form's field shows: the saved cards, or unlocking an account that has some. Only
   * accounts that keep cards count (Apple Passwords doesn't), and a form is left alone when there's
   * no card to offer: most people pay with cards they never saved.
   */
  async #cardsToShow(): Promise<AutofillStatus> {
    const { accounts } = this.deps;
    if (!accounts.holdsCards) return { show: "none" };
    await Promise.all(
      accounts.all
        .filter((account) => account.cards && account.status.state === "offline")
        .map((account) => account.connect().catch(() => {})),
    );
    if (accounts.unlocked.some((account) => account.cards)) {
      const cards = await accounts.cards().catch(() => []);
      if (cards.length > 0) return { show: "cards" };
    }
    const locked = await accounts.lockedWithCards(unlockable);
    return { show: locked.length > 0 ? "locked" : "none" };
  }

  /** Whether an account is unlocked, reconnecting first those whose connection was lost. */
  async #connectedUnlocked(): Promise<boolean> {
    await this.deps.accounts.connect();
    return this.deps.accounts.anyUnlocked;
  }

  /**
   * Whether unlocking can work: as for login fields, not for an account the system won't let us
   * use, nor before this browser is set up (an email field doesn't ask for that: its other
   * suggestions work without).
   */
  #canUnlock(): boolean {
    return this.deps.accounts.all.some(unlockable);
  }

  // ---- logins

  /**
   * The tab's logins: a login of another site linked to the tab first, then the one chosen on
   * this sign-in's previous step, then the account the page says it's for (`pageAccounts`, the
   * likeliest first), then the one last filled on the site, then the rest.
   *
   * What the page says only changes the order, never how many the menu shows: its height would tell
   * the page whether the account it named is saved.
   */
  async logins(
    tabId: number,
    pageAccounts: readonly string[] = [],
  ): Promise<{
    hostname?: string;
    logins: LoginRef[];
    chosen?: string;
    linked?: string;
    lastUsed?: string;
    insecure?: true;
  }> {
    const url = await this.deps.tabUrl(tabId);
    if (!url) return { logins: [] };
    const listed = await this.#lastUsedFirst(url, await this.deps.accounts.logins(url, { tabId }));
    const named = loginsNamed(listed.logins, pageAccounts);
    let logins = [...named, ...listed.logins.filter((login) => !named.includes(login))];
    const linked = this.deps.memory.linkedLogin(tabId, url.hostname);
    if (linked) {
      const { thisSite: _, ...login } = linked;
      logins = [login, ...logins.filter(({ ref }) => ref !== linked.ref)];
    }
    const current = this.deps.memory.chosenLogin(url.hostname, tabId);
    const chosen = logins.find(({ ref }) => ref === current?.ref);
    // the page went on with another account than the one chosen: that one takes its place (one in
    // the same part of the menu, so its height stays)
    const instead =
      chosen && chosen.ref !== linked?.ref && !named.includes(chosen)
        ? named.find((login) => login.elsewhere === chosen.elsewhere)
        : undefined;
    const first = instead ?? chosen;
    return {
      hostname: url.hostname,
      logins: first ? [first, ...logins.filter((login) => login !== first)] : logins,
      ...(first ? { chosen: first.ref } : {}),
      ...(linked ? { linked: linked.ref } : {}),
      ...(listed.lastUsed !== undefined ? { lastUsed: listed.lastUsed } : {}),
      ...(isInsecure(url) ? { insecure: true as const } : {}),
    };
  }

  /** The site's logins with the one last filled there first, and its ref (none: as they were). */
  async #lastUsedFirst(url: URL, logins: LoginRef[]): Promise<{ logins: LoginRef[]; lastUsed?: string }> {
    const ref = await this.deps.lastUsed
      .lastOf(
        url.hostname,
        logins.map((login) => login.ref),
      )
      .catch(() => undefined);
    const last = logins.find((login) => login.ref === ref);
    if (!last) return { logins };
    return { logins: [last, ...logins.filter((login) => login !== last)], lastUsed: last.ref };
  }

  // ---- new passwords

  /**
   * Passwords for a new-password field, following the site's rules (the field's, else Apple's
   * list of known sites). Only a form that asks for no username at all (a reset, a change of
   * password) gets a guess at whose it is; a sign-up's empty email field is the user's to fill.
   */
  async passwords(
    context: NewPasswordContext,
    url: URL | undefined,
  ): Promise<GeneratedPasswords | { unavailable: string }> {
    const guess = !context.username && !context.asksForUsername && url;
    const account = guess ? await this.deps.memory.accountFor(url.hostname).catch(() => undefined) : undefined;
    const rules = url ? withSiteRules(context.rules, url.hostname) : context.rules;
    let strong: Suggestion;
    try {
      strong = generatePassword("strong", rules);
    } catch (error) {
      if (error instanceof PasswordRulesError) return { unavailable: error.message };
      throw error;
    }
    const passwords: GeneratedPasswords = { strong, ...(account ? { account } : {}) };
    // an alternative only when it can differ: a site's digits-only PIN is offered once
    if (allowsSpecialCharacters(rules)) {
      try {
        passwords.alphanumeric = generatePassword("alphanumeric", rules);
      } catch (error) {
        // the site needs a special character: an alternative without would be turned down
        if (!(error instanceof PasswordRulesError)) throw error;
      }
    }
    return passwords;
  }

  // ---- verification codes

  /** The tab's verification codes, without digits: the account just signed in with first. */
  async oneTimeCodes(tabId: number): Promise<OneTimeCodesResult> {
    const url = await this.deps.tabUrl(tabId);
    if (!url) return { codes: [] };
    const setups = await this.#setups(tabId);
    // a setup can be added while everything's locked: no saved codes to list then
    const list = setups.length === 0 || this.deps.accounts.anyUnlocked;
    const codes = list
      ? [...(await this.#linkedCodes(tabId, url.hostname)), ...(await this.deps.accounts.oneTimeCodes(url))]
      : [];
    const current = this.deps.memory.signedInAs(tabId, url.hostname);
    const unlockAgain = setups.length === 0 ? await this.deps.setups.unlistedAccount(url, codes) : undefined;
    return {
      hostname: url.hostname,
      codes: oneTimeCodeViews(
        codes.map(({ ref, username, domain }) => ({ id: ref, username, domain })),
        current,
      ),
      ...(current ? { signedInAs: current } : {}),
      ...(setups.length > 0 ? { setups } : {}),
      ...(unlockAgain !== undefined ? { unlockAgain } : {}),
    };
  }

  /** What can be done with the authenticator setups the tab's page showed. */
  async #setups(tabId: number) {
    const url = await this.deps.tabUrl(tabId);
    return url ? this.deps.setups.views(tabId, url).catch(() => []) : [];
  }

  /**
   * The digits of the tab's code `id`, current now: macOS asks for Touch ID first, so there's no
   * timeout. Returned with the origin they're for, which a fill must still be on.
   */
  async oneTimeCodeDigits(tabId: number, id: string): Promise<{ origin: string; code: string }> {
    const url = await this.deps.tabUrl(tabId);
    if (!url) throw new Error(t("menu_couldnt_fill"));
    // a code of the login linked to the tab is saved for that login's site
    const linkedSite = this.deps.memory.linkedLogin(tabId, url.hostname)?.site;
    const isLinked = linkedSite && (await this.#linkedCodes(tabId, url.hostname)).some(({ ref }) => ref === id);
    const code = await this.deps.accounts.oneTimeCode(isLinked ? siteUrl(linkedSite) : url, id, { tabId });
    if (!code) throw new Error(t("error_couldnt_get_code"));
    return { origin: url.origin, code };
  }

  /** The codes of the login linked to the tab: saved for its site, under its username. */
  async #linkedCodes(tabId: number, hostname: string) {
    const linked = this.deps.memory.linkedLogin(tabId, hostname);
    if (!linked?.site) return [];
    const codes = await this.deps.accounts.oneTimeCodes(siteUrl(linked.site)).catch(() => []);
    const account = parseRef(linked.ref).account;
    return codes.filter((code) => code.account === account && code.username === linked.username);
  }

  // ---- email fields

  /** What email fields offer: the site's saved logins first, then Hide My Email, the user's own emails below. */
  async emailSuggestions(tabId: number, withLogins = false): Promise<EmailSuggestions> {
    const settings = await this.deps.settings();
    const off = { state: "off" } as const;
    const [hme, contacts, logins] = await Promise.all([
      settings.generatePasswords ? this.#hideMyEmailState(tabId, settings) : off,
      settings.generatePasswords ? this.#contactEmailsState(settings) : off,
      withLogins && settings.inlineMenu ? this.#savedLogins(tabId) : undefined,
    ]);
    return { hideMyEmail: hme, contacts, ...(logins ? { logins } : {}) };
  }

  /**
   * The usernames saved for the tab's site (none, too: the menu then says so), or "locked" if they
   * can't be listed until unlocked.
   */
  async #savedLogins(tabId: number): Promise<EmailSuggestions["logins"]> {
    if (!(await this.#connectedUnlocked())) return this.#canUnlock() ? { state: "locked" } : undefined;
    const url = await this.deps.tabUrl(tabId);
    if (!url) return undefined;
    try {
      const listed = await this.#lastUsedFirst(url, await this.deps.accounts.logins(url, { tabId }));
      return { state: "ready", hostname: url.hostname, ...listed };
    } catch {
      return undefined;
    }
  }

  async #hideMyEmailState(tabId: number, settings: Settings): Promise<HideMyEmailState> {
    if (!settings.hideMyEmail || !(await this.deps.hideMyEmailConsent())) {
      return { state: settings.hideMyEmailHint ? "hint" : "off" };
    }
    const url = await this.deps.tabUrl(tabId);
    if (!url) return { state: "off" };
    const alias = await this.deps.aliases.state(url.hostname);
    if (alias.state === "needs-upgrade") return { state: "needs-icloud-plus" };
    if (alias.state === "ready") return alias;
    // Apple's own sheet, in the companion app, needs no sign-in in this browser, nor icloud.com
    const sheet = await this.deps.companion.canCreateHideMyEmail();
    return sheet ? { ...alias, sheet } : alias;
  }

  async #contactEmailsState(settings: Settings): Promise<ContactEmailsState> {
    const { companion } = this.deps;
    const app = await companion.state();
    if (app === "unavailable") return { state: "off" };
    if (app === "not-installed") return { state: settings.companionEmailsHint ? "hint" : "off" };
    if (!settings.suggestEmails) return { state: "off" };
    // the app answers only a browser running Apple's helper (anything else could be a program
    // reading Contacts through it), so make sure ours is: connecting starts it, without pairing
    await this.deps.accounts.connect();
    try {
      return { state: "ready", emails: await companion.myEmails() };
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "needs-contacts") return { state: "needs-contacts" };
      // an older app, or the agent isn't running: offer nothing rather than an error
      return { state: "off" };
    }
  }
}
