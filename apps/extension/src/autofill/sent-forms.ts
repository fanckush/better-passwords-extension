// What a page sends that may be worth saving: a generated password, a sign-in's login, a card. The
// content script tells the background as it happens; the background saves once the page has moved
// on (see TabMemory).
//
// Like Safari, a generated password is filled right away, and offered for saving once the page
// moves on with it: the password field goes away (a dialog closes, a step moves on) or the tab
// navigates (watched by the background). An invalid or rejected form keeps the field, so it isn't
// asked. Asking once too often beats missing a save: the prompt has Not Now.
//
// A password (typed, or filled) is captured as its form is sent (a submit, Enter, a click on a
// button) and offered for saving the same way. A card typed into a payment form too.

import { usernameNear } from "../fill.ts";
import type { Request, SignInState } from "../messages.ts";
import { holdsCard, readCard, sentCardNumber } from "./sent-card.ts";
import { deepQueryAll, deepTarget } from "./shadow.ts";
import {
  isGone,
  isUsernameInput,
  isUserSubmit,
  type SentLogin,
  sentLogin,
  submittedScope,
  watchUntilGone,
} from "./submission.ts";

/** The last generated password filled: to recognise it, and to save it once the form is sent. */
export interface GeneratedPassword {
  field: HTMLInputElement;
  value: string;
  /** The password manager has it. */
  saved: boolean;
  /** The username it goes with, as last told to the background. */
  username: string;
  /** Not the strong one: the site's rules held it back. */
  weaker: boolean;
}

type SentFormRequest = Extract<
  Request,
  {
    type:
      | "generated-username"
      | "generated-form-gone"
      | "login-sent"
      | "login-edited"
      | "login-form-gone"
      | "card-sent"
      | "card-form-gone";
  }
>;

export interface SentFormsDeps {
  /** Tells the background. */
  tell(message: SentFormRequest): void;
  /** Adds a listener for as long as the content script runs. */
  listen(target: EventTarget, type: string, listener: (event: Event) => void): void;
  /** Whether the user caused the event (not the page's script). */
  isTrusted?(event: Event): boolean;
  /** How often a sent form's field is checked for going away. */
  watchMs?: number;
}

export class SentForms {
  #generated: GeneratedPassword | undefined;
  /** The last username typed on the page: a multi-step sign-in or sign-up asks for it first. */
  #lastUsername = "";
  #stopGenerated = () => {};
  #sent: SentLogin | undefined;
  #stopSent = () => {};
  #sentCard: { field: HTMLInputElement; key: string } | undefined;
  #stopCard = () => {};
  readonly #trusted: (event: Event) => boolean;

  constructor(private readonly deps: SentFormsDeps) {
    this.#trusted = deps.isTrusted ?? ((event) => event.isTrusted);
    const { listen } = deps;
    const usernameChanged = (field: EventTarget | null) => {
      if (isUsernameInput(field) && field.value.trim()) this.#lastUsername = field.value.trim();
      this.#trackUsername();
    };
    listen(document, "change", (event) => usernameChanged(event.target));
    // a field inside a component's shadow root sends no change event out of it: leaving it does
    listen(document, "focusout", (event) => {
      const field = deepTarget(event);
      if (field !== event.target) usernameChanged(field);
    });
    listen(document, "submit", (event) => {
      if (isUserSubmit({ isTrusted: this.#trusted(event) })) this.#noteSent(event.target as HTMLFormElement);
    });
    listen(document, "click", (event) => {
      if (!this.#trusted(event)) return;
      const target = deepTarget(event);
      this.#noteSent(submittedScope(target), submittedScope(target, undefined, holdsCard));
    });
    listen(document, "keydown", (event) => {
      if (!this.#trusted(event) || (event as KeyboardEvent).key !== "Enter") return;
      const target = deepTarget(event);
      this.#noteSent(submittedScope(target, "Enter"), submittedScope(target, "Enter", holdsCard));
    });
    // typing the password again (the site said it was wrong): the one sent is no good
    listen(document, "input", (event) => {
      const sent = this.#sent;
      if (!this.#trusted(event) || !sent || deepTarget(event) !== sent.field || sent.field.value === sent.password) {
        return;
      }
      this.#sent = undefined;
      this.#stopSent();
      this.#tell({ type: "login-edited" });
    });
  }

  get generated(): GeneratedPassword | undefined {
    return this.#generated;
  }

  get lastUsername(): string {
    return this.#lastUsername;
  }

  /** A generated password was filled into `field`. */
  generatedFilled(field: HTMLInputElement, value: string, weaker: boolean) {
    this.#generated = { field, value, saved: false, username: "", weaker };
    this.#trackUsername();
    this.#stopGenerated();
    this.#stopGenerated = watchUntilGone(
      field,
      () => {
        const generated = this.#generated;
        if (generated?.field !== field || field.value !== generated.value) return;
        this.#tell({ type: "generated-form-gone", username: generated.username });
      },
      this.deps.watchMs,
    );
  }

  /** The password manager has the generated password `value` now. */
  generatedSaved(value: string) {
    if (this.#generated?.value === value) this.#generated.saved = true;
  }

  /**
   * The username the generated password `value` goes with, as the form has it now (undefined: not
   * this page's password). Read from the page, not from what was last told: the background asks as
   * the page moves on, which may be before the change event's message reaches it.
   */
  usernameFor(value: string): string | undefined {
    const generated = this.#generated;
    if (generated?.value !== value) return undefined;
    this.#trackUsername();
    return generated.username;
  }

  /** Whether the sign-in with the sent login went through: the page moved on without asking again. */
  signInState(): SignInState {
    if (this.#sent && !isGone(this.#sent.field)) return "watching";
    // a password field on the page that loaded next: back at the sign-in, the password was wrong
    const inputs = deepQueryAll<HTMLInputElement>(document, "input");
    return inputs.some((el) => el.type === "password" && !isGone(el)) ? "failed" : "moved-on";
  }

  #tell(message: SentFormRequest) {
    this.deps.tell(message);
  }

  /** The username to save with: the form's, or the last one typed on the page (multi-step sign-ups). */
  #trackUsername() {
    const generated = this.#generated;
    if (!generated || isGone(generated.field)) return;
    const username = usernameNear(generated.field) || this.#lastUsername;
    if (username === generated.username) return;
    generated.username = username;
    this.#tell({ type: "generated-username", username });
  }

  #noteSent(scope: ParentNode | undefined, cardScope = scope) {
    this.#noteCard(cardScope);
    const login = scope && sentLogin(scope, this.#lastUsername);
    // a password we generated has its own save
    if (!login || login.password === this.#generated?.value) return;
    const sent = this.#sent;
    const same = sent?.field === login.field && sent.password === login.password;
    if (same && sent?.username === login.username) return;
    this.#sent = login;
    this.#tell({ type: "login-sent", username: login.username, password: login.password });
    this.#stopSent();
    // the background has it from here; the page keeps no copy past the form
    this.#stopSent = watchUntilGone(
      login.field,
      () => {
        if (this.#sent?.field !== login.field) return;
        this.#sent = undefined;
        this.#tell({ type: "login-form-gone" });
      },
      this.deps.watchMs,
    );
  }

  #noteCard(scope: ParentNode | undefined) {
    const field = scope && sentCardNumber(scope);
    const card = field && readCard(field);
    if (!field || !card) return;
    const key = JSON.stringify(card);
    if (this.#sentCard?.field === field && this.#sentCard.key === key) return;
    this.#sentCard = { field, key };
    this.#tell({ type: "card-sent", card });
    this.#stopCard();
    this.#stopCard = watchUntilGone(
      field,
      () => {
        if (this.#sentCard?.field !== field) return;
        this.#sentCard = undefined;
        this.#tell({ type: "card-form-gone" });
      },
      this.deps.watchMs,
    );
  }
}
