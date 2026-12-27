// The save card (save.html, framed in the page's corner by SaveCardHost): asks the user about a
// save (see offerSave) and runs what they choose. Each card is known by a nonce given only to the
// tab's content script, which frames the card with it, and answers only its own tab's card page.
// The password, or the card's number, stays in here, in the flow the card runs: the card shows that
// one is there, not what it is (of a card number, the last 4 digits).
//
// A card is a small state machine (see docs/saving.md):
//   ask ── Save, to an unlocked account ──▶ write ──▶ done (saved, updated, already saved)
//    │                                         └──▶ ask again (it turned out saved there with
//    │                                               something else: an update needs its own yes)
//    ├── Save, to a locked one ──▶ waiting for it to unlock ──▶ (unlocked) write as above
//    └── Not Now, Never for This Site, no answer ──▶ closed, nothing saved
// For all accounts ("All accounts" picked, see AllPlan) it lists them, each row on its own:
//   to unlock ──▶ Save to All (or to the unlocked ones only) ──▶ saved, updated, or failed, to try again
// Nothing is written before that answer, and it closes by itself only with nothing left to do.
// While it asks or waits, it follows the accounts: one locking turns its Save into Unlock & Save;
// one unlocking (here or from the toolbar) may show the item is saved already.

import type { SaveOutcome, SettledSave } from "../accounts/types.ts";
import type { ContentMessage, SaveCardAnswer, SaveCardDetails } from "../messages.ts";
import { registrableSite } from "../same-site-frame.ts";
import { fillableUrl } from "../url-policy.ts";
import { type AskPlan, NOT_SAVED, type SaveFlow, type SavePrompt } from "./offer-save.ts";
import {
  type AllPlan,
  type AllRowView,
  asksAbout,
  type Destination,
  offersNever,
  type PlanOptions,
  type RowProgress,
  type SavePlan,
  type WriteResult,
  waitsForUnlock,
  withoutNew,
  writable,
} from "./plan.ts";

export interface SaveCardsDeps {
  /** Sends a message to the tab's top frame, whose content script shows the card. */
  tell(tabId: number, message: ContentMessage): Promise<unknown>;
  /** Whether the tab's page has loaded, so its content script may be listening. */
  loaded(tabId: number): Promise<boolean>;
  /** Sites the user said never to ask about, for logins and for cards apart. */
  neverSites: {
    get(kind: SaveFlow["kind"]): Promise<string[]>;
    add(kind: SaveFlow["kind"], hostname: string): Promise<void>;
  };
  /** Whether the user lets new logins be saved without asking (a setting). */
  saveWithoutAsking(): Promise<boolean>;
  /** Asks the user to unlock an account (the toolbar popup opens to it). */
  unlock(account: string): Promise<void>;
  /** Calls back when an account's status changes. */
  onAccountsChanged(listener: () => void): () => void;
  timing?: Partial<Timing>;
}

interface Timing {
  /** How long a card waits for an answer, or for an account to unlock. */
  answerMs: number;
  /** How long a page may take to load before its card is given up on. */
  loadMs: number;
  /** How often a loading page is checked. */
  pollMs: number;
  /** How long a card says how it went before it closes. */
  doneMs: number;
  /** More of it after an unlock: the popup it was unlocked in is closing over it. */
  afterUnlockMs: number;
  /**
   * How long after it first shows a card follows the tab to its next pages on the site: a sign-in's
   * redirects, not the user browsing on.
   */
  followMs: number;
}

/** Saves without asking, at most this many for a site in an hour: past it the card asks again. */
const UNASKED_PER_HOUR = 3;
const HOUR_MS = 60 * 60_000;

const TIMING: Timing = {
  answerMs: 2 * 60_000,
  loadMs: 30_000,
  pollMs: 250,
  doneMs: 2_000,
  afterUnlockMs: 1_500,
  followMs: 15_000,
};

/** What a card shows: the plan it asks about, or how it ended. */
export type SaveView =
  | {
      phase: "ask";
      plan: AskPlan;
      /** The account it waits for, the user having chosen to unlock it and save there. */
      waiting?: string;
      /** The item turned out saved with something else, once it could be looked at. */
      found?: true;
      error?: string;
    }
  | { phase: "done"; result: "saved" | "updated" | "already"; in: Destination }
  | AllView;

/** The card for all accounts: what saving does in each, or how it went there. */
export interface AllView {
  phase: "all";
  rows: AllRowView[];
  /** It offers Never for This Site. */
  never: boolean;
  /** The user's answer is being carried out. */
  busy: boolean;
  /** Nothing is left to do: it's about to close. */
  finished: boolean;
}

/** Whether the user has the login there now, for sure. */
function surelyThere({ check, progress }: AllRowView): boolean {
  return progress ? progress === "saved" || progress === "updated" || progress === "had" : check === "same";
}

interface Progress {
  state: RowProgress;
  error?: string;
  /** Who it's saved as. */
  username?: string;
  /** While "asking": ends once the user's answer is known, this progress moved on. */
  settling?: Promise<void>;
}

/** A card for all accounts: the plan as last worked out, and how far each account is. */
interface AllState {
  plan: AllPlan;
  progress: Map<string, Progress>;
  /** The user left the locked accounts out. */
  skipLocked: boolean;
}

interface Card {
  tabId: number;
  flow: SaveFlow;
  view: SaveView;
  details: SaveCardDetails;
  /** For all accounts. */
  all?: AllState | undefined;
  /** The user said never to ask about new logins here: only changed ones are asked about (withoutNew). */
  skipNew: boolean;
  /** Writing or working out the plan again: account changes wait for it. */
  busy: boolean;
  /** Following an account change (#follow): the user's answer waits for it, rather than being lost. */
  following?: Promise<void> | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** When it was first shown on the page. */
  shownAt?: number;
  done(outcome: SaveOutcome): void;
}

export class SaveCards {
  readonly #cards = new Map<string, Card>();
  /** Each tab's newest card, while it's open: the one a page it loads may show again. */
  readonly #newest = new Map<number, string>();
  /** Cards that ended but are still on screen (saying how it went), with their tab: they still resize. */
  readonly #ended = new Map<string, number>();
  readonly #timing: Timing;
  /** When each site's logins were saved without asking, in the last hour. */
  readonly #unasked = new Map<string, number[]>();

  constructor(private readonly deps: SaveCardsDeps) {
    this.#timing = { ...TIMING, ...deps.timing };
    deps.onAccountsChanged(() => {
      for (const [nonce, card] of this.#cards) void this.#follow(nonce, card);
    });
  }

  /**
   * The prompt for a save in `tabId`: a card on its page (see SavePrompt). `signal`: the page
   * gave up on the save (a passkey request it aborted): the card closes, nothing saved.
   */
  prompt(tabId: number, signal?: AbortSignal): SavePrompt {
    return (flow, plan) => this.#ask(tabId, flow, plan, signal);
  }

  /**
   * A page in `tabId` loaded, at `url`. A sign-in may redirect (or reload) once more after the page
   * the card showed on, taking the card with it: the tab's newest card, still asking, shows again
   * on the site's next pages for a short while after it first showed (see Timing.followMs).
   */
  pageLoaded(tabId: number, url: string | undefined): void {
    const nonce = this.#newest.get(tabId);
    const card = nonce === undefined ? undefined : this.#cards.get(nonce);
    if (!nonce || !card) return;
    const { flow, view, shownAt } = card;
    if (view.phase === "done" || shownAt === undefined || Date.now() - shownAt >= this.#timing.followMs) return;
    const page = fillableUrl(url);
    if (!page || registrableSite(page.hostname) !== registrableSite(flow.hostname)) return;
    void this.deps.tell(tabId, { type: "show-save-card", nonce }).catch(() => {});
  }

  /** What the card `nonce` shows, for its card page in `tabId`. */
  details(tabId: number | undefined, nonce: string): SaveCardDetails {
    const ended = this.#ended.get(nonce);
    if (ended !== undefined && ended === tabId) return this.#endedDetails.get(nonce) as SaveCardDetails;
    return this.#card(tabId, nonce).details;
  }

  readonly #endedDetails = new Map<string, SaveCardDetails>();

  /** The card page in `tabId` measured its height: ended cards still resize as they say how it went. */
  async resize(tabId: number | undefined, nonce: string, height: number): Promise<void> {
    const ended = this.#ended.get(nonce);
    const tab = ended !== undefined && ended === tabId ? ended : this.#card(tabId, nonce).tabId;
    await this.deps.tell(tab, { type: "save-card-resize", nonce, height });
  }

  /** The user's answer on the card page in `tabId`. Answers with what the card shows next. */
  async answer(tabId: number | undefined, nonce: string, answer: SaveCardAnswer): Promise<SaveCardDetails> {
    // an account changed just as the user answered: their answer is about what the card shows next
    await this.#card(tabId, nonce).following;
    const card = this.#card(tabId, nonce);
    if (card.busy) return card.details;
    if (card.all) {
      await this.#answerAll(nonce, card, card.all, answer);
      return card.details;
    }
    if (answer.choice === "not-now" || answer.choice === "never" || answer.choice === "elsewhere") {
      // only where the card offers it: one that changed meanwhile (an update now) just closes
      if (answer.choice === "never" && card.view.phase === "ask" && offersNever(card.view.plan)) {
        await this.deps.neverSites.add(card.flow.kind, card.flow.hostname);
      }
      if (answer.choice === "elsewhere") {
        if (!card.flow.elsewhere) throw new Error("not allowed");
        card.flow.elsewhere();
      }
      this.#end(nonce, NOT_SAVED);
      return card.details;
    }
    if (card.view.phase !== "ask") return card.details;
    if (answer.choice !== "save") throw new Error("not allowed");
    const { plan } = card.view;
    // only an account the card offers: the one it names, or one it offers instead
    const chosen = [plan.to, ...plan.others].find((d) => d.account === answer.account);
    if (!chosen || chosen.state === "unavailable") throw new Error("not allowed");
    this.#keepOpen(nonce, card);
    if (chosen.state === "ready") {
      await this.#save(nonce, card, chosen, plan.step);
      return card.details;
    }
    // locked: the card names it as where it saves, and waits for the user to unlock it
    card.busy = true;
    let next: SavePlan;
    try {
      next = await this.#plan(card, { prefer: chosen.account });
    } finally {
      card.busy = false;
    }
    const waits = next.step === "new" && next.to.account === chosen.account && next.to.state === "locked";
    this.#settle(nonce, card, next, waits ? { waiting: chosen.account } : {});
    if (waits) void this.deps.unlock(chosen.account).catch(() => {});
    return card.details;
  }

  /** Works out where the card's item goes now. */
  async #plan(card: Card, options?: PlanOptions): Promise<SavePlan> {
    const plan = await card.flow.plan(options);
    return card.skipNew && plan.step === "all" ? withoutNew(plan) : plan;
  }

  async #ask(tabId: number, flow: SaveFlow, asked: AskPlan | AllPlan, signal?: AbortSignal): Promise<SaveOutcome> {
    let plan = asked;
    let skipNew = false;
    if (
      !flow.asked &&
      (plan.step === "all" || offersNever(plan)) &&
      (await this.deps.neverSites.get(flow.kind)).includes(flow.hostname)
    ) {
      // of all accounts, one known to have it with another password is still asked about
      if (plan.step !== "all" || offersNever(plan)) return NOT_SAVED;
      plan = withoutNew(plan);
      skipNew = true;
    }
    if (signal?.aborted) return NOT_SAVED;
    const unasked = plan.step === "new" ? await this.#saveUnasked(flow, plan) : undefined;
    const nonce = crypto.randomUUID();
    signal?.addEventListener("abort", () => this.#end(nonce, NOT_SAVED), { once: true });
    return new Promise<SaveOutcome>((resolve) => {
      const all: AllState | undefined =
        plan.step === "all" ? { plan, progress: new Map(), skipLocked: false } : undefined;
      const ask = (): SaveView => (plan.step === "all" ? allView(all as AllState, false) : { phase: "ask", plan });
      const view = unasked?.view ?? ask();
      const card: Card = {
        tabId,
        flow,
        view,
        details: this.#detailsOf(flow, flow.subject(plan), view),
        all,
        skipNew,
        busy: false,
        timer: undefined,
        done: resolve,
      };
      this.#cards.set(nonce, card);
      if (unasked) {
        // the card only says it's saved, as after a save the user asked for
        this.#show(tabId, nonce).then(
          () => this.#end(nonce, unasked.outcome, this.#timing.doneMs),
          () => this.#end(nonce, unasked.outcome),
        );
        return;
      }
      this.#newest.set(tabId, nonce);
      this.#keepOpen(nonce, card);
      this.#show(tabId, nonce).then(
        () => {
          card.shownAt = Date.now();
        },
        () => this.#end(nonce, NOT_SAVED),
      );
    });
  }

  /**
   * With the setting on, a new login with a username goes straight to the account the card would
   * name, if that's unlocked. Anything else, or a login that couldn't be written as new (it failed,
   * locked, or is there by now), is asked about as usual. A page that keeps sending new logins can't
   * fill the vault unseen: after a few in an hour, the card asks.
   */
  async #saveUnasked(flow: SaveFlow, plan: AskPlan): Promise<{ view: SaveView; outcome: SaveOutcome } | undefined> {
    if (flow.kind !== "login" || plan.to.state !== "ready" || plan.to.asksFirst) return undefined;
    const subject = flow.subject(plan);
    if (subject.kind !== "login" || !subject.username) return undefined;
    if (!(await this.deps.saveWithoutAsking().catch(() => false))) return undefined;
    const now = Date.now();
    const recent = (this.#unasked.get(flow.hostname) ?? []).filter((at) => now - at < HOUR_MS);
    if (recent.length >= UNASKED_PER_HOUR) return undefined;
    // counted before it's written: several sent at once can't pass the limit together
    this.#unasked.set(flow.hostname, [...recent, now]);
    try {
      const result = await flow.write(plan.to.account, "new");
      if (result.status !== "written") return undefined;
      return { view: { phase: "done", result: "saved", in: plan.to }, outcome: result.outcome };
    } catch {
      return undefined;
    }
  }

  /** Writes to `to` what the user agreed to (`expect`), and shows how it went. */
  async #save(nonce: string, card: Card, to: Destination, expect: "new" | "update", unlocked = false): Promise<void> {
    const doneMs = this.#timing.doneMs + (unlocked ? this.#timing.afterUnlockMs : 0);
    card.busy = true;
    let result: WriteResult;
    try {
      result = await card.flow.write(to.account, expect);
    } catch (error) {
      if (card.view.phase === "ask") this.#render(nonce, card, { ...card.view, error: messageOf(error) });
      return;
    } finally {
      card.busy = false;
    }
    if (result.status === "written") {
      this.#render(nonce, card, { phase: "done", result: result.update ? "updated" : "saved", in: to });
      // a provider that asks itself (macOS) has its own dialog on screen now: ours goes
      this.#end(nonce, result.outcome, to.asksFirst ? 0 : doneMs);
      return;
    }
    if (result.status === "already") {
      this.#render(nonce, card, { phase: "done", result: "already", in: to });
      this.#end(nonce, { status: "saved", username: result.name, confirmed: true }, doneMs);
      return;
    }
    // it locked meanwhile, or holds the item with something else: ask again, from what it shows now
    card.busy = true;
    try {
      const next = await this.#plan(card, { prefer: to.account });
      this.#settle(nonce, card, next, result.status === "changed" ? { found: true } : {});
    } finally {
      card.busy = false;
    }
  }

  /**
   * The accounts changed while the card asks or waits: works out the plan again. The account it
   * waits for, unlocked, gets the save the user chose.
   */
  #follow(nonce: string, card: Card): Promise<void> {
    if (card.following) return card.following;
    const run = this.#replan(nonce, card).finally(() => {
      if (card.following === run) card.following = undefined;
    });
    card.following = run;
    return run;
  }

  async #replan(nonce: string, card: Card): Promise<void> {
    if (card.busy || this.#cards.get(nonce) !== card) return;
    if (card.all) {
      const next = await this.#plan(card).catch(() => undefined);
      // the user's answer waits for this (see answer), so nothing else moved the card on
      if (next && this.#cards.get(nonce) === card) this.#settle(nonce, card, next, {});
      return;
    }
    if (card.view.phase !== "ask") return;
    const { plan, waiting } = card.view;
    card.busy = true;
    let next: SavePlan;
    try {
      next = await this.#plan(card, { prefer: waiting ?? plan.to.account });
    } catch {
      return;
    } finally {
      card.busy = false;
    }
    if (this.#cards.get(nonce) !== card || card.view.phase !== "ask") return;
    // a provider that asks itself (macOS), unlocked: it tells a new login from a change on its own
    const asker = next.step === "new" || next.step === "update" ? next.to : undefined;
    if (waiting !== undefined && asker?.account === waiting && asker.asksFirst && asker.state === "ready") {
      await this.#save(nonce, card, asker, next.step === "update" ? "update" : "new", true);
      return;
    }
    const waitedFor = waiting !== undefined && next.step === "new" && next.to.account === waiting;
    if (waitedFor && next.step === "new" && next.to.state === "ready") {
      this.#render(nonce, card, { phase: "ask", plan: next, waiting });
      await this.#save(nonce, card, next.to, "new", true);
      return;
    }
    // unlocking may show it's saved with something else: an update needs its own yes
    const found = next.step === "update" && (waiting !== undefined || card.view.found === true);
    this.#settle(nonce, card, next, { ...(waitedFor ? { waiting } : {}), ...(found ? { found: true } : {}) });
  }

  /** Shows a plan worked out again: asks about it, or says it's saved already, or ends. */
  #settle(nonce: string, card: Card, plan: SavePlan, extra: { waiting?: string; found?: true }): void {
    if (plan.step === "all") {
      this.#settleAll(nonce, card, plan);
      return;
    }
    if (card.all) {
      // one account is left (the others were removed), or the user picked one meanwhile: what was
      // saved is, and with nothing saved yet it's asked about like any other
      if (card.all.progress.size > 0) {
        this.#end(nonce, outcomeOfAll(card.all));
        return;
      }
      card.all = undefined;
    }
    if (plan.step === "none" || (card.skipNew && plan.step === "new")) {
      this.#end(nonce, NOT_SAVED);
      return;
    }
    if (plan.step === "saved") {
      // found once the account it waited for unlocked: the popup is closing over the card
      const afterUnlock = card.view.phase === "ask" && card.view.waiting !== undefined;
      this.#render(nonce, card, { phase: "done", result: "already", in: plan.in });
      const doneMs = this.#timing.doneMs + (afterUnlock ? this.#timing.afterUnlockMs : 0);
      this.#end(nonce, { status: "saved", username: plan.name, confirmed: true }, doneMs);
      return;
    }
    this.#render(nonce, card, { phase: "ask", plan, ...extra });
  }

  /** The user's answer on the card for all accounts. Saving goes on after it, each row showing how. */
  async #answerAll(nonce: string, card: Card, all: AllState, answer: SaveCardAnswer): Promise<void> {
    const { rows, never } = allView(all, false);
    const rowOf = (account: string) => rows.find((row) => row.to.account === account);
    switch (answer.choice) {
      case "never":
        if (never) await this.deps.neverSites.add(card.flow.kind, card.flow.hostname);
        this.#end(nonce, outcomeOfAll(all));
        return;
      case "not-now":
        this.#end(nonce, outcomeOfAll(all));
        return;
      case "unlock": {
        const row = rowOf(answer.account);
        if (!row || !waitsForUnlock(row)) throw new Error("not allowed");
        this.#keepOpen(nonce, card);
        void this.deps.unlock(answer.account).catch(() => {});
        return;
      }
      case "retry": {
        const row = rowOf(answer.account);
        if (!row || !writable(row)) throw new Error("not allowed");
        this.#keepOpen(nonce, card);
        void this.#writeRows(nonce, card, all, [row]);
        return;
      }
      case "save-all":
      case "save-unlocked": {
        // one locked as the user clicked: the card shows that now, and they haven't left it out
        if (answer.choice === "save-all" && rows.some(waitsForUnlock)) return;
        all.skipLocked = answer.choice === "save-unlocked";
        this.#keepOpen(nonce, card);
        void this.#writeRows(nonce, card, all, rows.filter(writable));
        return;
      }
      default:
        throw new Error("not allowed");
    }
  }

  /**
   * Writes to each of `rows`, one at a time: one failing doesn't stop the others. Providers that
   * ask the user themselves come last, as their dialog covers the rest.
   */
  async #writeRows(nonce: string, card: Card, all: AllState, rows: AllRowView[]): Promise<void> {
    card.busy = true;
    for (const row of rows) all.progress.set(row.to.account, { state: "saving" });
    this.#render(nonce, card, allView(all, true));
    for (const row of [...rows.filter((r) => !r.to.asksFirst), ...rows.filter((r) => r.to.asksFirst)]) {
      const { account } = row.to;
      let progress: Progress | undefined;
      try {
        // what the row said is what the user agreed to: anything else found there is asked about again
        const expect = row.check === "changed" || row.check === "unsure" ? "update" : "new";
        progress = this.#progressOf(nonce, card, all, account, await card.flow.write(account, expect));
      } catch (error) {
        progress = { state: "failed", error: messageOf(error) };
      }
      if (progress) all.progress.set(account, progress);
      else all.progress.delete(account);
      this.#render(nonce, card, allView(all, true));
    }
    const next = await this.#plan(card).catch(() => all.plan);
    card.busy = false;
    if (this.#cards.get(nonce) === card) this.#settle(nonce, card, next, {});
  }

  /** How a write to one of all accounts went; nothing when its row is to be asked about again. */
  #progressOf(nonce: string, card: Card, all: AllState, account: string, result: WriteResult): Progress | undefined {
    if (result.status === "changed") return undefined;
    if (result.status === "locked") {
      // the user meant to save there: it isn't one they left out
      all.skipLocked = false;
      return undefined;
    }
    if (result.status === "already") return { state: "had", username: result.name };
    const { outcome, update } = result;
    const settled = (done: SettledSave): Progress => {
      if (done.status === "not-saved") return { state: "failed" };
      const state = !done.confirmed ? "sent" : update ? "updated" : "saved";
      return { state, username: done.username };
    };
    if (outcome.status !== "asking") return settled(outcome);
    const settling = outcome
      .settle()
      .catch((): SettledSave => NOT_SAVED)
      .then((done) => {
        all.progress.set(account, settled(done));
        if (card.all !== all || card.busy || this.#cards.get(nonce) !== card) return;
        this.#keepOpen(nonce, card);
        this.#settleAll(nonce, card, all.plan);
      });
    return { state: "asking", settling };
  }

  /** Shows where each of all accounts is, and closes the card once there's nothing left to do. */
  #settleAll(nonce: string, card: Card, plan: AllPlan): void {
    card.all ??= { plan, progress: new Map(), skipLocked: false };
    const { all } = card;
    all.plan = plan;
    for (const { to, check } of plan.rows) {
      // a failed one that locked is unlocked first; one that has it by now is fine
      const gone = check === "locked" || check === "unavailable" || check === "same";
      if (gone && all.progress.get(to.account)?.state === "failed") all.progress.delete(to.account);
    }
    const view = allView(all, false);
    this.#render(nonce, card, view);
    if (view.finished) {
      const { doneMs, afterUnlockMs } = this.#timing;
      // nothing written: unlocking showed they all have it, and the popup is closing over the card
      const closeMs = view.rows.length === 0 ? 0 : doneMs + (all.progress.size === 0 ? afterUnlockMs : 0);
      this.#end(nonce, outcomeOfAll(all), closeMs);
      return;
    }
    // all that's left is for a provider to compare the password itself: nothing to ask the user here
    const left = view.rows.filter((row) => !row.progress && row.check === "unsure");
    if (left.length > 0 && !view.rows.some((row) => isOpen(row, all) || isRunning(row))) {
      void this.#writeRows(nonce, card, all, left);
    }
  }

  /** Shows `view` on the card: its page fetches it again. */
  #render(nonce: string, card: Card, view: SaveView): void {
    // the done view keeps the subject the card asked about (a saved login's spelling, say)
    const subject =
      view.phase === "ask"
        ? card.flow.subject(view.plan)
        : view.phase === "all"
          ? card.flow.subject({ step: "all", rows: view.rows })
          : card.details.subject;
    card.view = view;
    card.details = this.#detailsOf(card.flow, subject, view);
    void this.deps.tell(card.tabId, { type: "save-card-refresh", nonce }).catch(() => {});
  }

  #detailsOf(flow: SaveFlow, subject: SaveCardDetails["subject"], view: SaveView): SaveCardDetails {
    // Save Another Way only while asking: once it's saved (or not), there's nothing to hand on
    const elsewhere = flow.elsewhere !== undefined && view.phase === "ask";
    // the page typed it: the card on that page may copy it back, for an account that can't update
    const cantUpdate =
      view.phase === "all"
        ? view.rows.some((row) => row.check === "changed" && !row.to.updates)
        : view.phase === "ask" && view.plan.step === "update" && !view.plan.to.updates;
    const copy = cantUpdate ? flow.password?.() : undefined;
    return {
      hostname: flow.hostname,
      subject,
      view,
      ...(elsewhere ? { elsewhere: true as const } : {}),
      ...(copy !== undefined ? { copy } : {}),
    };
  }

  /** The card stays open while the user acts on it: the time it waits for an answer starts again. */
  #keepOpen(nonce: string, card: Card): void {
    clearTimeout(card.timer);
    card.timer = setTimeout(() => {
      const { all } = card;
      // a provider still asks the user: that ends by itself, and the card says how
      if (all && (card.busy || [...all.progress.values()].some((p) => p.state === "asking"))) {
        this.#keepOpen(nonce, card);
        return;
      }
      this.#end(nonce, all ? outcomeOfAll(all) : NOT_SAVED);
    }, this.#timing.answerMs);
  }

  /** Shows the card once the tab's page can: one loading has no content script yet. */
  async #show(tabId: number, nonce: string): Promise<void> {
    const deadline = Date.now() + this.#timing.loadMs;
    for (;;) {
      if (!this.#cards.has(nonce)) return;
      if (await this.deps.loaded(tabId)) {
        try {
          await this.deps.tell(tabId, { type: "show-save-card", nonce });
          return;
        } catch (error) {
          if (Date.now() >= deadline) throw error;
        }
      } else if (Date.now() >= deadline) throw new Error("the page didn't load");
      await new Promise((resolve) => setTimeout(resolve, this.#timing.pollMs));
    }
  }

  /** Ends the card with `outcome`, closing it after `closeMs` (as it says how it went). */
  #end(nonce: string, outcome: SaveOutcome, closeMs = 0): void {
    const card = this.#cards.get(nonce);
    if (!card) return;
    clearTimeout(card.timer);
    this.#cards.delete(nonce);
    if (this.#newest.get(card.tabId) === nonce) this.#newest.delete(card.tabId);
    this.#ended.set(nonce, card.tabId);
    this.#endedDetails.set(nonce, card.details);
    card.done(outcome);
    setTimeout(() => {
      this.#ended.delete(nonce);
      this.#endedDetails.delete(nonce);
      void this.deps.tell(card.tabId, { type: "save-card-close", nonce }).catch(() => {});
    }, closeMs);
  }

  #card(tabId: number | undefined, nonce: string): Card {
    const card = this.#cards.get(nonce);
    if (!card || tabId === undefined || tabId !== card.tabId) throw new Error("not allowed");
    return card;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Whether a row still needs something of the user. */
function isOpen(row: AllRowView, { skipLocked }: AllState): boolean {
  if (row.progress) return row.progress === "failed";
  return asksAbout(row) && !(skipLocked && row.check === "locked");
}

const isRunning = ({ progress }: AllRowView) => progress === "saving" || progress === "asking";

/** The card for all accounts, as it is now. */
function allView(all: AllState, busy: boolean): AllView {
  const rows = all.plan.rows.map((row): AllRowView => {
    const progress = all.progress.get(row.to.account);
    if (!progress) return row;
    const { state, error } = progress;
    return { ...row, progress: state, ...(error ? { error } : {}) };
  });
  return {
    phase: "all",
    rows,
    never: all.progress.size === 0 && offersNever(all.plan),
    busy,
    finished:
      !busy && !rows.some((row) => isOpen(row, all) || isRunning(row) || (!row.progress && row.check === "unsure")),
  };
}

/**
 * How saving to all accounts came out: saved once any has it, and `confirmed` only when every one
 * that can be used here surely does, so a generated password stays in the popup's list till then.
 */
function outcomeOfAll(all: AllState): SaveOutcome {
  const outcome = (): SettledSave => {
    const rows = allView(all, false).rows.filter((row) => row.check !== "unavailable" || row.progress);
    const confirmed = rows.length > 0 && rows.every(surelyThere);
    const written = [...all.progress.values()].find((p) => p.username !== undefined);
    if (!written && !confirmed) return NOT_SAVED;
    const username = written?.username ?? rows.find((row) => row.name !== undefined)?.name ?? "";
    return { status: "saved", username, confirmed };
  };
  const settling = [...all.progress.values()].flatMap((p) => p.settling ?? []);
  if (settling.length === 0) return outcome();
  return { status: "asking", settle: () => Promise.all(settling).then(outcome) };
}
