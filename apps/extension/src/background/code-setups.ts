// Adding a site's verification code to a login (docs/adding-codes.md): the authenticator setups a
// tab's page showed, what can be done with each in every account, and doing it.
//
// A setup's key is worth as much as the password. It's kept in memory only (storage.session, which
// content scripts can't read), for the tab and site it was found on, for ten minutes at most; pages
// of the extension get its names, never the key.

import { otpCode, parseOtp } from "@app/otp";
import { type Accounts, itemRef, parseRef } from "../accounts/registry.ts";
import { siteMatch } from "../accounts/site-match.ts";
import type { Account, CodeLogin, OneTimeCodes } from "../accounts/types.ts";
import type { PageSetups } from "../codes/read-page.ts";
import { type CodeSetup, copyableSetup, readPastedSetup, readSetup, sameSetup, withIssuer } from "../codes/setup.ts";
import { t } from "../i18n.ts";
import type { CodeSetupView, CodeTarget } from "../messages.ts";
import { registrableSite } from "../same-site-frame.ts";
import { CANT_UNLOCK } from "./menu-offers.ts";

/** How long a setup is kept: turning two-factor sign-in on takes a minute or two. */
export const KEEP_SETUP_MS = 10 * 60_000;

interface HeldSetup {
  id: string;
  uri: string;
  /** The accounts it was handed to that can't say whether they have it: the user does. */
  handed: string[];
}

interface Held {
  site: string;
  at: number;
  setups: HeldSetup[];
}

export interface CodeSetupsState {
  /** By tab. */
  tabs: Record<string, Held>;
  /**
   * Sites with a code added in an account that lists it only once unlocked again, and how many it
   * listed there then: more means it does list the new one.
   */
  unlisted: { account: string; site: string; listed: number }[];
}

export interface CodeSetupsDeps {
  accounts: Accounts;
  load(): Promise<CodeSetupsState | undefined>;
  save(state: CodeSetupsState): Promise<void>;
  now?: () => number;
}

type Adds = Account & { oneTimeCodes: OneTimeCodes };
const keepsCodes = (account: Account): account is Adds => account.oneTimeCodes !== undefined;

export class CodeSetups {
  #state: Promise<CodeSetupsState> | undefined;

  constructor(private readonly deps: CodeSetupsDeps) {}

  // ---- what the tab's page showed

  /**
   * The page at `url` showed `found`. New ones replace those held: a site that makes another QR code
   * starts over. Without any, those found on an earlier page of the site stay.
   */
  async found(tabId: number, url: URL, found: PageSetups[]): Promise<void> {
    const setups = found.flatMap(({ uris }) => uris).flatMap((uri) => readSetup(uri) ?? []);
    if (setups.length > 0) await this.#hold(tabId, url, setups);
  }

  /** A link or key the user pasted, or the popup read from the tab's picture. False: it isn't a setup. */
  async given(tabId: number, url: URL, text: string): Promise<boolean> {
    const setup = readPastedSetup(text);
    if (setup) await this.#hold(tabId, url, [setup]);
    return setup !== undefined;
  }

  async #hold(tabId: number, url: URL, setups: CodeSetup[]): Promise<void> {
    const before = await this.#held(tabId, url);
    await this.#change((state) => {
      const kept: HeldSetup[] = [];
      for (const setup of setups) {
        const same = (other: HeldSetup) => {
          const otp = parseOtp(other.uri);
          return otp !== undefined && sameSetup(otp, setup.otp);
        };
        // a page may have the same one as a link and as a QR code
        if (kept.some(same)) continue;
        kept.push(before.find(same) ?? { id: crypto.randomUUID(), uri: setup.uri, handed: [] });
      }
      state.tabs[tabId] = { site: registrableSite(url.hostname), at: this.#now(), setups: kept };
    });
  }

  async #held(tabId: number, url: URL): Promise<HeldSetup[]> {
    const held = (await this.#load()).tabs[tabId];
    if (!held || held.site !== registrableSite(url.hostname)) return [];
    return this.#now() - held.at < KEEP_SETUP_MS ? held.setups : [];
  }

  async #setup(tabId: number, url: URL, id: string): Promise<{ held: HeldSetup; setup: CodeSetup }> {
    const held = (await this.#held(tabId, url)).find((setup) => setup.id === id);
    const setup = held && readSetup(held.uri);
    if (!held || !setup) throw new Error(t("error_setup_gone"));
    return { held, setup };
  }

  /** The tab went to `url`: another site's setups are forgotten. Closed (no `url`): all of them. */
  async tabMoved(tabId: number, url?: string): Promise<void> {
    const held = (await this.#load()).tabs[tabId];
    if (!held) return;
    if (url && URL.canParse(url) && registrableSite(new URL(url).hostname) === held.site) return;
    await this.#change((state) => {
      delete state.tabs[tabId];
    });
  }

  /** An account locked: what's held is forgotten, as every password we hold is. Its next unlock lists new codes. */
  async locked(account: string): Promise<void> {
    const { tabs, unlisted } = await this.#load();
    if (Object.keys(tabs).length === 0 && unlisted.length === 0) return;
    await this.#change((state) => {
      state.tabs = {};
      state.unlisted = state.unlisted.filter((code) => code.account !== account);
    });
  }

  // ---- what can be done with them

  /** The setups held for the tab, and what each account can do with them. */
  async views(tabId: number, url: URL): Promise<CodeSetupView[]> {
    const held = await this.#held(tabId, url);
    const views = await Promise.all(
      held.map(async ({ id, uri, handed }): Promise<CodeSetupView[]> => {
        const setup = readSetup(uri);
        if (!setup) return [];
        const targets = await this.#targets(url, setup, handed);
        return targets.length === 0 ? [] : [{ id, issuer: setup.issuer, username: setup.username, targets }];
      }),
    );
    return views.flat();
  }

  async #targets(url: URL, setup: CodeSetup, handed: string[]): Promise<CodeTarget[]> {
    const accounts = this.deps.accounts.all
      .filter(keepsCodes)
      .filter(({ status }) => !CANT_UNLOCK.includes(status.state));
    // an account that can't be read now offers nothing, and the others still do
    const lists = await Promise.all(
      accounts.map((account) =>
        handed.includes(account.id)
          ? [{ kind: "handed-over" as const, account: account.id }]
          : this.#accountTargets(account, url, setup).catch(() => []),
      ),
    );
    const targets = lists.flat();
    // copying is the same for every account that can't do more: once
    const copy = targets.find((target) => target.kind === "copy");
    return targets.filter((target) => target.kind !== "copy" || target === copy);
  }

  async #accountTargets(account: Adds, url: URL, setup: CodeSetup): Promise<CodeTarget[]> {
    const { adding } = account.oneTimeCodes;
    const { id } = account;
    if (!adding || (adding.kind === "in-app" && !(await adding.available()))) return [{ kind: "copy", account: id }];
    if (adding.kind === "direct") {
      if (!account.isUnlocked) return [{ kind: "unlock", account: id }];
      const logins = await adding.logins(url, setup.otp);
      if (logins.length === 0) return [{ kind: "new", account: id }];
      return inOrder(logins, url, setup).map(({ login, site }) => ({
        kind: directKind(login),
        account: id,
        ref: itemRef(id, login.id),
        username: login.username,
        ...(site === undefined ? {} : { site }),
      }));
    }
    if (!account.isUnlocked) return [{ kind: "hand-over", account: id }];
    const [logins, codes] = await Promise.all([
      account.logins.forPage(url),
      account.oneTimeCodes.forPage(url).catch(() => []),
    ]);
    if (logins.length === 0) return [{ kind: "hand-over", account: id }];
    const withCode = new Set(codes.map((code) => code.username.toLowerCase()));
    const listed = logins.map((login): CodeLogin => {
      return { ...login, code: withCode.has(login.username.toLowerCase()) ? "other" : "none" };
    });
    return inOrder(listed, url, setup).map(({ login, site }) => ({
      kind: login.code === "none" ? "add" : "has-code",
      account: id,
      ref: itemRef(id, login.id),
      username: login.username,
      ...(site === undefined ? {} : { site }),
    }));
  }

  // ---- doing it

  /**
   * Saves the setup in the login `ref`, or in a new one, and gives the digits to confirm it with on
   * the page: only once it's saved, as confirming it turns two-factor sign-in on.
   */
  async add(
    tabId: number,
    url: URL,
    { setup: id, account, ref, replace = false }: { setup: string; account: string; ref?: string; replace?: boolean },
  ): Promise<string> {
    const { setup } = await this.#setup(tabId, url, id);
    const { adding } = this.#account(account).oneTimeCodes;
    if (adding?.kind !== "direct") throw new Error(t("error_setup_gone"));
    await adding.add(url, {
      uri: setup.uri,
      ...(ref === undefined ? {} : { id: refIn(account, ref) }),
      username: setup.username,
      replace,
    });
    return this.#digits(setup);
  }

  /** Opens the account's app to add it, at the login `ref`'s site; whether the user does, we can't tell. */
  async handOver(
    tabId: number,
    url: URL,
    { setup: id, account, ref }: { setup: string; account: string; ref?: string },
  ): Promise<void> {
    const { setup } = await this.#setup(tabId, url, id);
    const owner = this.#account(account);
    const { adding } = owner.oneTimeCodes;
    if (adding?.kind !== "in-app") throw new Error(t("error_setup_gone"));
    await adding.open(withIssuer(setup, await savedSite(owner, url, ref)), url.hostname);
    await this.#handed(tabId, id, account);
  }

  /** The key, for the user to paste into an app that takes it no other way. */
  async copyable(tabId: number, url: URL, { setup: id, account }: { setup: string; account: string }): Promise<string> {
    const { setup } = await this.#setup(tabId, url, id);
    await this.#handed(tabId, id, account);
    return copyableSetup(setup);
  }

  async #handed(tabId: number, id: string, account: string): Promise<void> {
    await this.#change((state) => {
      const held = state.tabs[tabId]?.setups.find((setup) => setup.id === id);
      if (held && !held.handed.includes(account)) held.handed.push(account);
    });
  }

  /** The digits of a setup handed over: the user said it was added. */
  async confirmed(tabId: number, url: URL, id: string): Promise<string> {
    const { held, setup } = await this.#setup(tabId, url, id);
    const site = registrableSite(url.hostname);
    for (const account of this.deps.accounts.all) {
      const { adding } = account.oneTimeCodes ?? {};
      if (!held.handed.includes(account.id) || adding?.kind !== "in-app" || !adding.listedAfterUnlock) continue;
      const codes = account.isUnlocked ? await account.oneTimeCodes?.forPage(url).catch(() => []) : [];
      await this.#change((state) => {
        if (state.unlisted.some((code) => code.account === account.id && code.site === site)) return;
        state.unlisted.push({ account: account.id, site, listed: codes?.length ?? 0 });
      });
    }
    return this.#digits(setup);
  }

  /** It was added and filled in: nothing to keep. One handed over stays, as its account can't list it yet. */
  async filled(tabId: number, id: string): Promise<void> {
    await this.#change((state) => {
      const held = state.tabs[tabId];
      if (!held) return;
      held.setups = held.setups.filter((setup) => setup.id !== id || setup.handed.length > 0);
      if (held.setups.length === 0) delete state.tabs[tabId];
    });
  }

  /** The unlocked account with a code for the site that isn't in its `codes`, until it's unlocked again. */
  async unlistedAccount(url: URL, codes: { account: string }[]): Promise<string | undefined> {
    const site = registrableSite(url.hostname);
    const { unlisted } = await this.#load();
    return unlisted.find(
      ({ account, site: at, listed }) =>
        at === site &&
        this.deps.accounts.unlocked.some(({ id }) => id === account) &&
        codes.filter((code) => code.account === account).length <= listed,
    )?.account;
  }

  #account(id: string): Adds {
    const account = this.deps.accounts.get(id);
    if (!keepsCodes(account)) throw new Error(t("error_setup_gone"));
    return account;
  }

  async #digits(setup: CodeSetup): Promise<string> {
    return (await otpCode(setup.otp, this.#now())).code;
  }

  // ---- kept

  #load(): Promise<CodeSetupsState> {
    this.#state ??= this.deps.load().then(
      (state) => state ?? { tabs: {}, unlisted: [] },
      () => ({ tabs: {}, unlisted: [] }),
    );
    return this.#state;
  }

  async #change(change: (state: CodeSetupsState) => void): Promise<void> {
    const state = await this.#load();
    change(state);
    // what's past its time goes whenever anything changes
    for (const [tab, held] of Object.entries(state.tabs)) {
      if (this.#now() - held.at >= KEEP_SETUP_MS) delete state.tabs[tab];
    }
    await this.deps.save(state);
  }

  #now(): number {
    return this.deps.now?.() ?? Date.now();
  }
}

/** The login's id, if it's one of `account`'s. */
function refIn(account: string, ref: string): string {
  const parsed = parseRef(ref);
  if (parsed.account !== account) throw new Error(t("error_login_gone"));
  return parsed.id;
}

function directKind({ code, reprompt }: CodeLogin): "add" | "replace" | "added" | "reprompt" {
  if (code === "same") return "added";
  if (reprompt) return "reprompt";
  return code === "other" ? "replace" : "add";
}

/**
 * The login the setup names first, then the page's own before those of the domain's other sites,
 * which say where they're from. None is chosen for the user.
 */
function inOrder(logins: CodeLogin[], url: URL, { username }: CodeSetup): { login: CodeLogin; site?: string }[] {
  const named = username.toLowerCase();
  return logins
    .map((login) => {
      const { site, elsewhere } = siteMatch(login.sites, url.hostname);
      const rank = named !== "" && login.username.toLowerCase() === named ? 0 : elsewhere ? 2 : 1;
      return { rank, login, ...(elsewhere && site !== undefined ? { site } : {}) };
    })
    .sort((a, b) => a.rank - b.rank)
    .map(({ rank: _, ...rest }) => rest);
}

/** The site the app looks the login up by: the one it's saved for, or the page's domain while that's unknown. */
async function savedSite(account: Account, url: URL, ref: string | undefined): Promise<string> {
  const login =
    ref === undefined ? undefined : await account.logins.get(url, refIn(account.id, ref)).catch(() => undefined);
  return siteMatch(login?.sites, url.hostname).site ?? registrableSite(url.hostname);
}
