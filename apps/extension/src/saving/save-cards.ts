// The save card (save.html, framed in the page's corner by SaveCardHost): our prompt before saving
// to accounts whose provider doesn't ask the user itself (see offerSave). Each card is known by a
// nonce given only to the tab's content script, which frames the card with it, and answers only
// its own tab's card page. The password stays in here, in the save the card runs: the card shows
// that one is there, not what it is.

import type { SaveOutcome } from "../accounts/types.ts";
import type { ContentMessage, SaveCardAnswer, SaveCardDetails } from "../messages.ts";
import { NOT_SAVED, type SaveAsk, type SavePrompt } from "./offer-save.ts";

export interface SaveCardsDeps {
  /** Sends a message to the tab's top frame, whose content script shows the card. */
  tell(tabId: number, message: ContentMessage): Promise<unknown>;
  /** Whether the tab's page has loaded, so its content script may be listening. */
  loaded(tabId: number): Promise<boolean>;
  /** Sites the user said never to ask about. */
  neverSites: { get(): Promise<string[]>; add(hostname: string): Promise<void> };
  timing?: Partial<Timing>;
}

interface Timing {
  /** How long a card waits for an answer. */
  answerMs: number;
  /** How long a page may take to load before its card is given up on. */
  loadMs: number;
  /** How often a loading page is checked. */
  pollMs: number;
  /** How long a card says "Saved" before it closes. */
  doneMs: number;
}

const TIMING: Timing = { answerMs: 2 * 60_000, loadMs: 30_000, pollMs: 250, doneMs: 1_500 };

interface Card {
  tabId: number;
  details: SaveCardDetails;
  save: () => Promise<SaveOutcome>;
  done: (outcome: SaveOutcome) => void;
}

export class SaveCards {
  readonly #cards = new Map<string, Card>();
  /** Cards answered but still on screen (saying "Saved"), with their tab: they still resize. */
  readonly #answered = new Map<string, number>();
  readonly #timing: Timing;

  constructor(private readonly deps: SaveCardsDeps) {
    this.#timing = { ...TIMING, ...deps.timing };
  }

  /** The prompt for a save in `tabId`: a card on its page (see SavePrompt). */
  prompt(tabId: number): SavePrompt {
    return (ask) => this.#ask(tabId, ask);
  }

  /** What the card `nonce` shows, for its card page in `tabId`. */
  details(tabId: number | undefined, nonce: string): SaveCardDetails {
    return this.#card(tabId, nonce).details;
  }

  /** The card page in `tabId` measured its height: answered cards still resize as they say so. */
  async resize(tabId: number | undefined, nonce: string, height: number): Promise<void> {
    const answered = this.#answered.get(nonce);
    const tab = answered !== undefined && answered === tabId ? answered : this.#card(tabId, nonce).tabId;
    await this.deps.tell(tab, { type: "save-card-resize", nonce, height });
  }

  /**
   * The user's answer on the card page in `tabId`. A save that fails throws, and the card stays
   * to try again; else the card closes, after saying "Saved" for a moment if it saved.
   */
  async answer(tabId: number | undefined, nonce: string, answer: SaveCardAnswer): Promise<{ saved: boolean }> {
    const card = this.#card(tabId, nonce);
    let outcome: SaveOutcome = NOT_SAVED;
    if (answer === "save") outcome = await card.save();
    else if (answer === "never") await this.deps.neverSites.add(card.details.hostname);
    const saved = outcome.status !== "not-saved";
    this.#cards.delete(nonce);
    this.#answered.set(nonce, card.tabId);
    card.done(outcome);
    setTimeout(
      () => {
        this.#answered.delete(nonce);
        void this.#close(card.tabId, nonce);
      },
      saved ? this.#timing.doneMs : 0,
    );
    return { saved };
  }

  async #ask(tabId: number, ask: SaveAsk): Promise<SaveOutcome> {
    if ((await this.deps.neverSites.get()).includes(ask.hostname)) return NOT_SAVED;
    const nonce = crypto.randomUUID();
    const details: SaveCardDetails = {
      hostname: ask.hostname,
      username: ask.username,
      update: ask.change === "update",
      account: ask.account.label,
      provider: ask.account.provider,
    };
    return new Promise<SaveOutcome>((resolve) => {
      this.#cards.set(nonce, { tabId, details, save: ask.save, done: resolve });
      setTimeout(() => {
        if (this.#end(nonce)) void this.#close(tabId, nonce);
      }, this.#timing.answerMs);
      this.#show(tabId, nonce).catch(() => this.#end(nonce));
    });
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

  /** Ends an unanswered card as not saved: whether it was still open. */
  #end(nonce: string): boolean {
    const card = this.#cards.get(nonce);
    if (!card) return false;
    this.#cards.delete(nonce);
    card.done(NOT_SAVED);
    return true;
  }

  async #close(tabId: number, nonce: string): Promise<void> {
    await this.deps.tell(tabId, { type: "save-card-close", nonce }).catch(() => {});
  }

  #card(tabId: number | undefined, nonce: string): Card {
    const card = this.#cards.get(nonce);
    if (!card || tabId === undefined || tabId !== card.tabId) throw new Error("not allowed");
    return card;
  }
}
