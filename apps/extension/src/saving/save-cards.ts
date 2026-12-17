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
// While it asks or waits, it follows the accounts: one locking turns its Save into Unlock & Save;
// one unlocking (here or from the toolbar) may show the item is saved already.

import type { SaveOutcome } from "../accounts/types.ts";
import type { ContentMessage, SaveCardAnswer, SaveCardDetails } from "../messages.ts";
import { registrableSite } from "../same-site-frame.ts";
import { fillableUrl } from "../url-policy.ts";
import { type AskPlan, NOT_SAVED, type SaveFlow, type SavePrompt } from "./offer-save.ts";
import { type Destination, offersNever, type SavePlan, type WriteResult } from "./plan.ts";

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
  | { phase: "done"; result: "saved" | "updated" | "already"; in: Destination };

interface Card {
  tabId: number;
  flow: SaveFlow;
  view: SaveView;
  details: SaveCardDetails;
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
    if (view.phase !== "ask" || shownAt === undefined || Date.now() - shownAt >= this.#timing.followMs) return;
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
    if (answer.choice !== "save") {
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
      next = await card.flow.plan({ prefer: chosen.account });
    } finally {
      card.busy = false;
    }
    const waits = next.step === "new" && next.to.account === chosen.account && next.to.state === "locked";
    this.#settle(nonce, card, next, waits ? { waiting: chosen.account } : {});
    if (waits) void this.deps.unlock(chosen.account).catch(() => {});
    return card.details;
  }

  async #ask(tabId: number, flow: SaveFlow, plan: AskPlan, signal?: AbortSignal): Promise<SaveOutcome> {
    if (offersNever(plan) && (await this.deps.neverSites.get(flow.kind)).includes(flow.hostname)) return NOT_SAVED;
    if (signal?.aborted) return NOT_SAVED;
    const nonce = crypto.randomUUID();
    signal?.addEventListener("abort", () => this.#end(nonce, NOT_SAVED), { once: true });
    return new Promise<SaveOutcome>((resolve) => {
      const view: SaveView = { phase: "ask", plan };
      const card: Card = {
        tabId,
        flow,
        view,
        details: this.#detailsOf(flow, flow.subject(plan), view),
        busy: false,
        timer: undefined,
        done: resolve,
      };
      this.#cards.set(nonce, card);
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
      const next = await card.flow.plan({ prefer: to.account });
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
    if (card.busy || card.view.phase !== "ask" || this.#cards.get(nonce) !== card) return;
    const { plan, waiting } = card.view;
    card.busy = true;
    let next: SavePlan;
    try {
      next = await card.flow.plan({ prefer: waiting ?? plan.to.account });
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
    if (plan.step === "none") {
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

  /** Shows `view` on the card: its page fetches it again. */
  #render(nonce: string, card: Card, view: SaveView): void {
    // the done view keeps the subject the card asked about (a saved login's spelling, say)
    const subject = view.phase === "ask" ? card.flow.subject(view.plan) : card.details.subject;
    card.view = view;
    card.details = this.#detailsOf(card.flow, subject, view);
    void this.deps.tell(card.tabId, { type: "save-card-refresh", nonce }).catch(() => {});
  }

  #detailsOf(flow: SaveFlow, subject: SaveCardDetails["subject"], view: SaveView): SaveCardDetails {
    // Save Another Way only while asking: once it's saved (or not), there's nothing to hand on
    const elsewhere = flow.elsewhere !== undefined && view.phase === "ask";
    // the page typed it: the card on that page may copy it back, for an account that can't update
    const copy =
      view.phase === "ask" && view.plan.step === "update" && !view.plan.to.updates ? flow.password?.() : undefined;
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
    card.timer = setTimeout(() => this.#end(nonce, NOT_SAVED), this.#timing.answerMs);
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
