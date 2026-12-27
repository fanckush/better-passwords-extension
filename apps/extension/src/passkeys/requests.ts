// Passkey requests from pages, answered from the accounts that keep passkeys (docs/passkeys.md).
// The rules:
//
// - Only passkeys of ours are answered here. Anything else goes to the browser as it came
//   ("handoff"), without a prompt from us: no account with passkeys, none for this site, a
//   request we don't serve (another frame's site, a security key the site insists on).
// - The page decides nothing: which site a request is for comes from the frame's URL as the browser
//   reports it, the client data is built here, and the user's choice comes from our own card or menu.
// - Every prompt of ours offers the browser's passkeys too ("Use Another Passkey", "Save Another Way").
// - A sign-in asking for a verified user gets Touch ID or the master password first.
//
// A sign-in from the passkey list of a username field (a "conditional" request) waits here until
// the user picks one of our passkeys in the inline menu, or the page's request ends otherwise.

import {
  type AssertionJSON,
  creationOptions,
  ES256,
  fromBase64Url,
  isPasskeyOrigin,
  newKey,
  type RegistrationJSON,
  type RequestOptionsJSON,
  type RequestOrigin,
  registration,
  relyingPartyId,
  requestOptions,
  toBase64Url,
  uuidBytes,
} from "@app/webauthn";
import { type PasskeyAccount, type PasskeyRef, parseRef } from "../accounts/registry.ts";
import type { Account, NewPasskey, PasskeySignIn } from "../accounts/types.ts";
import { t } from "../i18n.ts";
import type { PasskeyResult } from "../report/types.ts";
import { offerSave, type SavePrompt, settled } from "../saving/offer-save.ts";
import type { Saving } from "../saving/plan.ts";
import type { CardHandle, PasskeyCards } from "./cards.ts";
import {
  ALREADY_SAVED,
  NOT_ALLOWED,
  type PasskeyAnswer,
  type PasskeyChoice,
  type PasskeyReply,
  type PasskeyRequestMessage,
  type PasskeyUnlock,
} from "./types.ts";

/** Where a request came from, as the browser reports the sender. */
export interface PasskeyCaller {
  tabId: number;
  frameId: number;
  /** The frame's URL. */
  url: string;
}

export interface PasskeyRequestsDeps {
  accounts: {
    passkeys(rpId: string): Promise<PasskeyRef[]>;
    lockedWithPasskeys(unlockable: (account: Account) => boolean): Promise<PasskeyAccount[]>;
    signInWithPasskey(ref: string, request: PasskeySignIn): Promise<AssertionJSON>;
    get(id: string): Account;
  };
  saving: Saving;
  /** The save card on the tab's page, closed when `signal` aborts. */
  savePrompt(tabId: number, signal: AbortSignal): SavePrompt;
  cards: PasskeyCards;
  /** Sends a request's reply to the frame that asked. */
  reply(tabId: number, frameId: number, id: string, reply: PasskeyReply): void;
  /** Checks it's the user (Touch ID, else the master password): false when they cancel. */
  verifyUser(account: Account): Promise<boolean>;
  /** Whether the user said never to save passkeys on this site. */
  neverSave(hostname: string): Promise<boolean>;
  /** Whether a locked account can be unlocked here. */
  unlockable(account: Account): boolean;
  /** An account's name as the user knows it (its email too when two share a label). */
  name(account: Account): string;
  /** Notes what became of a request in the tab, for a report of its page (docs/reports.md). */
  note?(tabId: number, result: PasskeyResult): void;
}

/** A sign-in request, as answered here. */
interface SignIn {
  rpId: string;
  options: RequestOptionsJSON;
  from: RequestOrigin;
}

/** A request waiting for the user: ends it, closing whatever asks (the card, the save card). */
interface Pending {
  end(): void;
}

/** The browser's to answer, with why for a report of the page. */
type Answer = PasskeyAnswer | { handoff: PasskeyResult };

/** Not a request we serve: another frame's site, a security key the site insists on, one we can't read. */
const NOT_OURS = { handoff: "not-ours" } as const;

const key = (tabId: number, frameId: number, id: string) => `${tabId}:${frameId}:${id}`;

export class PasskeyRequests {
  readonly #pending = new Map<string, Pending>();
  /** The passkey list's sign-in waiting in each tab's top frame (one at a time, as the browser allows). */
  readonly #conditional = new Map<number, { id: string; frameId: number; signIn: SignIn }>();

  constructor(private readonly deps: PasskeyRequestsDeps) {}

  /** A request from the page: answered now, or later through `reply` ("pending"). */
  async request(caller: PasskeyCaller, message: PasskeyRequestMessage): Promise<PasskeyAnswer> {
    const answer = await this.#answer(caller, message);
    if (!("handoff" in answer)) return answer;
    this.#note(caller, answer.handoff);
    return { kind: "handoff" };
  }

  async #answer(caller: PasskeyCaller, message: PasskeyRequestMessage): Promise<Answer> {
    const origin = requestOrigin(caller);
    if (!origin) return NOT_OURS;
    try {
      if (message.kind === "create") return await this.#create(caller, message, origin);
      return await this.#get(caller, message, origin);
    } catch (error) {
      // a request we can't read is the browser's to refuse, with its own words
      if (error instanceof TypeError) return NOT_OURS;
      this.#note(caller, "error");
      throw error;
    }
  }

  #note({ tabId }: { tabId: number }, result: PasskeyResult): void {
    this.deps.note?.(tabId, result);
  }

  /** The page's request ended by itself (aborted, timed out, answered by the browser's prompt). */
  done(caller: Pick<PasskeyCaller, "tabId" | "frameId">, id: string): void {
    const conditional = this.#conditional.get(caller.tabId);
    if (conditional?.id === id && conditional.frameId === caller.frameId) this.#conditional.delete(caller.tabId);
    const pending = this.#pending.get(key(caller.tabId, caller.frameId, id));
    this.#pending.delete(key(caller.tabId, caller.frameId, id));
    if (pending) this.#note(caller, "ended-by-page");
    pending?.end();
  }

  /** The tab moved on or closed: whatever it asked for ends. */
  tabGone(tabId: number): void {
    this.#conditional.delete(tabId);
    for (const [k, pending] of this.#pending) {
      if (!k.startsWith(`${tabId}:`)) continue;
      this.#pending.delete(k);
      pending.end();
    }
  }

  /** The passkeys the inline menu offers in `tabId`: those for the sign-in its page's passkey list waits for. */
  async menuPasskeys(tabId: number): Promise<PasskeyRef[]> {
    const conditional = this.#conditional.get(tabId);
    if (!conditional) return [];
    return this.#offered(conditional.signIn);
  }

  /** The user picked one of our passkeys in the menu: the page's passkey list's sign-in gets it. */
  async useFromMenu(tabId: number, ref: string): Promise<void> {
    const conditional = this.#conditional.get(tabId);
    if (!conditional || !(await this.menuPasskeys(tabId)).some((p) => p.ref === ref)) {
      throw new Error(t("error_passkey_gone"));
    }
    const credential = await this.#signIn(ref, conditional.signIn);
    // the page may have given up meanwhile
    if (this.#conditional.get(tabId) !== conditional) return;
    this.#conditional.delete(tabId);
    this.#note({ tabId }, "used");
    this.deps.reply(tabId, conditional.frameId, conditional.id, { kind: "credential", credential });
  }

  // ---- signing in

  async #get(caller: PasskeyCaller, message: PasskeyRequestMessage, from: RequestOrigin): Promise<Answer> {
    const options = requestOptions(message.options);
    const rpId = relyingPartyId(new URL(from.origin), options.rpId);
    if (!rpId) return NOT_OURS;
    // a site that lists only security keys or phones for the user wants one of those
    const allow = options.allowCredentials ?? [];
    if (allow.length > 0 && allow.every((c) => c.transports?.length && !c.transports.includes("internal"))) {
      return NOT_OURS;
    }
    const signIn: SignIn = { rpId, options, from };
    if (message.conditional) {
      // the browser's list takes it too: our menu offers ours, until one of them answers
      this.#conditional.set(caller.tabId, { id: message.id, frameId: caller.frameId, signIn });
      this.#note(caller, "in-menu");
      return { kind: "pending" };
    }
    const offered = await this.#choices(signIn);
    if (offered.passkeys.length === 0 && offered.unlock.length === 0) return { handoff: "none" };
    this.#note(caller, "asked");

    const k = key(caller.tabId, caller.frameId, message.id);
    let card: CardHandle | undefined;
    let ended = false;
    const finish = (reply: PasskeyReply, result: PasskeyResult) => {
      if (ended) return;
      ended = true;
      this.#note(caller, result);
      this.#pending.delete(k);
      card?.close();
      this.deps.reply(caller.tabId, caller.frameId, message.id, reply);
    };
    this.#pending.set(k, {
      end: () => {
        ended = true;
        card?.close();
      },
    });
    card = await this.deps.cards.signIn(caller.tabId, {
      hostname: new URL(from.origin).hostname,
      options: () => this.#choices(signIn),
      use: async (ref) => finish({ kind: "credential", credential: await this.#signIn(ref, signIn) }, "used"),
      elsewhere: () => finish({ kind: "handoff" }, "user-elsewhere"),
      dismiss: () => finish(NOT_ALLOWED, "dismissed"),
    });
    if (ended) card.close();
    return { kind: "pending" };
  }

  /** What a sign-in may use: the passkeys the site names, or any of its discoverable ones. */
  async #offered({ rpId, options }: SignIn): Promise<PasskeyRef[]> {
    const passkeys = await this.deps.accounts.passkeys(rpId);
    const allow = options.allowCredentials ?? [];
    if (allow.length === 0) return passkeys.filter((p) => p.discoverable);
    const ids = new Set(allow.map((c) => c.id));
    return passkeys.filter((p) => ids.has(p.credentialId));
  }

  async #choices(signIn: SignIn): Promise<{ passkeys: PasskeyChoice[]; unlock: PasskeyUnlock[] }> {
    const [passkeys, locked] = await Promise.all([
      this.#offered(signIn),
      this.deps.accounts.lockedWithPasskeys(this.deps.unlockable),
    ]);
    return {
      passkeys: passkeys.map((p) => {
        const account = this.deps.accounts.get(p.account);
        return { ref: p.ref, username: p.username, account: this.deps.name(account), provider: account.provider };
      }),
      unlock: locked.map((account) => ({
        account: account.id,
        name: this.deps.name(account),
        provider: account.provider,
      })),
    };
  }

  /** Signs in with `ref`, after checking it's the user when the site asks for that. */
  async #signIn(ref: string, { rpId, options, from }: SignIn): Promise<AssertionJSON> {
    const verify = options.userVerification === "required";
    if (verify) await this.#verify(ref);
    return this.deps.accounts.signInWithPasskey(ref, {
      rpId,
      challenge: options.challenge,
      from,
      userVerified: verify,
    });
  }

  async #verify(ref: string): Promise<void> {
    const [account] = JSON.parse(ref) as [string, string];
    if (!(await this.deps.verifyUser(this.deps.accounts.get(account))))
      throw new Error(t("error_passkey_not_verified"));
  }

  // ---- saving a new passkey

  async #create(caller: PasskeyCaller, message: PasskeyRequestMessage, from: RequestOrigin): Promise<Answer> {
    const options = creationOptions(message.options);
    const rpId = relyingPartyId(new URL(from.origin), options.rp.id);
    if (!rpId) return NOT_OURS;
    const selection = options.authenticatorSelection ?? {};
    // a site that insists on a security key, or on a key we can't make, gets the browser
    if (selection.authenticatorAttachment === "cross-platform") return NOT_OURS;
    if (!options.pubKeyCredParams.some((p) => p.type === "public-key" && p.alg === ES256)) return NOT_OURS;
    const hostname = new URL(from.origin).hostname;
    if (await this.deps.neverSave(hostname)) return { handoff: "user-elsewhere" };

    const key16 = uuidBytes(crypto.randomUUID());
    const made = await newKey();
    const passkey: NewPasskey = {
      origin: from.origin,
      rpId,
      rpName: options.rp.name,
      userHandle: options.user.id,
      userName: options.user.name,
      userDisplayName: options.user.displayName,
      credentialId: toBase64Url(key16),
      privateKey: toBase64Url(made.privateKey),
    };
    const verify = selection.userVerification === "required";
    let writtenTo: string | undefined;
    const item = {
      kind: "passkey" as const,
      passkey,
      exclude: (options.excludeCredentials ?? []).map((c) => c.id),
      written: (account: string) => {
        writtenTo = account;
      },
      ...(verify
        ? {
            verify: async (account: string) => {
              if (!(await this.deps.verifyUser(this.deps.accounts.get(account)))) {
                throw new Error(t("error_passkey_not_verified"));
              }
            },
          }
        : {}),
    };
    const plan = await this.deps.saving.plan(item);
    if (plan.step === "none") return { handoff: "none" };
    if (plan.step === "saved") {
      const account = this.deps.accounts.get(plan.in.account);
      this.deps.cards.notice(caller.tabId, hostname, { name: plan.in.name, provider: account.provider });
      this.#note(caller, "saved");
      return ALREADY_SAVED;
    }
    this.#note(caller, "asked");

    const k = key(caller.tabId, caller.frameId, message.id);
    const abort = new AbortController();
    this.#pending.set(k, { end: () => abort.abort() });
    let handedOff = false;
    void offerSave(this.deps.saving, item, {
      hostname,
      tab: { tabId: caller.tabId, frameId: caller.frameId },
      prompt: this.deps.savePrompt(caller.tabId, abort.signal),
      elsewhere: () => {
        handedOff = true;
      },
    })
      .then(settled)
      .then(async (outcome): Promise<PasskeyReply> => {
        if (handedOff) return { kind: "handoff" };
        if (writtenTo !== undefined) {
          const account = this.deps.accounts.get(writtenTo);
          const credential = await this.#registration(account, passkey, {
            challenge: options.challenge,
            credProps: options.extensions?.credProps === true,
            userVerified: verify,
            from,
            made,
          });
          return { kind: "credential", credential };
        }
        // it turned out saved there already, once unlocked
        return outcome.status === "saved" ? ALREADY_SAVED : NOT_ALLOWED;
      })
      .catch(() => NOT_ALLOWED)
      .then((reply) => {
        if (this.#pending.get(k) === undefined || abort.signal.aborted) return;
        this.#pending.delete(k);
        const saved = reply.kind === "credential" || reply === ALREADY_SAVED;
        this.#note(caller, saved ? "saved" : handedOff ? "user-elsewhere" : "dismissed");
        this.deps.reply(caller.tabId, caller.frameId, message.id, reply);
      });
    return { kind: "pending" };
  }

  /** The site's answer for a passkey just saved to `account`, with the key made for it. */
  async #registration(
    account: Account,
    passkey: NewPasskey,
    request: {
      challenge: string;
      credProps: boolean;
      userVerified: boolean;
      from: RequestOrigin;
      made: Awaited<ReturnType<typeof newKey>>;
    },
  ): Promise<RegistrationJSON> {
    if (!account.passkeys) throw new Error("no passkeys");
    const { challenge, credProps, userVerified, from, made } = request;
    return registration({
      rpId: passkey.rpId,
      challenge,
      from,
      aaguid: uuidBytes(account.passkeys.aaguid),
      credentialId: fromBase64Url(passkey.credentialId),
      cosePublicKey: made.cosePublicKey,
      spkiPublicKey: made.spkiPublicKey,
      userVerified,
      synced: true,
      ...(credProps ? { credProps: true } : {}),
    });
  }
}

/**
 * Where a request came from: the top frame's origin. Undefined for what we don't serve: frames
 * (passkeys in frames are the browser's, see docs/passkeys.md) and pages that can't use passkeys.
 */
export function requestOrigin({ url, frameId }: PasskeyCaller): RequestOrigin | undefined {
  if (frameId !== 0) return undefined;
  let origin: URL;
  try {
    origin = new URL(url);
  } catch {
    return undefined;
  }
  return isPasskeyOrigin(origin) ? { origin: origin.origin } : undefined;
}
