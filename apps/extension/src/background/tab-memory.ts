// What the background remembers about each tab between the page's events, in memory only: passwords
// generated and filled, logins and cards sent with a form until the page moves on (then offered for
// saving), the login chosen on a sign-in's first step, the account just signed in with, a login of
// another site linked to the tab, the account a card was filled from.
//
// The background feeds it the browser's events as they come (a form sent, the tab loading, an
// account locking), in whatever order they arrive; everything here is decided from those alone.

import type { FoundLogin } from "../accounts/registry.ts";
import { parseRef } from "../accounts/registry.ts";
import type { Card, SettledSave } from "../accounts/types.ts";
import { t } from "../i18n.ts";
import type { GeneratedPasswords, SignInState } from "../messages.ts";
import { registrableSite } from "../same-site-frame.ts";
import { NOT_SAVED, offerSave, type SavePrompt, settled } from "../saving/offer-save.ts";
import { asksAbout, type SavePlan, type Saving } from "../saving/plan.ts";
import { fillableUrl } from "../url-policy.ts";

/** How long a sent login (or card) waits for the page to move on before it's forgotten. */
export const SENT_LOGIN_MS = 60_000;
/** How long a login chosen on a sign-in's first step (or the account signed in with) is remembered. */
export const CHOSEN_LOGIN_MS = 10 * 60_000;
/** The content script may not be listening yet right after a page loads: it's asked this often. */
export const SIGN_IN_STATE_RETRY_MS = 400;
const SIGN_IN_STATE_ATTEMPTS = 5;

/** A generated password filled into a tab, until the password manager has it. */
interface GeneratedLogin {
  hostname: string;
  password: string;
  /** Saved with this username when the form has none (see GeneratedPasswords.account). */
  account?: string;
  /** "unsaved": not asked yet, or the user declined; "saving": the user is being asked. */
  state: "unsaved" | "saving" | "saved";
  /** The username it was (or is being) saved with. */
  username?: string;
  /** The username in the form, as the user types it. */
  formUsername: string;
  /** Whether the password manager was asked already: once per generated password. */
  asked: boolean;
  /** The frame it was filled in. */
  frameId: number;
}

/** A login sent with a form (not a generated one), until the page moves on and it's saved (or dropped). */
interface SentLogin {
  hostname: string;
  password: string;
  /** The account to save it as: its spelling in the password manager if saved there; undefined when unknown. */
  saveAs: Promise<string | undefined>;
  /** The page is being asked whether the sign-in went through (the field went away while the tab navigated). */
  checking: boolean;
  /** The frame it was sent from. */
  frameId: number;
}

/** A filled password the password manager may not have, for the popup to show. */
export interface UnconfirmedPassword {
  id: string;
  hostname: string;
  username: string;
  password: string;
}

/** The account a login from the popup's list went to; of all, the one that asks about it itself. */
function savedIn(plan: SavePlan): string {
  if (plan.step === "none") return "";
  if (plan.step === "all") return (plan.rows.find((row) => row.check === "unsure") ?? plan.rows[0])?.to.name ?? "";
  return (plan.step === "saved" ? plan.in : plan.to).name;
}

export interface TabMemoryDeps {
  saving: Saving;
  /** The usernames saved for a site, across accounts. */
  usernames(hostname: string): Promise<string[]>;
  /** Whether the user lets cards be saved (the settings). */
  cardsOn(): Promise<boolean>;
  /** Asks the user on the tab's page (see SaveCards). */
  prompt(tabId: number): SavePrompt;
  /** Asks the tab's page whether the sign-in went through; undefined when nothing answers. */
  signInState(tabId: number, frameId: number): Promise<SignInState | undefined>;
  /** Asks the frame for the username next to its generated password now; undefined when it can't say. */
  formUsername(tabId: number, frameId: number, password: string): Promise<string | undefined>;
  /** Tells the frame its generated password is saved. */
  tellSaved(tabId: number, frameId: number, password: string): void;
}

export class TabMemory {
  // Passwords generated for open menus (by tab and menu nonce), and the one filled per tab.
  readonly #forMenu = new Map<string, GeneratedPasswords>();
  readonly #generated = new Map<number, GeneratedLogin>();
  // Filled passwords the password manager may not have (not saved yet, declined, or an update that
  // can't be confirmed), kept in memory until the session ends for the popup to show.
  readonly #unconfirmed: UnconfirmedPassword[] = [];
  // Logins chosen on a username-only step, by hostname: a sign-in's next step (the password, same
  // tab) lists it alone, and a password reset (any tab: the link opens a new one) saves for it.
  // Only the username (and the login's ref) is kept, briefly, and forgotten once used: rather no
  // guess than a stale one.
  readonly #chosen = new Map<string, { username: string; ref: string; tabId: number; at: number }>();
  // The account just signed in with, by tab: a sign-in's verification step lists its code first.
  readonly #signedIn = new Map<number, { hostname: string; username: string; at: number }>();
  // A login of another site filled from the popup's search, after the user said so, by tab
  // (docs/view-all.md): the tab's later steps on that page's site offer it, and its codes, without
  // asking again. Forgotten with the tab, when it moves to another site, or when an account locks.
  readonly #linked = new Map<number, { site: string; login: FoundLogin }>();
  readonly #sentLogins = new Map<number, SentLogin>();
  // Each is the card once the settings allow saving it, or undefined.
  readonly #sentCards = new Map<number, Promise<{ hostname: string; card: Card } | undefined>>();
  // The account a card was just filled from, by tab: of several that have it, that one is updated
  readonly #filledCards = new Map<number, { account: string; at: number }>();

  constructor(private readonly deps: TabMemoryDeps) {}

  /** Whether it has a password the password manager may not have: a restart would lose it. */
  get keepsPasswords(): boolean {
    return this.#unconfirmed.length > 0 || this.#generated.size > 0 || this.#sentLogins.size > 0;
  }

  /** Forgets everything: an account locked. */
  forgetAll() {
    this.#sentLogins.clear();
    this.#sentCards.clear();
    this.#filledCards.clear();
    this.#chosen.clear();
    this.#signedIn.clear();
    this.#linked.clear();
    this.#unconfirmed.length = 0;
    this.#generated.clear();
    this.#forMenu.clear();
  }

  tabClosed(tabId: number) {
    this.#sentLogins.delete(tabId);
    this.#sentCards.delete(tabId);
    this.#filledCards.delete(tabId);
    this.#signedIn.delete(tabId);
    this.#linked.delete(tabId);
    this.#generated.delete(tabId);
    for (const key of this.#forMenu.keys()) if (key.startsWith(`${tabId}:`)) this.#forMenu.delete(key);
  }

  /**
   * The tab navigated or changed URL. With a generated password, the page moved on: it's offered
   * for saving. A sent login or card is saved once the next page has loaded, unless that page asks
   * for it again. Resolves once whatever this started is done.
   */
  async tabUpdated(tabId: number, change: { url?: string; status?: string }): Promise<void> {
    const work: Promise<void>[] = [];
    const generated = this.#generated.get(tabId);
    if (generated && !generated.asked && (change.url || change.status === "loading")) {
      work.push(this.#generatedMovedOn(tabId, generated));
    }
    if (change.status === "complete" && this.#sentLogins.has(tabId)) work.push(this.#saveSentLogin(tabId));
    if (change.status === "complete" && this.#sentCards.has(tabId)) work.push(this.#saveSentCard(tabId));
    // a link holds on its site only (a bank's sign-in may move between hosts of one site)
    const link = this.#linked.get(tabId);
    if (change.url && link) {
      const url = fillableUrl(change.url);
      if (!url || registrableSite(url.hostname) !== link.site) this.#linked.delete(tabId);
    }
    await Promise.all(work);
  }

  // ---- generated passwords

  /** Passwords generated for a menu, for the user to pick from. */
  generatedForMenu(tabId: number, nonce: string, passwords: GeneratedPasswords) {
    this.#forMenu.set(`${tabId}:${nonce}`, passwords);
  }

  menuPasswords(tabId: number, nonce: string): GeneratedPasswords | undefined {
    return this.#forMenu.get(`${tabId}:${nonce}`);
  }

  /** A generated password was filled. Until the password manager has it, the popup keeps it. */
  generatedFilled(
    tabId: number,
    filled: { hostname: string; password: string; account?: string | undefined; username: string; frameId: number },
  ) {
    const previous = this.#generated.get(tabId);
    if (previous) this.#forget(previous.password);
    const { hostname, password, account, username, frameId } = filled;
    this.#generated.set(tabId, {
      hostname,
      password,
      ...(account ? { account } : {}),
      state: "unsaved",
      formUsername: username,
      asked: false,
      frameId,
    });
    this.#unconfirmed.push({ id: crypto.randomUUID(), hostname, username: username || (account ?? ""), password });
  }

  /** The generated password filled into the tab, while it's on the site it was filled on. */
  filledPassword(tabId: number, hostname: string | undefined): string | undefined {
    const generated = this.#generated.get(tabId);
    return generated?.hostname === hostname ? generated?.password : undefined;
  }

  /** The username next to the generated password, as the user types it, on the page at `hostname`. */
  generatedUsername(tabId: number, hostname: string | undefined, username: string) {
    const generated = this.#generated.get(tabId);
    if (generated && hostname === generated.hostname) generated.formUsername = username;
  }

  /** The generated password's field went away: the page moved on with it. */
  generatedFormGone(tabId: number, hostname: string | undefined, username: string): Promise<void> {
    this.generatedUsername(tabId, hostname, username);
    return this.#saveGenerated(tabId, username);
  }

  /**
   * The tab moved on with a generated password. The page is asked for the form's username first:
   * one changed just before (the user fixed the email, then clicked Create) may not have reached
   * us yet. A page that's gone already can't say: then it's the one it last told.
   */
  async #generatedMovedOn(tabId: number, generated: GeneratedLogin) {
    const { frameId, password } = generated;
    const now = await this.deps.formUsername(tabId, frameId, password).catch(() => undefined);
    if (this.#generated.get(tabId) !== generated) return;
    if (now !== undefined) generated.formUsername = now;
    await this.#saveGenerated(tabId, generated.formUsername);
  }

  /**
   * The page moved on with a generated password: offer, once, to save it with the form's username.
   * Until a save is confirmed, the password stays in the popup's list.
   */
  async #saveGenerated(tabId: number, username: string) {
    const generated = this.#generated.get(tabId);
    if (!generated || generated.asked) return;
    generated.asked = true;
    generated.state = "saving";
    // a form without a username (a reset): the account the menu said; the login chosen for it is used up
    username ||= generated.account ?? "";
    this.#chosen.delete(generated.hostname);
    generated.username = username;
    const { hostname, password } = generated;
    let outcome: SettledSave = NOT_SAVED;
    try {
      const item = { kind: "login", login: { hostname, username, password } } as const;
      const prompt = this.deps.prompt(tabId);
      outcome = await settled(await offerSave(this.deps.saving, item, { hostname, tab: { tabId }, prompt }));
    } catch {
      // locked meanwhile, say: it stays unsaved, in the popup's list
    }
    if (generated.username !== username) return; // a newer submit took over
    if (outcome.status === "not-saved") generated.state = "unsaved";
    else this.#markSaved(tabId, generated, outcome.username, outcome.confirmed);
  }

  #markSaved(tabId: number, generated: GeneratedLogin, username: string, confirmed: boolean) {
    generated.state = "saved";
    generated.username = username;
    if (confirmed) this.#forget(generated.password);
    this.deps.tellSaved(tabId, generated.frameId, generated.password);
  }

  #forget(password: string) {
    const index = this.#unconfirmed.findIndex((entry) => entry.password === password);
    if (index >= 0) this.#unconfirmed.splice(index, 1);
  }

  /** The filled passwords for the site the password manager may not have, for the popup. */
  unconfirmed(hostname: string | undefined): { id: string; username: string }[] {
    return this.#unconfirmed
      .filter((entry) => entry.hostname === hostname)
      .map(({ id, username }) => ({ id, username }));
  }

  /**
   * Saves a password from the popup's list, as the user chose there. A confirmed save takes it off
   * the list; one only assumed (the provider doesn't report it) leaves it, as after the page's ask.
   */
  async saveUnconfirmed(tabId: number, id: string, hostname: string | undefined) {
    const entry = this.#unconfirmed.find((e) => e.id === id && e.hostname === hostname);
    if (!entry) throw new Error(t("error_password_gone"));
    const { saving } = this.deps;
    const { username, password } = entry;
    const forgetSaved = (done: SettledSave) => {
      if (done.status === "saved" && done.confirmed) this.#forget(password);
    };
    const login = { hostname: entry.hostname, username, password };
    const item = { kind: "login", login } as const;
    const options = { hostname: entry.hostname, tab: { tabId } };
    const before = await saving.plan(item);
    // all accounts: the card that lists them asks on the page, as it does after a sign-up
    if (before.step === "all" && before.rows.some(asksAbout)) {
      void offerSave(saving, item, { ...options, prompt: this.deps.prompt(tabId), asked: true })
        .then(settled)
        .then(forgetSaved)
        .catch(() => {});
      return { saved: false, account: "", onPage: true as const };
    }
    const outcome = await offerSave(saving, item, options);
    // the popup may close while the provider asks: this carries on without it
    if (outcome.status === "asking") void outcome.settle().then(forgetSaved);
    else forgetSaved(outcome);
    const plan = await saving.plan(item).catch(() => undefined);
    const account = plan ? savedIn(plan) : "";
    return { saved: outcome.status === "saved" && outcome.confirmed, account };
  }

  // ---- sent logins

  /**
   * A form was sent with a password (typed, or filled), from the page at `hostname` (undefined: a
   * page that can't be filled). It's kept until the page moves on, to be offered for saving then,
   * as a new account or a saved account's new password; offerSave asks only if that changes
   * something. Unlike a generated password, it needn't be kept if the user doesn't save it: they
   * know it.
   */
  loginSent(tabId: number, frameId: number, hostname: string | undefined, username: string, password: string) {
    this.#sentLogins.delete(tabId);
    // locked accounts too: the save card asks to unlock the one it goes to
    if (!hostname || !password || !this.deps.saving.canSave("login")) return;
    // a password we generated has its own save
    if (this.#generated.get(tabId)?.password === password) return;
    // the login of another site linked to the tab: it's saved there, not for this site
    const linked = this.linkedLogin(tabId, hostname);
    if (linked && (!username || username === linked.username)) {
      this.#signedIn.set(tabId, { hostname, username: linked.username, at: Date.now() });
      return;
    }
    const login: SentLogin = {
      hostname,
      password,
      saveAs: this.#accountToSave(hostname, username, tabId),
      checking: false,
      frameId,
    };
    this.#sentLogins.set(tabId, login);
    const drop = () => {
      if (this.#sentLogins.get(tabId) === login) this.#sentLogins.delete(tabId);
    };
    // not worth it: forget the password right away; else once the page has had time to move on
    void login.saveAs.then((account) => {
      if (account) this.#signedIn.set(tabId, { hostname, username: account, at: Date.now() });
      return account ?? drop();
    });
    setTimeout(drop, SENT_LOGIN_MS);
  }

  /** The sent password was typed over (the site said it was wrong): it's no good. */
  loginEdited(tabId: number) {
    this.#sentLogins.delete(tabId);
  }

  /** The sent login's field went away without a new page: maybe it went through. */
  loginFormGone(tabId: number): Promise<void> {
    return this.#saveSentLogin(tabId);
  }

  /**
   * The account (username) to save a sent login as. Undefined when it can't be told: a password
   * with no username is one of the site's saved logins, unless no account has any, which a locked
   * account can't say (saving it as a new login without a username could duplicate one).
   */
  async #accountToSave(hostname: string, username: string, tabId: number): Promise<string | undefined> {
    // a password-only step: the account chosen on the username step
    username ||= this.chosenLogin(hostname, tabId)?.username ?? "";
    if (username) return username;
    if (!this.deps.saving.allUnlocked("login")) return undefined;
    const saved = await this.deps.usernames(hostname).catch(() => undefined);
    return saved?.length === 0 ? "" : undefined;
  }

  /**
   * Offers to save the tab's sent login (see offerSave) if the page it shows now went past the
   * sign-in. The content script may not be listening yet right after a page loads, so it's asked
   * a few times.
   */
  async #saveSentLogin(tabId: number) {
    const login = this.#sentLogins.get(tabId);
    if (!login || login.checking) return;
    login.checking = true;
    try {
      const username = await login.saveAs;
      if (username === undefined) return;
      for (let attempt = 0; attempt < SIGN_IN_STATE_ATTEMPTS && this.#sentLogins.get(tabId) === login; attempt++) {
        const state = await this.deps.signInState(tabId, login.frameId).catch(() => undefined);
        if (state === "watching") return;
        if (state) {
          this.#sentLogins.delete(tabId);
          if (state === "failed") return;
          const { hostname, password } = login;
          const chosen = this.chosenLogin(hostname, tabId);
          await offerSave(
            this.deps.saving,
            { kind: "login", login: { hostname, username, password } },
            {
              hostname,
              tab: { tabId },
              prompt: this.deps.prompt(tabId),
              // filled from the menu: of several accounts that have it, that one is updated
              filledFrom: chosen && parseRef(chosen.ref).account,
            },
          ).catch(() => {});
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, SIGN_IN_STATE_RETRY_MS));
      }
    } finally {
      login.checking = false;
    }
  }

  // ---- sent cards

  /**
   * A payment form was sent with a card typed in. Like a sent login, it's kept until the page moves
   * on, then offered for saving (see offerSave): nothing is asked if an account has it as is, or
   * none keeps cards.
   */
  cardSent(tabId: number, hostname: string | undefined, card: Card) {
    this.#sentCards.delete(tabId);
    if (!hostname) return;
    // Noted before the settings are read, which can take longer than the next page takes to load
    // (a form that reloads its own page); the card itself is only kept if cards may be saved.
    const sent = (async () =>
      this.deps.saving.canSave("card") && (await this.deps.cardsOn()) ? { hostname, card } : undefined)().catch(
      () => undefined,
    );
    this.#sentCards.set(tabId, sent);
    setTimeout(() => {
      if (this.#sentCards.get(tabId) === sent) this.#sentCards.delete(tabId);
    }, SENT_LOGIN_MS);
  }

  /** The sent card's field went away without a new page. */
  cardFormGone(tabId: number): Promise<void> {
    return this.#saveSentCard(tabId);
  }

  async #saveSentCard(tabId: number) {
    const noted = this.#sentCards.get(tabId);
    if (!noted) return;
    this.#sentCards.delete(tabId);
    const sent = await noted;
    if (!sent) return;
    const filled = this.#filledCards.get(tabId);
    await offerSave(
      this.deps.saving,
      { kind: "card", card: sent.card },
      {
        hostname: sent.hostname,
        tab: { tabId },
        prompt: this.deps.prompt(tabId),
        filledFrom: filled && Date.now() - filled.at < CHOSEN_LOGIN_MS ? filled.account : undefined,
      },
    ).catch(() => {});
  }

  /** A card was filled from `account`: if it's sent changed, that account's is the one updated. */
  cardFilled(tabId: number, account: string) {
    this.#filledCards.set(tabId, { account, at: Date.now() });
  }

  // ---- logins filled, chosen, linked

  /** A login was filled: on a username-only step, it's the one chosen for the next. */
  loginChosen(tabId: number, hostname: string, username: string, ref: string) {
    this.#chosen.set(hostname, { username, ref, tabId, at: Date.now() });
  }

  /** A login's password was filled: signed in, so no reset to save for, but maybe a code to fill next. */
  signedInWith(tabId: number, hostname: string, username: string) {
    this.#chosen.delete(hostname);
    this.#signedIn.set(tabId, { hostname, username, at: Date.now() });
  }

  /** The login just chosen on `hostname` (in `tabId`, if given), if any. */
  chosenLogin(hostname: string, tabId?: number): { username: string; ref: string } | undefined {
    const chosen = this.#chosen.get(hostname);
    if (!chosen || Date.now() - chosen.at >= CHOSEN_LOGIN_MS) return undefined;
    return tabId === undefined || chosen.tabId === tabId ? chosen : undefined;
  }

  /** Who a new password is for when the form doesn't say: the login just chosen, or the only one. */
  async accountFor(hostname: string): Promise<string | undefined> {
    const chosen = this.chosenLogin(hostname);
    if (chosen !== undefined) return chosen.username;
    const usernames = await this.deps.usernames(hostname);
    return usernames.length === 1 ? usernames[0] : undefined;
  }

  /** The account the tab just signed in with on `hostname`, if any. */
  signedInAs(tabId: number, hostname: string): string | undefined {
    const entry = this.#signedIn.get(tabId);
    if (!entry || entry.hostname !== hostname || Date.now() - entry.at >= CHOSEN_LOGIN_MS) return undefined;
    return entry.username;
  }

  /** The login linked to the tab, if it's still on the site it was linked on. */
  linkedLogin(tabId: number, hostname: string): FoundLogin | undefined {
    const link = this.#linked.get(tabId);
    return link && link.site === registrableSite(hostname) ? link.login : undefined;
  }

  /** Links a login of another site to the tab, on the page at `hostname`. Returns what undoes it. */
  link(tabId: number, hostname: string, login: FoundLogin): () => void {
    const before = this.#linked.get(tabId);
    this.#linked.set(tabId, { site: registrableSite(hostname), login });
    return () => {
      if (before) this.#linked.set(tabId, before);
      else this.#linked.delete(tabId);
    };
  }
}
