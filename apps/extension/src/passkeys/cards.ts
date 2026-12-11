// The passkey card (passkey.html, framed in the page's corner like the save card): offers the
// site's passkeys for a sign-in, and the locked accounts that may have one, and ends with "Use
// Another Passkey", which hands the request to the browser (docs/passkeys.md). It can also say a
// passkey the site asked to save is saved already. Each card is known by a nonce given only to the
// tab's content script, which frames the card with it, and answers only its own tab's card page.
//
// What it offers is worked out by whoever asked (SignInPrompt), and again whenever the accounts
// change: one unlocking shows its passkeys, one locking its Unlock row.

import type { ContentMessage } from "../messages.ts";
import type { PasskeyCardAnswer, PasskeyCardDetails, PasskeyCardView, PasskeyChoice, PasskeyUnlock } from "./types.ts";

/** A sign-in the card asks about. Whatever the user chooses ends it, but for a failed sign-in. */
export interface SignInPrompt {
  hostname: string;
  /** What to offer now. */
  options(): Promise<{ passkeys: PasskeyChoice[]; unlock: PasskeyUnlock[] }>;
  /** Signs in with it. Throws to show why on the card, which stays. */
  use(ref: string): Promise<void>;
  /** Use Another Passkey: the browser's prompt. */
  elsewhere(): void;
  /** Closed (×, Escape). */
  dismiss(): void;
}

export interface PasskeyCardsDeps {
  /** Sends a message to the tab's top frame, whose content script shows the card. */
  tell(tabId: number, message: ContentMessage): Promise<unknown>;
  /** Whether the tab's page has loaded, so its content script may be listening. */
  loaded(tabId: number): Promise<boolean>;
  /** Asks the user to unlock an account (the toolbar popup opens to it). */
  unlock(account: string): Promise<void>;
  /** Calls back when an account's status changes, or its passkeys do. */
  onAccountsChanged(listener: () => void): () => void;
  timing?: Partial<Timing>;
}

interface Timing {
  /** How long a page may take to load before its card is given up on. */
  loadMs: number;
  /** How often a loading page is checked. */
  pollMs: number;
  /** How long a notice stays before it closes by itself. */
  noticeMs: number;
}

const TIMING: Timing = { loadMs: 30_000, pollMs: 250, noticeMs: 6_000 };

interface Card {
  tabId: number;
  hostname: string;
  view: PasskeyCardView;
  prompt?: SignInPrompt;
  /** Signing in or working out the options again: account changes wait for it. */
  busy: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

/** An open card, for whoever asked: closes it (the page gave up on its request, say). */
export interface CardHandle {
  close(): void;
}

export class PasskeyCards {
  readonly #cards = new Map<string, Card>();
  readonly #timing: Timing;

  constructor(private readonly deps: PasskeyCardsDeps) {
    this.#timing = { ...TIMING, ...deps.timing };
    deps.onAccountsChanged(() => {
      for (const [nonce, card] of this.#cards) void this.#follow(nonce, card);
    });
  }

  /** Shows the card for a sign-in in `tabId`, once what it offers is known. */
  async signIn(tabId: number, prompt: SignInPrompt): Promise<CardHandle> {
    const nonce = crypto.randomUUID();
    const { passkeys, unlock } = await prompt.options();
    const card: Card = {
      tabId,
      hostname: prompt.hostname,
      prompt,
      busy: false,
      view: { phase: "choose", passkeys, unlock },
    };
    this.#cards.set(nonce, card);
    this.#show(tabId, nonce).catch(() => {
      // the page never showed it: nothing of ours to choose from, so the browser's prompt
      if (this.#end(nonce)) prompt.elsewhere();
    });
    return { close: () => this.#end(nonce) };
  }

  /** Says a passkey the site asked to save is in `account` already; it closes by itself. */
  notice(tabId: number, hostname: string, account: { name: string; provider: string }): void {
    const nonce = crypto.randomUUID();
    const card: Card = {
      tabId,
      hostname,
      busy: false,
      view: { phase: "notice", account: account.name, provider: account.provider },
    };
    card.timer = setTimeout(() => this.#end(nonce), this.#timing.noticeMs);
    this.#cards.set(nonce, card);
    this.#show(tabId, nonce).catch(() => this.#end(nonce));
  }

  /** What the card `nonce` shows, for its card page in `tabId`. */
  details(tabId: number | undefined, nonce: string): PasskeyCardDetails {
    const card = this.#card(tabId, nonce);
    return { hostname: card.hostname, view: card.view };
  }

  async resize(tabId: number | undefined, nonce: string, height: number): Promise<void> {
    const card = this.#card(tabId, nonce);
    await this.deps.tell(card.tabId, { type: "passkey-card-resize", nonce, height });
  }

  /** The user's answer on the card page in `tabId`. Answers with what the card shows next. */
  async answer(tabId: number | undefined, nonce: string, answer: PasskeyCardAnswer): Promise<PasskeyCardDetails> {
    const card = this.#card(tabId, nonce);
    const details = () => ({ hostname: card.hostname, view: card.view });
    if (answer.choice === "close") {
      if (this.#end(nonce)) card.prompt?.dismiss();
      return details();
    }
    const { prompt, view } = card;
    if (!prompt || view.phase !== "choose" || card.busy) return details();
    if (answer.choice === "elsewhere") {
      if (this.#end(nonce)) prompt.elsewhere();
      return details();
    }
    if (answer.choice === "unlock") {
      // only an account the card offers
      if (!view.unlock.some((u) => u.account === answer.account)) throw new Error("not allowed");
      const { error: _, ...rest } = view;
      this.#render(nonce, card, { ...rest, waiting: answer.account });
      void this.deps.unlock(answer.account).catch(() => {});
      return details();
    }
    if (!view.passkeys.some((p) => p.ref === answer.ref)) throw new Error("not allowed");
    card.busy = true;
    const { error: _, ...rest } = view;
    this.#render(nonce, card, { ...rest, using: answer.ref });
    try {
      await prompt.use(answer.ref);
      this.#end(nonce);
    } catch (error) {
      if (this.#cards.get(nonce) === card && card.view.phase === "choose") {
        const { using: _, ...rest } = card.view;
        this.#render(nonce, card, { ...rest, error: messageOf(error) });
      }
    } finally {
      card.busy = false;
    }
    return details();
  }

  /** The accounts changed: what the card offers is worked out again. */
  async #follow(nonce: string, card: Card): Promise<void> {
    const { prompt } = card;
    if (!prompt || card.busy || card.view.phase !== "choose" || this.#cards.get(nonce) !== card) return;
    card.busy = true;
    let next: Awaited<ReturnType<SignInPrompt["options"]>>;
    try {
      next = await prompt.options();
    } catch {
      return;
    } finally {
      card.busy = false;
    }
    const view = card.view;
    if (this.#cards.get(nonce) !== card || view.phase !== "choose") return;
    // nothing of ours left to offer (the passkey went in a sync, the account was removed)
    if (next.passkeys.length === 0 && next.unlock.length === 0) {
      if (this.#end(nonce)) prompt.elsewhere();
      return;
    }
    const waiting = view.waiting !== undefined && next.unlock.some((u) => u.account === view.waiting);
    this.#render(nonce, card, {
      phase: "choose",
      ...next,
      ...(waiting ? { waiting: view.waiting } : {}),
    });
  }

  #render(nonce: string, card: Card, view: PasskeyCardView): void {
    card.view = view;
    void this.deps.tell(card.tabId, { type: "passkey-card-refresh", nonce }).catch(() => {});
  }

  /** Shows the card once the tab's page can: one loading has no content script yet. */
  async #show(tabId: number, nonce: string): Promise<void> {
    const deadline = Date.now() + this.#timing.loadMs;
    for (;;) {
      if (!this.#cards.has(nonce)) return;
      if (await this.deps.loaded(tabId)) {
        try {
          await this.deps.tell(tabId, { type: "show-passkey-card", nonce });
          return;
        } catch (error) {
          if (Date.now() >= deadline) throw error;
        }
      } else if (Date.now() >= deadline) throw new Error("the page didn't load");
      await new Promise((resolve) => setTimeout(resolve, this.#timing.pollMs));
    }
  }

  /** Closes the card: true if it was still open (only then does its end mean anything). */
  #end(nonce: string): boolean {
    const card = this.#cards.get(nonce);
    if (!card) return false;
    clearTimeout(card.timer);
    this.#cards.delete(nonce);
    void this.deps.tell(card.tabId, { type: "passkey-card-close", nonce }).catch(() => {});
    return true;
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
